import fs from 'fs';
import path from 'path';
import {
  DeploymentStatus,
  type DeploymentStore,
  REDIS_KEYS,
  S3_PREFIXES,
  closeRedisClients,
  createOutpostRedisClient,
  createPgDeploymentStore,
  decryptSecret,
  deleteS3Prefix,
  downloadS3Folder,
  ensureRedisConnected,
  getDatabaseUrl,
  getDistPrefix,
  getEnvNumber,
  getSourcePrefix,
  getTempWorkDir,
  isValidDeploymentId,
  registerGracefulShutdown,
  removeDirSafe,
} from '@outpost/shared';
import { copyFinalDist, copyStaticFiles } from './artifacts.js';
import { type BuildProjectOptions, buildProject, redactSecrets } from './utils.js';

export interface WorkerPublisher {
  hGet?(key: string, field: string): Promise<string | null | undefined>;
  hSet(key: string, field: string, value: string): Promise<number>;
  hDel?(key: string, field: string): Promise<number>;
  rPush(key: string, value: string): Promise<number>;
  expire(key: string, seconds: number): Promise<boolean | number>;
  eval?(script: string, options: { keys: string[]; arguments: string[] }): Promise<unknown>;
}

const MARK_DEPLOYED_IF_NOT_FAILED_LUA = `
local cur = redis.call('HGET', KEYS[1], ARGV[1])
if not cur or cur == 'failed' then return 0 end
redis.call('HSET', KEYS[1], ARGV[1], 'deployed')
return 1
`;

const MARK_FAILED_IF_EXISTS_LUA = `
local cur = redis.call('HGET', KEYS[1], ARGV[1])
if not cur then return 0 end
redis.call('HSET', KEYS[1], ARGV[1], 'failed')
return 1
`;

export interface StaleJobReaperClient {
  hGetAll(key: string): Promise<Record<string, string>>;
  hGet(key: string, field: string): Promise<string | null | undefined>;
  hSet(key: string, field: string, value: string): Promise<number>;
  hDel(key: string, field: string): Promise<number>;
  rPush(key: string, value: string): Promise<number>;
  expire(key: string, seconds: number): Promise<boolean | number>;
}

function getLogTtlSeconds(): number {
  return getEnvNumber('LOGS_EXPIRY_SECONDS', 86400);
}

/**
 * Marks jobs stuck in `processing` past `staleAfterMs` as `failed` so crashed workers do not leave
 * deployments permanently stuck in `building`.
 */
export async function reapStaleJobs(
  client: StaleJobReaperClient,
  staleAfterMs: number,
  nowMs: number = Date.now(),
  deleteS3PrefixFn: (prefix: string) => Promise<void> = deleteS3Prefix,
  store?: DeploymentStore | null,
): Promise<string[]> {
  const entries = await client.hGetAll(REDIS_KEYS.processingHash);
  const reaped: string[] = [];
  const logTtl = getLogTtlSeconds();

  for (const [id, startedAtRaw] of Object.entries(entries)) {
    const startedAt = Number(startedAtRaw);
    if (!Number.isFinite(startedAt)) {
      await client.hDel(REDIS_KEYS.processingHash, id);
      continue;
    }
    if (nowMs - startedAt <= staleAfterMs) {
      continue;
    }

    const currentStatus = await client.hGet(REDIS_KEYS.statusHash, id);
    if (currentStatus === 'building' || currentStatus === 'uploaded') {
      const logKey = REDIS_KEYS.logsList(id);
      await Promise.allSettled([
        client.rPush(logKey, '✖ Deployment failed: worker timed out or crashed'),
        client.hSet(REDIS_KEYS.statusHash, id, 'failed'),
        client.expire(logKey, logTtl),
        deleteS3PrefixFn(`${getSourcePrefix(id)}/`),
        ...(store ? [store.updateDeploymentStatus(id, 'failed')] : []),
      ]);
      reaped.push(id);
    }
    await client.hDel(REDIS_KEYS.processingHash, id);
  }

  return reaped;
}

