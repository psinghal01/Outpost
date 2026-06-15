import express, { NextFunction, Request, Response } from 'express';
import cors from 'cors';
import simpleGit from 'simple-git';
import path from 'path';
import {
  DeploymentStatus,
  type DeploymentStore,
  type EncryptedEnvVarRecord,
  REDIS_KEYS,
  buildSandboxedEnv,
  closeRedisClients,
  createOutpostRedisClient,
  createPgDeploymentStore,
  deleteS3Prefix,
  encryptSecret,
  ensureRedisConnected,
  generateId,
  getAllFiles,
  getCorsOrigin,
  getDatabaseUrl,
  getDeployBaseDomain,
  getDeployProtocol,
  getDistPrefix,
  getEnvNumber,
  getSourceKey,
  getSourcePrefix,
  getTempWorkDir,
  getTotalFilesSize,
  getTrustProxySetting,
  isValidDeploymentId,
  registerGracefulShutdown,
  removeDirSafe,
  uploadDirectory,
} from '@outpost/shared';
import { withSafeGitProxy } from './gitProxy.js';
import {
  assertSafeGitTarget,
  parseGitUrl,
  resolveSafeTargetIps,
  validateBuildConfig,
  validateEnvVars,
} from './validation.js';

export interface ApiRedisPublisher {
  hSetNX(key: string, field: string, value: string): Promise<boolean | number>;
  hSet(key: string, field: string, value: string): Promise<number>;
  hDel(key: string, field: string): Promise<number>;
  lPush(key: string, value: string): Promise<number>;
  del?(key: string): Promise<number>;
}

export interface ApiRedisSubscriber {
  hGet(key: string, field: string): Promise<string | null | undefined>;
  lRange(key: string, start: number, stop: number): Promise<string[]>;
}

export interface ApiDeps {
  publisher: ApiRedisPublisher;
  subscriber: ApiRedisSubscriber;
  store: DeploymentStore | null;
  encryptSecret: (plaintext: string) => string;
  assertSafeGitTarget: (rawUrl: string) => Promise<string>;
  cloneRepo: (repoURL: string, repoRoot: string, timeoutMs: number) => Promise<void>;
  getAllFiles: (folderPath: string) => string[];
  getTotalFilesSize: (filePaths: string[]) => number;
  uploadDirectory: (folderPath: string, buildKey: (rel: string) => string) => Promise<number>;
  deleteS3Prefix: (prefix: string) => Promise<void>;
  removeDirSafe: (dirPath: string) => void;
  generateId: () => string;
}

function getDeploymentUrl(id: string): string {
  return `${getDeployProtocol()}://${id}.${getDeployBaseDomain()}/`;
}

function parseDeploymentIdParam(rawId: unknown): string | null {
  if (!rawId || typeof rawId !== 'string') return null;
  const trimmed = rawId.trim();
  return isValidDeploymentId(trimmed) ? trimmed : null;
}

function createRateLimiter(maxRequests: number, windowMs: number) {
  const hits = new Map<string, { count: number; resetAt: number }>();
  const pruneThreshold = getEnvNumber('RATE_LIMIT_PRUNE_THRESHOLD', 1000);

  return (req: Request, res: Response, next: NextFunction) => {
    if (maxRequests <= 0) {
      next();
      return;
    }

    const now = Date.now();
    // Prune expired entries and cap map size to prevent unbounded memory growth under IP bursts
    if (hits.size >= pruneThreshold) {
      for (const [key, entry] of hits) {
        if (entry.resetAt <= now) {
          hits.delete(key);
        }
      }
      while (hits.size >= pruneThreshold) {
        const oldestKey = hits.keys().next().value;
        if (oldestKey === undefined) break;
        hits.delete(oldestKey);
      }
    }

    const clientKey = req.ip || req.socket.remoteAddress || 'unknown';
    const current = hits.get(clientKey);
    if (!current || current.resetAt <= now) {
      hits.set(clientKey, { count: 1, resetAt: now + windowMs });
      next();
      return;
    }

    if (current.count >= maxRequests) {
      const retryAfterSec = Math.max(1, Math.ceil((current.resetAt - now) / 1000));
      res.set('Retry-After', String(retryAfterSec));
      res.status(429).json({
        error: 'Too many deployment requests. Please try again later.',
      });
      return;
    }

    current.count += 1;
    next();
  };
}

