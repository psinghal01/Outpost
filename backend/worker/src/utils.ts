import { spawn, spawnSync } from 'child_process';
import path from 'path';
import fs from 'fs';
import { buildSandboxedEnv, getEnvNumber } from '@outpost/shared';

type PackageManager = 'npm' | 'pnpm' | 'yarn';

const PM_CONFIG: Record<
  PackageManager,
  {
    installArgs: string[];
    retryArgs: string[];
    workspaceBuildArgs: string[];
  }
> = {
  npm: {
    installArgs: ['install', '--engine-strict=false', '--legacy-peer-deps'],
    retryArgs: ['install', '--ignore-scripts', '--legacy-peer-deps'],
    workspaceBuildArgs: ['run', 'build', '--workspaces', '--if-present'],
  },
  pnpm: {
    installArgs: ['install', '--engine-strict=false', '--no-frozen-lockfile'],
    retryArgs: [
      'install',
      '--ignore-scripts',
      '--no-strict-peer-dependencies',
      '--engine-strict=false',
      '--no-frozen-lockfile',
    ],
    workspaceBuildArgs: ['--recursive', '--if-present', 'run', 'build'],
  },
  yarn: {
    installArgs: ['install', '--ignore-engines'],
    retryArgs: ['install', '--ignore-scripts', '--ignore-engines'],
    workspaceBuildArgs: ['workspaces', 'run', 'build'],
  },
};

function workerEnv(extraEnv: Record<string, string> = {}): NodeJS.ProcessEnv {
  return buildSandboxedEnv({
    ...extraEnv,
    CI: extraEnv.CI ?? process.env.BUILD_CI ?? 'false',
    HUSKY: '0',
    COREPACK_ENABLE_DOWNLOAD_PROMPT: '0',
    npm_config_engine_strict: 'false',
    npm_config_audit: 'false',
    npm_config_fund: 'false',
  });
}

/**
 * Redacts sensitive environment variable values (>= 3 chars) from build log lines.
 */
export function redactSecrets(text: string, secretValues: string[] = []): string {
  if (!text || secretValues.length === 0) return text;
  const uniqueSorted = Array.from(new Set(secretValues.filter((v) => v.length >= 3))).sort(
    (a, b) => b.length - a.length,
  );
  let output = text;
  for (const secret of uniqueSorted) {
    if (output.includes(secret)) {
      output = output.split(secret).join('[REDACTED]');
    }
  }
  return output;
}

function quoteWinArg(arg: string): string {
  if (/^[a-zA-Z0-9_./:=@-]+$/.test(arg)) return arg;
  return `"${arg.replace(/"/g, '\\"')}"`;
}

function spawnCrossPlatform(
  cmd: string,
  args: string[],
  options: { cwd?: string; env: NodeJS.ProcessEnv; detached?: boolean },
) {
  if (process.platform === 'win32') {
    if (cmd === 'node') {
      return spawn(process.execPath, args, {
        cwd: options.cwd,
        shell: false,
        env: options.env,
        windowsHide: true,
      });
    }
    const commandLine = [cmd, ...args.map(quoteWinArg)].join(' ');
    return spawn(commandLine, {
      cwd: options.cwd,
      shell: true,
      env: options.env,
      windowsHide: true,
    });
  }
  return spawn(cmd, args, {
    cwd: options.cwd,
    shell: false,
    detached: options.detached,
    env: options.env,
  });
}

function checkCommandExists(cmd: string): Promise<boolean> {
  return new Promise((resolve) => {
    const proc = spawnCrossPlatform(cmd, ['--version'], {
      env: workerEnv(),
    });
    proc.on('error', () => resolve(false));
    proc.on('close', (code) => resolve(code === 0));
  });
}

function killProcessTree(proc: ReturnType<typeof spawn>, signal: NodeJS.Signals): void {
  if (proc.pid && process.platform === 'win32') {
    const res = spawnSync('taskkill', ['/pid', String(proc.pid), '/T', '/F'], {
      stdio: 'ignore',
      windowsHide: true,
    });
    if (res.status === 0) {
      return;
    }
  } else if (proc.pid) {
    try {
      process.kill(-proc.pid, signal);
      return;
    } catch {
      // Fallback to direct kill
    }
  }
  try {
    proc.kill(signal);
  } catch {
    // Process already exited
  }
}

export interface RunProcessOptions {
  env?: Record<string, string>;
  secretValues?: string[];
  useShell?: boolean;
}