export interface WorkerDeps {
  publisher: WorkerPublisher;
  store?: DeploymentStore | null;
  decryptSecret?: (payload: string) => string;
  downloadS3Folder: (prefix: string, targetBaseDir: string) => Promise<void>;
  buildProject: (
    projectDir: string,
    onLog: (log: string) => Promise<void> | void,
    customDeps?: undefined,
    buildOptions?: BuildProjectOptions,
  ) => Promise<{ ranBuild: boolean }>;
  copyFinalDist: (
    id: string,
    baseDir: string,
    s3Override?: undefined,
    customDistDirOverride?: string | null,
  ) => Promise<void>;
  copyStaticFiles: (id: string, baseDir: string) => Promise<void>;
  deleteS3Prefix: (prefix: string) => Promise<void>;
  removeDirSafe: (dirPath: string) => void;
}

export async function processJob(id: string, customDeps?: Partial<WorkerDeps>): Promise<void> {
  if (!isValidDeploymentId(id)) {
    console.error(`Ignoring invalid deployment ID from queue: ${id}`);
    return;
  }

  if (!customDeps?.publisher) {
    throw new Error('Worker publisher is required');
  }

  const deps: WorkerDeps = {
    publisher: customDeps.publisher,
    store: customDeps.store ?? null,
    decryptSecret: customDeps.decryptSecret ?? decryptSecret,
    downloadS3Folder: customDeps.downloadS3Folder ?? downloadS3Folder,
    buildProject: customDeps.buildProject ?? buildProject,
    copyFinalDist: customDeps.copyFinalDist ?? copyFinalDist,
    copyStaticFiles: customDeps.copyStaticFiles ?? copyStaticFiles,
    deleteS3Prefix: customDeps.deleteS3Prefix ?? deleteS3Prefix,
    removeDirSafe: customDeps.removeDirSafe ?? removeDirSafe,
  };

  const updateDbStatus = async (status: DeploymentStatus) => {
    if (deps.store) {
      await deps.store.updateDeploymentStatus(id, status).catch((err) => {
        console.error(`Failed to update DB status for ${id}:`, err);
      });
    }
  };

  const setStatus = async (status: DeploymentStatus) => {
    await deps.publisher.hSet(REDIS_KEYS.statusHash, id, status);
    await updateDbStatus(status);
  };

  const workDir = getTempWorkDir('worker');
  const projectDir = path.join(workDir, S3_PREFIXES.source, id);
  const logKey = REDIS_KEYS.logsList(id);
  const secretValues: string[] = [];
  let shouldExpireLogs = true;

  try {
    await setStatus('building');
    await deps.publisher.rPush(logKey, '✦ Downloading source code from storage...');
    await deps.downloadS3Folder(getSourcePrefix(id), workDir);
    await deps.publisher.rPush(logKey, '✦ Source code downloaded.');

    const detail = deps.store ? await deps.store.getDeploymentById(id) : null;
    const projectEnv: Record<string, string> = {};
    if (detail?.envVars && detail.envVars.length > 0) {
      const decrypt = deps.decryptSecret ?? decryptSecret;
      for (const item of detail.envVars) {
        const plain = decrypt(item.encryptedValue);
        projectEnv[item.key] = plain;
        secretValues.push(plain);
      }
      await deps.publisher.rPush(
        logKey,
        `✦ Loaded ${detail.envVars.length} encrypted environment variable(s).`,
      );
    }

    const hasPackageJson = fs.existsSync(path.join(projectDir, 'package.json'));
    const hasCustomCommand = Boolean(
      detail?.installCommand?.trim() || detail?.buildCommand?.trim(),
    );

    if (hasPackageJson || hasCustomCommand) {
      await deps.publisher.rPush(logKey, '✦ Starting build pipeline...');
      const { ranBuild } = await deps.buildProject(
        projectDir,
        async (log) => {
          await deps.publisher.rPush(logKey, redactSecrets(log, secretValues));
        },
        undefined,
        {
          installCommand: detail?.installCommand ?? null,
          buildCommand: detail?.buildCommand ?? null,
          env: projectEnv,
          secretValues,
        },
      );
      await deps.publisher.rPush(logKey, '✦ Build completed successfully.');

      await deps.publisher.rPush(logKey, '✦ Copying build artifacts to production storage...');
      if (ranBuild) {
        await deps.copyFinalDist(id, projectDir, undefined, detail?.outputDir ?? null);
      } else {
        try {
          await deps.copyFinalDist(id, projectDir, undefined, detail?.outputDir ?? null);
        } catch (distErr: unknown) {
          const msg = distErr instanceof Error ? distErr.message : String(distErr);
          await deps.publisher.rPush(logKey, `✦ Notice: ${msg}. Falling back to static files...`);
          await deps.copyStaticFiles(id, projectDir);
        }
      }
    } else {
      await deps.publisher.rPush(logKey, '✦ No package.json found. Deploying as a static site...');
      await deps.publisher.rPush(logKey, '✦ Copying static files to production storage...');
      await deps.copyStaticFiles(id, projectDir);
    }

    const cleanupOrphanedDist = async () => {
      console.warn(
        `Deployment ${id} was already marked failed externally; skipping deployed update.`,
      );
      try {
        await deps.deleteS3Prefix(`${getDistPrefix(id)}/`);
      } catch (distCleanupErr) {
        console.error(`Failed to clean up orphaned dist prefix for id: ${id}`, distCleanupErr);
      }
    };

    if (deps.publisher.eval) {
      const updated = await deps.publisher.eval(MARK_DEPLOYED_IF_NOT_FAILED_LUA, {
        keys: [REDIS_KEYS.statusHash],
        arguments: [id],
      });
      if (Number(updated) === 0) {
        await cleanupOrphanedDist();
        return;
      }
      await updateDbStatus('deployed');
      await deps.publisher.rPush(logKey, '✦ Artifacts uploaded. Deployment live!');
    } else {
      if (deps.publisher.hGet) {
        const latestStatus = await deps.publisher.hGet(REDIS_KEYS.statusHash, id);
        if (!latestStatus || latestStatus === 'failed') {
          await cleanupOrphanedDist();
          return;
        }
      }
      await setStatus('deployed');
      await deps.publisher.rPush(logKey, '✦ Artifacts uploaded. Deployment live!');
    }
  } catch (error: unknown) {
    console.error(`Build failed for id: ${id}`, error);
    const msg = redactSecrets(error instanceof Error ? error.message : String(error), secretValues);
    let stillExists = true;
    if (deps.publisher.eval) {
      const updated = await deps.publisher
        .eval(MARK_FAILED_IF_EXISTS_LUA, {
          keys: [REDIS_KEYS.statusHash],
          arguments: [id],
        })
        .catch(() => 1);
      stillExists = Number(updated) !== 0;
    } else if (deps.publisher.hGet) {
      const latestStatus = await deps.publisher.hGet(REDIS_KEYS.statusHash, id).catch(() => null);
      stillExists = Boolean(latestStatus);
      if (stillExists) {
        await deps.publisher.hSet(REDIS_KEYS.statusHash, id, 'failed').catch(() => {});
      }
    } else {
      await deps.publisher.hSet(REDIS_KEYS.statusHash, id, 'failed').catch(() => {});
    }

    if (stillExists) {
      await Promise.allSettled([
        deps.publisher.rPush(logKey, `✖ Deployment failed: ${msg}`),
        updateDbStatus('failed'),
        deps.deleteS3Prefix(`${getDistPrefix(id)}/`),
      ]);
    } else {
      shouldExpireLogs = false;
      console.warn(`Deployment ${id} was deleted mid-build; skipping failed status update.`);
      await deps.deleteS3Prefix(`${getDistPrefix(id)}/`).catch(() => {});
    }
  } finally {
    deps.removeDirSafe(projectDir);
    try {
      await deps.deleteS3Prefix(`${getSourcePrefix(id)}/`);
    } catch (cleanupErr) {
      console.error(`Failed to clean up S3 source prefix for id: ${id}`, cleanupErr);
    }
    if (shouldExpireLogs) {
      const logTtl = getLogTtlSeconds();
      try {
        await deps.publisher.expire(logKey, logTtl);
      } catch (expireErr) {
        console.error(`Failed to set log TTL for id: ${id}`, expireErr);
      }
    }
  }
}