export interface GitCloneConfig {
  cloneOptions: string[];
  sshCommand: string;
  allowProtocol: string;
}

/**
 * Builds hardened git clone options, allowed protocols, and SSH command for HTTP(S) proxy or pinned SSH IP.
 */
export function buildGitCloneConfig(
  options: { proxyUrl?: string; safeSshIp?: string; sshHostname?: string } = {},
): GitCloneConfig {
  const cloneOptions = ['--depth', '1', '--single-branch', '-c', 'http.followRedirects=false'];
  if (options.proxyUrl) {
    cloneOptions.push('-c', `http.proxy=${options.proxyUrl}`);
  }
  const sshPin =
    options.safeSshIp && options.sshHostname
      ? ` -o Hostname=${options.safeSshIp} -o HostKeyAlias=${options.sshHostname}`
      : '';
  return {
    cloneOptions,
    sshCommand: `ssh -o StrictHostKeyChecking=accept-new -o BatchMode=yes${sshPin}`,
    allowProtocol: 'http:https:ssh',
  };
}

async function defaultCloneRepo(
  repoURL: string,
  repoRoot: string,
  timeoutMs: number,
): Promise<void> {
  const runClone = async (config: GitCloneConfig, useSsh: boolean) => {
    const git = simpleGit({
      timeout: { block: timeoutMs },
      ...(useSsh ? { unsafe: { allowUnsafeSshCommand: true } } : {}),
    }).env(
      buildSandboxedEnv({
        GIT_TERMINAL_PROMPT: '0',
        GIT_ALLOW_PROTOCOL: config.allowProtocol,
        ...(useSsh ? { GIT_SSH_COMMAND: config.sshCommand } : {}),
      }),
    );

    await git.clone(repoURL, repoRoot, config.cloneOptions);
  };

  if (repoURL.startsWith('http://') || repoURL.startsWith('https://')) {
    await withSafeGitProxy((proxyUrl) => runClone(buildGitCloneConfig({ proxyUrl }), false));
    return;
  }

  const parsed = parseGitUrl(repoURL);
  if (!parsed) {
    throw new Error('A valid HTTP(S) or SSH Git repoURL is required');
  }
  const safeSshIps = await resolveSafeTargetIps(parsed.hostname);
  let lastErr: unknown;
  for (const safeSshIp of safeSshIps) {
    try {
      await runClone(buildGitCloneConfig({ safeSshIp, sshHostname: parsed.hostname }), true);
      return;
    } catch (err) {
      lastErr = err;
      const msg = (err instanceof Error ? err.message : String(err)).toLowerCase();
      const isConnectError =
        msg.includes('connection timed out') ||
        msg.includes('connection refused') ||
        msg.includes('network is unreachable') ||
        msg.includes('no route to host');
      if (!isConnectError) {
        throw err;
      }
    }
  }
  throw lastErr;
}