export function runProcess(
  cmd: string,
  args: string[],
  cwd: string,
  logPrefix: string,
  onLog: (log: string) => Promise<void> | void,
  options: RunProcessOptions = {},
): Promise<void> {
  return new Promise((resolve, reject) => {
    const fullCommand = args.length > 0 ? `${cmd} ${args.join(' ')}` : cmd;
    const timeoutMs = getEnvNumber('BUILD_TIMEOUT_MS', 300000);
    const killGraceMs = getEnvNumber('BUILD_KILL_GRACE_MS', 3000);
    const maxLogLines = getEnvNumber('MAX_BUILD_LOG_LINES', 5000);
    const env = workerEnv(options.env);
    const secretValues = options.secretValues ?? [];

    let proc: ReturnType<typeof spawn>;
    if (options.useShell) {
      if (process.platform === 'win32') {
        proc = spawn(fullCommand, {
          cwd,
          shell: true,
          env,
          windowsHide: true,
        });
      } else {
        proc = spawn('sh', ['-c', fullCommand], {
          cwd,
          shell: false,
          detached: true,
          env,
        });
      }
    } else {
      const parts = cmd.trim().split(/\s+/);
      const spawnCmd = parts[0] ?? cmd;
      const spawnArgs = [...parts.slice(1), ...args];
      proc = spawnCrossPlatform(spawnCmd, spawnArgs, {
        cwd,
        detached: process.platform !== 'win32',
        env,
      });
    }

    let settled = false;
    let timedOut = false;
    let forceKillTimer: ReturnType<typeof setTimeout> | null = null;
    let logChain = Promise.resolve();
    let loggedLines = 0;
    let truncatedLogged = false;
    const flushLogs = (lines: string[]) => {
      if (lines.length === 0) return;
      logChain = logChain.then(() =>
        Promise.all(
          lines.map((line) =>
            Promise.resolve(onLog(line)).catch((err) => console.error('Failed to push log:', err)),
          ),
        ).then(() => undefined),
      );
    };

    const createLineFlusher = (isError: boolean) => {
      let buffer = '';
      const collectLine = (rawLine: string, out: string[]) => {
        const trimmed = redactSecrets(rawLine.trim(), secretValues);
        if (!trimmed) return;
        if (isError) {
          console.error(`[${logPrefix}-err] ${trimmed}`);
        } else {
          console.log(`[${logPrefix}] ${trimmed}`);
        }
        if (loggedLines < maxLogLines) {
          loggedLines++;
          out.push(`[${logPrefix}] ${trimmed}`);
        } else if (!truncatedLogged) {
          truncatedLogged = true;
          out.push(`[${logPrefix}] ... build log output truncated (limit ${maxLogLines} lines)`);
        }
      };
      return {
        push(chunk: Buffer) {
          buffer += chunk.toString();
          const lines = buffer.split(/\r?\n/);
          buffer = lines.pop() ?? '';
          const batch: string[] = [];
          for (const line of lines) {
            collectLine(line, batch);
          }
          flushLogs(batch);
        },
        flush() {
          if (buffer) {
            const batch: string[] = [];
            collectLine(buffer, batch);
            buffer = '';
            flushLogs(batch);
          }
        },
      };
    };

    const stdoutFlusher = createLineFlusher(false);
    const stderrFlusher = createLineFlusher(true);

    const timer = setTimeout(() => {
      timedOut = true;
      killProcessTree(proc, 'SIGTERM');
      forceKillTimer = setTimeout(() => {
        killProcessTree(proc, 'SIGKILL');
        proc.stdout?.destroy();
        proc.stderr?.destroy();
        if (!settled) {
          settled = true;
          stdoutFlusher.flush();
          stderrFlusher.flush();
          void logChain.finally(() => {
            reject(new Error(`${fullCommand} timed out after ${timeoutMs}ms`));
          });
        }
      }, killGraceMs);
    }, timeoutMs);

    proc.stdout?.on('data', (data: Buffer) => stdoutFlusher.push(data));
    proc.stderr?.on('data', (data: Buffer) => stderrFlusher.push(data));

    proc.on('error', async (err) => {
      clearTimeout(timer);
      if (forceKillTimer) clearTimeout(forceKillTimer);
      stdoutFlusher.flush();
      stderrFlusher.flush();
      await logChain;
      if (!settled) {
        settled = true;
        reject(err);
      }
    });

    proc.on('close', async (code) => {
      clearTimeout(timer);
      if (forceKillTimer) clearTimeout(forceKillTimer);
      stdoutFlusher.flush();
      stderrFlusher.flush();
      await logChain;
      if (settled) return;
      settled = true;
      if (timedOut) {
        reject(new Error(`${fullCommand} timed out after ${timeoutMs}ms`));
      } else if (code !== 0) {
        reject(new Error(`${fullCommand} failed with exit code ${code}`));
      } else {
        resolve();
      }
    });
  });
}

export interface BuildProjectOptions {
  installCommand?: string | null;
  buildCommand?: string | null;
  env?: Record<string, string>;
  secretValues?: string[];
}

export interface BuildProjectDeps {
  checkCommandExists: (cmd: string) => Promise<boolean>;
  runProcess: (
    cmd: string,
    args: string[],
    cwd: string,
    logPrefix: string,
    onLog: (log: string) => Promise<void> | void,
    options?: RunProcessOptions,
  ) => Promise<void>;
}