export interface WorkerTickDeps {
  subscriber: { brPop(key: string, timeoutSeconds: number): Promise<{ element: string } | null> };
  publisher: StaleJobReaperClient & WorkerPublisher;
  store?: DeploymentStore | null;
  deleteS3Prefix?: (prefix: string) => Promise<void>;
  processJobFn?: (id: string, deps: Partial<WorkerDeps>) => Promise<void>;
  onActiveJobChange?: (job: Promise<void> | null) => void;
}

/**
 * Executes a single worker poll iteration: reaps stale jobs when due, pops one job,
 * and runs it with a periodic processing heartbeat.
 */
export async function runWorkerTick(
  deps: WorkerTickDeps,
  options: {
    pollTimeoutSeconds: number;
    staleAfterMs: number;
    lastReapAt: number;
    nowMs?: number;
  },
): Promise<{ lastReapAt: number; processedId: string | null }> {
  const now = options.nowMs ?? Date.now();
  let lastReapAt = options.lastReapAt;
  if (now - lastReapAt >= options.staleAfterMs / 2) {
    lastReapAt = now;
    await reapStaleJobs(
      deps.publisher,
      options.staleAfterMs,
      now,
      deps.deleteS3Prefix ?? deleteS3Prefix,
      deps.store,
    );
  }

  const response = await deps.subscriber.brPop(REDIS_KEYS.buildQueue, options.pollTimeoutSeconds);
  if (!response?.element) {
    return { lastReapAt, processedId: null };
  }

  const jobId = response.element;
  let heartbeatTimer: ReturnType<typeof setInterval> | null = null;
  if (isValidDeploymentId(jobId)) {
    await deps.publisher.hSet(REDIS_KEYS.processingHash, jobId, String(Date.now()));
    const heartbeatMs = Math.max(1000, Math.floor(options.staleAfterMs / 3));
    heartbeatTimer = setInterval(() => {
      void deps.publisher
        .hSet(REDIS_KEYS.processingHash, jobId, String(Date.now()))
        .catch(() => {});
    }, heartbeatMs);
  }

  const runJob = deps.processJobFn ?? processJob;
  const activeJob = runJob(jobId, {
    publisher: deps.publisher,
    store: deps.store ?? null,
  }).finally(async () => {
    if (heartbeatTimer) {
      clearInterval(heartbeatTimer);
      heartbeatTimer = null;
    }
    if (isValidDeploymentId(jobId)) {
      await deps.publisher.hDel(REDIS_KEYS.processingHash, jobId).catch(() => {});
    }
  });
  deps.onActiveJobChange?.(activeJob);
  try {
    await activeJob;
  } finally {
    deps.onActiveJobChange?.(null);
  }
  return { lastReapAt, processedId: jobId };
}

