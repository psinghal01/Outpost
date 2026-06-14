import { spawn } from 'child_process';
import path from 'path';
import fs from 'fs';

function checkCommandExists(cmd: string): Promise<boolean> {
  return new Promise((resolve) => {
    if (cmd.includes(' ')) {
      resolve(true);
      return;
    }
    const proc = spawn(cmd, ['--version'], { shell: true });
    proc.on('error', () => resolve(false));
    proc.on('close', (code) => resolve(code === 0));
  });
}

function runProcess(
  cmd: string,
  args: string[],
  cwd: string,
  logPrefix: string,
  onLog: (log: string) => void,
): Promise<void> {
  return new Promise((resolve, reject) => {
    const fullCommand = `${cmd} ${args.join(' ')}`;
    const proc = spawn(fullCommand, {
      cwd,
      shell: true,
      env: {
        ...process.env,
        CI: 'true',
        HUSKY: '0',
        COREPACK_ENABLE_DOWNLOAD_PROMPT: '0',
        npm_config_engine_strict: 'false',
        npm_config_audit: 'false',
        npm_config_fund: 'false',
      },
    });

    proc.stdout?.on('data', (data) => {
      const lines = data.toString().split('\n');
      lines.forEach((line: string) => {
        if (line.trim()) {
          console.log(`[${logPrefix}] ${line.trim()}`);
          onLog(`[${logPrefix}] ${line.trim()}`);
        }
      });
    });

    proc.stderr?.on('data', (data) => {
      const lines = data.toString().split('\n');
      lines.forEach((line: string) => {
        if (line.trim()) {
          console.error(`[${logPrefix}-err] ${line.trim()}`);
          onLog(`[${logPrefix}-err] ${line.trim()}`);
        }
      });
    });

    proc.on('error', (err) => reject(err));

    proc.on('close', (code) => {
      if (code !== 0) {
        reject(new Error(`${fullCommand} failed with exit code ${code}`));
      } else {
        resolve();
      }
    });
  });
}

export async function buildProject(id: string, onLog: (log: string) => void): Promise<void> {
  const projectDir = path.join(__dirname, `output/${id}`);
  const pkgPath = path.join(projectDir, 'package.json');

  let hasRootBuildScript = false;
  if (fs.existsSync(pkgPath)) {
    try {
      const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
      hasRootBuildScript = Boolean(pkg.scripts && pkg.scripts.build);
    } catch {
      hasRootBuildScript = false;
    }
  }

  // Detect package manager
  let pm = 'npm';
  if (
    fs.existsSync(path.join(projectDir, 'pnpm-lock.yaml')) ||
    fs.existsSync(path.join(projectDir, 'pnpm-workspace.yaml'))
  ) {
    pm = 'pnpm';
  } else if (fs.existsSync(path.join(projectDir, 'yarn.lock'))) {
    pm = 'yarn';
  }

  // Ensure command is available on PATH; fallback to npx if missing
  const isAvailable = await checkCommandExists(pm);
  if (!isAvailable) {
    onLog(`[notice] '${pm}' not found on PATH. Executing via 'npx --yes ${pm}'...`);
    pm = `npx --yes ${pm}`;
  }

  // 1. Install dependencies with engine tolerance flags
  let installArgs = ['install'];
  if (pm.includes('pnpm')) {
    installArgs = ['install', '--engine-strict=false', '--no-frozen-lockfile'];
  } else if (pm.includes('yarn')) {
    installArgs = ['install', '--ignore-engines'];
  } else {
    installArgs = ['install', '--engine-strict=false', '--legacy-peer-deps'];
  }

  onLog(`[install] Running ${pm} ${installArgs.join(' ')}...`);
  try {
    await runProcess(pm, installArgs, projectDir, 'install', onLog);
  } catch (err: any) {
    // If standard install fails (e.g. failing git prepare scripts / peer deps), retry with ignore-scripts
    onLog(`[install-warn] Initial install failed: ${err.message || err}`);
    onLog('[install] Retrying install with --ignore-scripts...');
    if (pm.includes('pnpm')) {
      await runProcess(
        pm,
        [
          'install',
          '--ignore-scripts',
          '--no-strict-peer-dependencies',
          '--engine-strict=false',
          '--no-frozen-lockfile',
        ],
        projectDir,
        'install',
        onLog,
      );
    } else {
      await runProcess(
        pm,
        ['install', '--ignore-scripts', '--legacy-peer-deps'],
        projectDir,
        'install',
        onLog,
      );
    }
  }

  // 2. Build project
  if (hasRootBuildScript) {
    onLog(`[build] Running ${pm} run build...`);
    await runProcess(pm, ['run', 'build'], projectDir, 'build', onLog);
  } else {
    // Check if it's a monorepo without a root build script
    const isMonorepo =
      fs.existsSync(path.join(projectDir, 'pnpm-workspace.yaml')) ||
      fs.existsSync(path.join(projectDir, 'apps')) ||
      fs.existsSync(path.join(projectDir, 'packages'));

    if (isMonorepo) {
      onLog(
        `[build] Monorepo detected without root build script. Running workspace recursive build...`,
      );
      try {
        if (pm.includes('pnpm')) {
          await runProcess(
            pm,
            ['--recursive', '--if-present', 'run', 'build'],
            projectDir,
            'build',
            onLog,
          );
        } else if (pm.includes('yarn')) {
          await runProcess(pm, ['workspaces', 'run', 'build'], projectDir, 'build', onLog);
        } else {
          await runProcess(
            pm,
            ['run', 'build', '--workspaces', '--if-present'],
            projectDir,
            'build',
            onLog,
          );
        }
      } catch (wsErr: any) {
        onLog(`[build-warn] Workspace build warning: ${wsErr.message || wsErr}`);
      }
    } else {
      onLog('[build] No "build" script detected in package.json. Skipping build step.');
    }
  }
}