export async function buildProject(
  projectDir: string,
  onLog: (log: string) => Promise<void> | void,
  customDeps?: Partial<BuildProjectDeps>,
  buildOptions: BuildProjectOptions = {},
): Promise<{ ranBuild: boolean }> {
  const deps: BuildProjectDeps = {
    checkCommandExists: customDeps?.checkCommandExists ?? checkCommandExists,
    runProcess: customDeps?.runProcess ?? runProcess,
  };
  const pkgPath = path.join(projectDir, 'package.json');
  const procOptions: RunProcessOptions = {
    ...(buildOptions.env ? { env: buildOptions.env } : {}),
    ...(buildOptions.secretValues ? { secretValues: buildOptions.secretValues } : {}),
  };

  let hasRootBuildScript = false;
  let hasWorkspacesConfig = false;
  let declaredPackageManager = '';
  if (fs.existsSync(pkgPath)) {
    try {
      const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
      hasRootBuildScript = Boolean(
        typeof pkg.scripts?.build === 'string' && pkg.scripts.build.trim(),
      );
      hasWorkspacesConfig =
        Array.isArray(pkg.workspaces) ||
        Boolean(pkg.workspaces && Array.isArray(pkg.workspaces.packages));
      if (typeof pkg.packageManager === 'string') {
        declaredPackageManager = pkg.packageManager.trim().toLowerCase();
      }
    } catch {
      throw new Error('Invalid package.json: failed to parse JSON');
    }
  }

  let pmKey: PackageManager = 'npm';
  if (
    fs.existsSync(path.join(projectDir, 'pnpm-lock.yaml')) ||
    fs.existsSync(path.join(projectDir, 'pnpm-workspace.yaml'))
  ) {
    pmKey = 'pnpm';
  } else if (fs.existsSync(path.join(projectDir, 'yarn.lock'))) {
    pmKey = 'yarn';
  } else if (declaredPackageManager.startsWith('pnpm@') || declaredPackageManager === 'pnpm') {
    pmKey = 'pnpm';
  } else if (declaredPackageManager.startsWith('yarn@') || declaredPackageManager === 'yarn') {
    pmKey = 'yarn';
  }

  const pmConfig = PM_CONFIG[pmKey];
  const isAvailable = await deps.checkCommandExists(pmKey);
  let pmCmd: string = pmKey;
  if (!isAvailable) {
    await onLog(`[notice] '${pmKey}' not found on PATH. Executing via 'npx --yes ${pmKey}'...`);
    pmCmd = `npx --yes ${pmKey}`;
  }

  const customInstall = buildOptions.installCommand?.trim();
  if (customInstall) {
    await onLog(`[install] Running custom install command: ${customInstall}`);
    await deps.runProcess(customInstall, [], projectDir, 'install', onLog, {
      ...procOptions,
      useShell: true,
    });
  } else if (fs.existsSync(pkgPath)) {
    const allowInstallScripts = process.env.ALLOW_INSTALL_SCRIPTS === 'true';
    const primaryInstallArgs = allowInstallScripts ? pmConfig.installArgs : pmConfig.retryArgs;

    await onLog(`[install] Running ${pmCmd} ${primaryInstallArgs.join(' ')}...`);
    try {
      await deps.runProcess(pmCmd, primaryInstallArgs, projectDir, 'install', onLog, procOptions);
    } catch (err: unknown) {
      const errMsg = err instanceof Error ? err.message : String(err);
      const isNonScriptError =
        /\b(enotfound|econnrefused|econnreset|etimedout|e404|404 not found|timed out)\b/i.test(
          errMsg,
        );
      if (!allowInstallScripts || isNonScriptError) {
        throw err;
      }
      await onLog(`[install-warn] Initial install failed: ${errMsg}`);
      await onLog('[install] Retrying install with --ignore-scripts...');
      await deps.runProcess(pmCmd, pmConfig.retryArgs, projectDir, 'install', onLog, procOptions);
    }
  }

  const customBuild = buildOptions.buildCommand?.trim();
  if (customBuild) {
    await onLog(`[build] Running custom build command: ${customBuild}`);
    await deps.runProcess(customBuild, [], projectDir, 'build', onLog, {
      ...procOptions,
      useShell: true,
    });
    return { ranBuild: true };
  }

  if (hasRootBuildScript) {
    await onLog(`[build] Running ${pmCmd} run build...`);
    await deps.runProcess(pmCmd, ['run', 'build'], projectDir, 'build', onLog, procOptions);
    return { ranBuild: true };
  }

  const isMonorepo =
    fs.existsSync(path.join(projectDir, 'pnpm-workspace.yaml')) || hasWorkspacesConfig;

  if (isMonorepo) {
    await onLog(
      '[build] Monorepo detected without root build script. Running workspace recursive build...',
    );
    await deps.runProcess(
      pmCmd,
      pmConfig.workspaceBuildArgs,
      projectDir,
      'build',
      onLog,
      procOptions,
    );
    return { ranBuild: true };
  }

  await onLog('[build] No "build" script detected in package.json. Skipping build step.');
  return { ranBuild: false };
}