export function createApiApp(customDeps?: Partial<ApiDeps>) {
  const deps: ApiDeps = {
    publisher: customDeps?.publisher ?? createOutpostRedisClient('api-pub'),
    subscriber: customDeps?.subscriber ?? createOutpostRedisClient('api-sub'),
    store: customDeps?.store ?? null,
    encryptSecret: customDeps?.encryptSecret ?? encryptSecret,
    assertSafeGitTarget: customDeps?.assertSafeGitTarget ?? assertSafeGitTarget,
    cloneRepo: customDeps?.cloneRepo ?? defaultCloneRepo,
    getAllFiles: customDeps?.getAllFiles ?? getAllFiles,
    getTotalFilesSize: customDeps?.getTotalFilesSize ?? getTotalFilesSize,
    uploadDirectory: customDeps?.uploadDirectory ?? uploadDirectory,
    deleteS3Prefix: customDeps?.deleteS3Prefix ?? deleteS3Prefix,
    removeDirSafe: customDeps?.removeDirSafe ?? removeDirSafe,
    generateId: customDeps?.generateId ?? generateId,
  };

  const app = express();
  app.set('trust proxy', getTrustProxySetting());
  app.use(cors({ origin: getCorsOrigin() }));
  app.use(express.json({ limit: process.env.API_JSON_LIMIT || '128kb' }));

  const deployRateLimiter = createRateLimiter(
    getEnvNumber('DEPLOY_RATE_LIMIT_MAX', 20, 0),
    getEnvNumber('DEPLOY_RATE_LIMIT_WINDOW_MS', 60000),
  );

  async function enqueueDeployment(
    res: Response,
    params: {
      repoURL: string;
      installCommand: string | null;
      buildCommand: string | null;
      outputDir: string | null;
      encryptedEnvVars: EncryptedEnvVarRecord[];
    },
  ) {
    const maxIdAttempts = getEnvNumber('ID_ALLOCATION_ATTEMPTS', 5);
    let id = '';
    try {
      for (let attempt = 0; attempt < maxIdAttempts; attempt++) {
        const candidate = deps.generateId();
        const reserved = await deps.publisher.hSetNX(REDIS_KEYS.statusHash, candidate, 'uploading');
        if (reserved) {
          id = candidate;
          break;
        }
      }
    } catch (err: unknown) {
      const errMsg = err instanceof Error ? err.message : String(err);
      console.error('Error reserving deployment ID in Redis:', errMsg);
      return res
        .status(503)
        .json({ error: 'Deployment queue is temporarily unavailable. Please retry.' });
    }
    if (!id) {
      return res
        .status(503)
        .json({ error: 'Could not allocate a unique deployment ID. Please retry.' });
    }

    const outputRoot = getTempWorkDir('api');
    const repoRoot = path.join(outputRoot, id);
    const cloneTimeoutMs = getEnvNumber('GIT_CLONE_TIMEOUT_MS', 60000);
    let uploadStarted = false;
    let dbCreated = false;
    let queued = false;

    try {
      await deps.cloneRepo(params.repoURL, repoRoot, cloneTimeoutMs);

      const files = deps.getAllFiles(repoRoot);
      if (files.length === 0) {
        return res.status(400).json({ error: 'Repository contains no deployable files' });
      }

      const maxRepoSizeBytes = getEnvNumber('MAX_REPO_SIZE_BYTES', 100 * 1024 * 1024);
      if (deps.getTotalFilesSize(files) > maxRepoSizeBytes) {
        return res.status(413).json({
          error: `Repository exceeds maximum allowed size (${maxRepoSizeBytes} bytes)`,
        });
      }

      uploadStarted = true;
      await deps.uploadDirectory(repoRoot, (rel) => getSourceKey(id, rel));

      const initialStatus: DeploymentStatus = 'uploaded';
      const deployedUrl = getDeploymentUrl(id);
      if (deps.store) {
        await deps.store.createDeployment({
          id,
          repoUrl: params.repoURL,
          deployedUrl,
          status: initialStatus,
          installCommand: params.installCommand,
          buildCommand: params.buildCommand,
          outputDir: params.outputDir,
          envVars: params.encryptedEnvVars,
        });
        dbCreated = true;
      }

      await deps.publisher.hSet(REDIS_KEYS.statusHash, id, initialStatus);
      await deps.publisher.lPush(REDIS_KEYS.buildQueue, id);
      queued = true;

      return res.json({
        id,
        url: deployedUrl,
        message: `Repository queued for build with ID: ${id}`,
      });
    } catch (err: unknown) {
      const errMsg = err instanceof Error ? err.message : String(err);
      console.error(`Deployment ${id} failed:`, errMsg);

      const lower = errMsg.toLowerCase();
      if (!uploadStarted) {
        if (lower.includes('timed out') || lower.includes('block timeout')) {
          return res.status(504).json({
            error: 'Git clone timed out',
          });
        }
        if (
          lower.includes('repository not found') ||
          lower.includes('authentication failed') ||
          lower.includes('permission denied (publickey)') ||
          lower.includes('could not read from remote repository')
        ) {
          return res.status(404).json({
            error: 'Repository not found or requires authentication',
          });
        }
      }

      return res.status(500).json({
        error: 'Cloning or uploading failed',
      });
    } finally {
      deps.removeDirSafe(repoRoot);
      if (!queued) {
        const cleanups: Promise<unknown>[] = [deps.publisher.hDel(REDIS_KEYS.statusHash, id)];
        if (uploadStarted) {
          cleanups.push(deps.deleteS3Prefix(`${getSourcePrefix(id)}/`));
        }
        if (dbCreated && deps.store) {
          cleanups.push(deps.store.deleteDeployment(id));
        }
        await Promise.allSettled(cleanups);
      }
    }
  }

  function requireStore(res: Response): DeploymentStore | null {
    if (!deps.store) {
      res.status(503).json({ error: 'Deployment database is not configured' });
      return null;
    }
    return deps.store;
  }

  function requireDeploymentId(res: Response, rawId: unknown): string | null {
    const id = parseDeploymentIdParam(rawId);
    if (!id) {
      res.status(400).json({ error: 'Valid deployment id is required' });
      return null;
    }
    return id;
  }

  async function resolveSafeRepoUrl(res: Response, rawUrl: string): Promise<string | null> {
    try {
      return await deps.assertSafeGitTarget(rawUrl);
    } catch (validationErr: unknown) {
      const message =
        validationErr instanceof Error
          ? validationErr.message
          : 'A valid HTTP(S) or SSH Git repoURL is required';
      res.status(400).json({ error: message });
      return null;
    }
  }

  app.post('/deploy', deployRateLimiter, async (req: Request, res: Response) => {
    const rawRepoUrl = req.body?.repoURL || req.body?.repoUrl;
    if (!rawRepoUrl || typeof rawRepoUrl !== 'string') {
      return res.status(400).json({ error: 'A valid HTTP(S) or SSH Git repoURL is required' });
    }

    let buildConfig;
    let plainEnvVars;
    try {
      buildConfig = validateBuildConfig({
        installCommand: req.body?.installCommand,
        buildCommand: req.body?.buildCommand,
        outputDir: req.body?.outputDir,
      });
      plainEnvVars = validateEnvVars(req.body?.envVars);
    } catch (configErr: unknown) {
      const message =
        configErr instanceof Error ? configErr.message : 'Invalid build or environment config';
      return res.status(400).json({ error: message });
    }

    let encryptedEnvVars: EncryptedEnvVarRecord[] = [];
    if (plainEnvVars.length > 0) {
      try {
        encryptedEnvVars = plainEnvVars.map(({ key, value }) => ({
          key,
          encryptedValue: deps.encryptSecret(value),
        }));
      } catch (encryptErr: unknown) {
        console.error('Failed to encrypt deployment env vars:', encryptErr);
        return res.status(503).json({
          error: 'Secret encryption is not configured on the server',
        });
      }
    }

    const repoURL = await resolveSafeRepoUrl(res, rawRepoUrl);
    if (!repoURL) return;

    return enqueueDeployment(res, {
      repoURL,
      installCommand: buildConfig.installCommand,
      buildCommand: buildConfig.buildCommand,
      outputDir: buildConfig.outputDir,
      encryptedEnvVars,
    });
  });

  app.get('/deployments', async (_req: Request, res: Response) => {
    const store = requireStore(res);
    if (!store) return;
    try {
      const deployments = await store.listDeployments();
      return res.json({ deployments });
    } catch (err) {
      console.error('Error listing deployments:', err);
      return res.status(500).json({ error: 'Failed to load deployments' });
    }
  });

  app.get('/deployments/:id/env', async (req: Request, res: Response) => {
    const store = requireStore(res);
    if (!store) return;
    const id = requireDeploymentId(res, req.params.id);
    if (!id) return;
    try {
      const detail = await store.getDeploymentById(id);
      if (!detail) {
        return res.status(404).json({ error: 'Deployment not found' });
      }
      return res.json({ keys: detail.envVars.map((item) => item.key) });
    } catch (err) {
      console.error(`Error reading env keys for ${id}:`, err);
      return res.status(500).json({ error: 'Failed to load deployment environment keys' });
    }
  });

  app.post('/deployments/:id/redeploy', deployRateLimiter, async (req: Request, res: Response) => {
    const store = requireStore(res);
    if (!store) return;
    const id = requireDeploymentId(res, req.params.id);
    if (!id) return;
    try {
      const existing = await store.getDeploymentById(id);
      if (!existing) {
        return res.status(404).json({ error: 'Deployment not found' });
      }
      const safeRepoUrl = await resolveSafeRepoUrl(res, existing.repoUrl);
      if (!safeRepoUrl) return;
      return enqueueDeployment(res, {
        repoURL: safeRepoUrl,
        installCommand: existing.installCommand,
        buildCommand: existing.buildCommand,
        outputDir: existing.outputDir,
        encryptedEnvVars: existing.envVars,
      });
    } catch (err) {
      console.error(`Error redeploying ${id}:`, err);
      return res.status(500).json({ error: 'Failed to redeploy project' });
    }
  });

  app.delete('/deployments/:id', async (req: Request, res: Response) => {
    const store = requireStore(res);
    if (!store) return;
    const id = requireDeploymentId(res, req.params.id);
    if (!id) return;
    try {
      const deleted = await store.deleteDeployment(id);
      if (!deleted) {
        return res.status(404).json({ error: 'Deployment not found' });
      }
      const cleanups: Promise<unknown>[] = [
        deps.publisher.hDel(REDIS_KEYS.statusHash, id),
        deps.deleteS3Prefix(`${getSourcePrefix(id)}/`),
        deps.deleteS3Prefix(`${getDistPrefix(id)}/`),
      ];
      if (deps.publisher.del) {
        cleanups.push(deps.publisher.del(REDIS_KEYS.logsList(id)));
      }
      await Promise.allSettled(cleanups);
      return res.json({ deleted: true, id });
    } catch (err) {
      console.error(`Error deleting deployment ${id}:`, err);
      return res.status(500).json({ error: 'Failed to delete deployment' });
    }
  });

  app.get('/health', (_req: Request, res: Response) => {
    res.json({
      status: 'ok',
      message: 'Outpost API Service is running',
    });
  });

  app.get('/status', async (req: Request, res: Response) => {
    const id = requireDeploymentId(res, req.query.id);
    if (!id) return;
    try {
      const status = await deps.subscriber.hGet(REDIS_KEYS.statusHash, id);
      if (status) {
        return res.json({ status: status as DeploymentStatus });
      }
      if (deps.store) {
        const detail = await deps.store.getDeploymentById(id);
        if (detail) {
          return res.json({ status: detail.status });
        }
      }
      return res.json({ status: 'unknown' as DeploymentStatus });
    } catch (err: unknown) {
      console.error('Error reading status from Redis:', err);
      return res.status(500).json({ error: 'Internal server error reading status' });
    }
  });

  app.get('/logs', async (req: Request, res: Response) => {
    const id = requireDeploymentId(res, req.query.id);
    if (!id) return;
    let fromIndex = 0;
    if (req.query.fromIndex !== undefined) {
      const rawFrom = String(req.query.fromIndex).trim();
      if (!/^\d+$/.test(rawFrom)) {
        return res.status(400).json({ error: 'fromIndex must be a non-negative integer' });
      }
      fromIndex = Number(rawFrom);
      if (!Number.isSafeInteger(fromIndex)) {
        return res.status(400).json({ error: 'fromIndex must be a safe non-negative integer' });
      }
    }
    try {
      const logs = await deps.subscriber.lRange(REDIS_KEYS.logsList(id), fromIndex, -1);
      return res.json({ logs, nextIndex: fromIndex + logs.length });
    } catch (err: unknown) {
      console.error('Error reading logs from Redis:', err);
      return res.status(500).json({ error: 'Internal server error reading logs' });
    }
  });

  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    const status = (err as { status?: number } | null)?.status;
    if (status === 400 || status === 413) {
      return res.status(status).json({ error: 'Invalid or oversized JSON payload' });
    }
    console.error('Unhandled API error:', err);
    return res.status(500).json({ error: 'Internal server error' });
  });

  return app;
}

async function start() {
  const subscriber = createOutpostRedisClient('api-sub');
  const publisher = createOutpostRedisClient('api-pub');
  const store = getDatabaseUrl() ? createPgDeploymentStore() : null;
  const app = createApiApp({ publisher, subscriber, store });
  const port = getEnvNumber('PORT', 3000);

  try {
    await ensureRedisConnected(publisher);
    await ensureRedisConnected(subscriber);
    if (store) {
      await store.ensureSchema();
    }
    const server = app.listen(port, () => console.log(`Outpost API listening on port ${port}`));

    registerGracefulShutdown('api', async () => {
      await new Promise<void>((resolve) => server.close(() => resolve()));
      await closeRedisClients(publisher, subscriber);
      if (store) {
        await store.close();
      }
    });
  } catch (err) {
    console.error('API startup error:', err);
    process.exit(1);
  }
}

if (require.main === module) {
  void start();
}