async function main(): Promise<void> {
  const subscriber = createOutpostRedisClient('worker-sub');
  const publisher = createOutpostRedisClient('worker-pub');
  const store = getDatabaseUrl() ? createPgDeploymentStore() : null;

  let running = true;
  let activeJob: Promise<void> | null = null;

  await ensureRedisConnected(subscriber);
  await ensureRedisConnected(publisher);
  if (store) {
    await store.ensureSchema();
  }
  console.log('Outpost Worker connected to Redis. Waiting for build jobs...');

  registerGracefulShutdown('worker', async () => {
    running = false;
    if (activeJob) {
      console.log('Waiting for active build job to finish before exiting...');
      await activeJob;
    }
    await closeRedisClients(subscriber, publisher);
    if (store) {
      await store.close();
    }
  });

  const retryDelayMs = getEnvNumber('WORKER_RETRY_DELAY_MS', 2000);
  const pollTimeoutSeconds = getEnvNumber('WORKER_POLL_TIMEOUT_SECONDS', 5);
  const staleAfterMs =
    getEnvNumber('BUILD_TIMEOUT_MS', 300000) + getEnvNumber('WORKER_STALE_GRACE_MS', 60000);
  let lastReapAt = 0;

  while (running) {
    try {
      await ensureRedisConnected(subscriber);
      await ensureRedisConnected(publisher);

      const tick = await runWorkerTick(
        {
          subscriber,
          publisher,
          store,
          onActiveJobChange: (job) => {
            activeJob = job;
          },
        },
        { pollTimeoutSeconds, staleAfterMs, lastReapAt },
      );
      lastReapAt = tick.lastReapAt;
    } catch (loopErr) {
      activeJob = null;
      if (!running) break;
      console.error(`Worker loop encountered an error, retrying in ${retryDelayMs}ms...`, loopErr);
      await new Promise((resolve) => setTimeout(resolve, retryDelayMs));
    }
  }
}

if (require.main === module) {
  main().catch((err) => {
    console.error('Fatal worker error:', err);
    process.exit(1);
  });
}
