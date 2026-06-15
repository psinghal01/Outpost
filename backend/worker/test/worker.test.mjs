import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { processJob, reapStaleJobs, runWorkerTick } from '../dist/index.js';
import { buildProject, redactSecrets, runProcess } from '../dist/utils.js';

function createMockPublisher() {
  const statuses = new Map();
  const logs = [];
  const expiries = new Map();
  return {
    statuses,
    logs,
    expiries,
    publisher: {
      async hSet(_key, field, value) {
        statuses.set(field, value);
        return 1;
      },
      async rPush(_key, value) {
        logs.push(value);
        return logs.length;
      },
      async expire(key, seconds) {
        expiries.set(key, seconds);
        return true;
      },
    },
  };
}

test('processJob ignores invalid deployment IDs', async () => {
  const mock = createMockPublisher();
  await processJob('../bad', { publisher: mock.publisher });
  assert.equal(mock.statuses.size, 0);
  assert.equal(mock.logs.length, 0);
});

test('processJob deploys static site when package.json is absent', async () => {
  const tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), 'outpost-worker-job-'));
  const prevTemp = process.env.TEMP_WORK_DIR;
  process.env.TEMP_WORK_DIR = tmpBase;

  const mock = createMockPublisher();
  let staticCopied = false;
  let distCopied = false;

  try {
    await processJob('abcd1234', {
      publisher: mock.publisher,
      downloadS3Folder: async (_prefix, workDir) => {
        const proj = path.join(workDir, 'output', 'abcd1234');
        fs.mkdirSync(proj, { recursive: true });
        fs.writeFileSync(path.join(proj, 'index.html'), '<h1>Static</h1>');
      },
      copyFinalDist: async () => {
        distCopied = true;
      },
      copyStaticFiles: async () => {
        staticCopied = true;
      },
      deleteS3Prefix: async () => {},
    });

    assert.equal(mock.statuses.get('abcd1234'), 'deployed');
    assert.equal(staticCopied, true);
    assert.equal(distCopied, false);
    assert.ok(mock.expiries.has('logs:abcd1234'));
  } finally {
    if (prevTemp === undefined) delete process.env.TEMP_WORK_DIR;
    else process.env.TEMP_WORK_DIR = prevTemp;
    fs.rmSync(tmpBase, { recursive: true, force: true });
  }
});

test('processJob falls back to static files when package.json has no build script', async () => {
  const tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), 'outpost-worker-nobuild-'));
  const prevTemp = process.env.TEMP_WORK_DIR;
  process.env.TEMP_WORK_DIR = tmpBase;

  const mock = createMockPublisher();
  let staticCopied = false;

  try {
    await processJob('abcd1234', {
      publisher: mock.publisher,
      downloadS3Folder: async (_prefix, workDir) => {
        const proj = path.join(workDir, 'output', 'abcd1234');
        fs.mkdirSync(proj, { recursive: true });
        fs.writeFileSync(path.join(proj, 'package.json'), JSON.stringify({ name: 'static-app' }));
        fs.writeFileSync(path.join(proj, 'index.html'), '<h1>Static</h1>');
      },
      buildProject: async () => ({ ranBuild: false }),
      copyFinalDist: async () => {
        throw new Error('No build output directory (dist/build/out) found');
      },
      copyStaticFiles: async () => {
        staticCopied = true;
      },
      deleteS3Prefix: async () => {},
    });

    assert.equal(mock.statuses.get('abcd1234'), 'deployed');
    assert.equal(staticCopied, true);
  } finally {
    if (prevTemp === undefined) delete process.env.TEMP_WORK_DIR;
    else process.env.TEMP_WORK_DIR = prevTemp;
    fs.rmSync(tmpBase, { recursive: true, force: true });
  }
});

test('processJob marks deployment failed and sets log TTL when build throws', async () => {
  const tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), 'outpost-worker-fail-'));
  const prevTemp = process.env.TEMP_WORK_DIR;
  process.env.TEMP_WORK_DIR = tmpBase;

  const mock = createMockPublisher();

  try {
    await processJob('abcd1234', {
      publisher: mock.publisher,
      downloadS3Folder: async (_prefix, workDir) => {
        const proj = path.join(workDir, 'output', 'abcd1234');
        fs.mkdirSync(proj, { recursive: true });
        fs.writeFileSync(path.join(proj, 'package.json'), JSON.stringify({ name: 'broken-app' }));
      },
      buildProject: async () => {
        throw new Error('npm run build failed with exit code 1');
      },
      deleteS3Prefix: async () => {},
    });

    assert.equal(mock.statuses.get('abcd1234'), 'failed');
    assert.ok(mock.logs.some((l) => l.includes('Deployment failed: npm run build failed')));
    assert.ok(mock.expiries.has('logs:abcd1234'));
  } finally {
    if (prevTemp === undefined) delete process.env.TEMP_WORK_DIR;
    else process.env.TEMP_WORK_DIR = prevTemp;
    fs.rmSync(tmpBase, { recursive: true, force: true });
  }
});

test('buildProject defaults to --ignore-scripts, supports ALLOW_INSTALL_SCRIPTS=true retry, and handles monorepos', async () => {
  const tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), 'outpost-build-test-'));
  const prevAllow = process.env.ALLOW_INSTALL_SCRIPTS;
  try {
    fs.writeFileSync(path.join(tmpBase, 'package.json'), JSON.stringify({ name: 'mono' }));
    fs.writeFileSync(path.join(tmpBase, 'pnpm-workspace.yaml'), 'packages:\n  - apps/*\n');

    // Default safe mode: uses --ignore-scripts from the start
    delete process.env.ALLOW_INSTALL_SCRIPTS;
    const defaultCalls = [];
    const defaultRes = await buildProject(tmpBase, () => {}, {
      checkCommandExists: async () => true,
      runProcess: async (cmd, args) => {
        defaultCalls.push({ cmd, args });
      },
    });
    assert.equal(defaultRes.ranBuild, true);
    assert.equal(defaultCalls.length, 2);
    assert.ok(defaultCalls[0].args.includes('--ignore-scripts'));

    // Opt-in mode: runs scripts first and retries with --ignore-scripts on failure
    process.env.ALLOW_INSTALL_SCRIPTS = 'true';
    const calls = [];
    let installAttempt = 0;
    const logs = [];

    const result = await buildProject(tmpBase, (log) => logs.push(log), {
      checkCommandExists: async () => false,
      runProcess: async (cmd, args) => {
        calls.push({ cmd, args });
        if (args[0] === 'install' && installAttempt === 0) {
          installAttempt++;
          throw new Error('postinstall failed');
        }
      },
    });

    assert.equal(result.ranBuild, true);
    assert.equal(calls.length, 3);
    assert.equal(calls[0].cmd, 'npx --yes pnpm');
    assert.ok(!calls[0].args.includes('--ignore-scripts'));
    assert.ok(calls[1].args.includes('--ignore-scripts'));
    assert.deepEqual(calls[2].args, ['--recursive', '--if-present', 'run', 'build']);
    assert.ok(logs.some((l) => l.includes('Retrying install')));
    delete process.env.ALLOW_INSTALL_SCRIPTS;

    fs.writeFileSync(path.join(tmpBase, 'package.json'), '{bad json');
    await assert.rejects(() => buildProject(tmpBase, () => {}), /Invalid package\.json/);

    // Non-workspace project with an apps/ directory should NOT trigger workspace build
    const nonMonoDir = fs.mkdtempSync(path.join(os.tmpdir(), 'outpost-nonmono-test-'));
    try {
      fs.mkdirSync(path.join(nonMonoDir, 'apps'), { recursive: true });
      fs.writeFileSync(
        path.join(nonMonoDir, 'package.json'),
        JSON.stringify({ name: 'plain-app' }),
      );
      fs.writeFileSync(path.join(nonMonoDir, 'yarn.lock'), '');
      const nonMonoCalls = [];
      const nonMonoRes = await buildProject(nonMonoDir, () => {}, {
        checkCommandExists: async () => true,
        runProcess: async (cmd, args) => {
          nonMonoCalls.push({ cmd, args });
        },
      });
      assert.equal(nonMonoRes.ranBuild, false);
      assert.equal(nonMonoCalls.length, 1);
    } finally {
      fs.rmSync(nonMonoDir, { recursive: true, force: true });
    }
  } finally {
    if (prevAllow === undefined) delete process.env.ALLOW_INSTALL_SCRIPTS;
    else process.env.ALLOW_INSTALL_SCRIPTS = prevAllow;
    fs.rmSync(tmpBase, { recursive: true, force: true });
  }
});

test('runProcess enforces timeout and kills runaway child processes', async () => {
  const prevTimeout = process.env.BUILD_TIMEOUT_MS;
  const prevGrace = process.env.BUILD_KILL_GRACE_MS;
  process.env.BUILD_TIMEOUT_MS = '100';
  process.env.BUILD_KILL_GRACE_MS = '50';

  const tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), 'outpost-timeout-test-'));
  try {
    await assert.rejects(
      () => runProcess('node', ['-e', 'setInterval(Boolean,1000)'], tmpBase, 'test', () => {}),
      /timed out after 100ms/,
    );
  } finally {
    if (prevTimeout === undefined) delete process.env.BUILD_TIMEOUT_MS;
    else process.env.BUILD_TIMEOUT_MS = prevTimeout;
    if (prevGrace === undefined) delete process.env.BUILD_KILL_GRACE_MS;
    else process.env.BUILD_KILL_GRACE_MS = prevGrace;
    fs.rmSync(tmpBase, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  }
});

test('runProcess flushes partial stdout/stderr lines and processJob copies dist on build', async () => {
  const tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), 'outpost-worker-logs-'));
  const prevTemp = process.env.TEMP_WORK_DIR;
  process.env.TEMP_WORK_DIR = tmpBase;

  try {
    const streamedLogs = [];
    await runProcess(
      'node',
      [
        '-e',
        'process.stdout.write("part1-"); process.stdout.write("part2\\r\\n"); process.stderr.write("tail-err")',
      ],
      tmpBase,
      'step',
      (line) => {
        streamedLogs.push(line);
      },
    );
    assert.deepEqual(streamedLogs, ['[step] part1-part2', '[step] tail-err']);

    const mock = createMockPublisher();
    let distCopied = false;
    const deletedPrefixes = [];
    await processJob('abcd1234', {
      publisher: mock.publisher,
      downloadS3Folder: async (_prefix, workDir) => {
        const proj = path.join(workDir, 'output', 'abcd1234');
        fs.mkdirSync(proj, { recursive: true });
        fs.writeFileSync(path.join(proj, 'package.json'), JSON.stringify({ name: 'app' }));
      },
      buildProject: async () => ({ ranBuild: true }),
      copyFinalDist: async () => {
        distCopied = true;
      },
      deleteS3Prefix: async (prefix) => {
        deletedPrefixes.push(prefix);
      },
    });
    assert.equal(distCopied, true);
    assert.equal(mock.statuses.get('abcd1234'), 'deployed');
    assert.deepEqual(deletedPrefixes, ['output/abcd1234/']);
  } finally {
    if (prevTemp === undefined) delete process.env.TEMP_WORK_DIR;
    else process.env.TEMP_WORK_DIR = prevTemp;
    fs.rmSync(tmpBase, { recursive: true, force: true });
  }
});

test('buildProject runs npm run build when root build script exists and reapStaleJobs marks crashed jobs failed', async () => {
  const tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), 'outpost-npm-build-'));
  try {
    fs.writeFileSync(
      path.join(tmpBase, 'package.json'),
      JSON.stringify({ name: 'web', scripts: { build: 'vite build' } }),
    );
    const calls = [];
    const res = await buildProject(tmpBase, () => {}, {
      checkCommandExists: async () => true,
      runProcess: async (cmd, args) => {
        calls.push({ cmd, args });
      },
    });
    assert.equal(res.ranBuild, true);
    assert.equal(calls.length, 2);
    assert.equal(calls[0].cmd, 'npm');
    assert.deepEqual(calls[1].args, ['run', 'build']);
  } finally {
    fs.rmSync(tmpBase, { recursive: true, force: true });
  }

  const processing = new Map([
    ['stale123', '1000'],
    ['stuckUp1', '1000'],
    ['fresh456', '9900'],
    ['done7890', '1000'],
    ['corrupt1', 'not-a-number'],
  ]);
  const statuses = new Map([
    ['stale123', 'building'],
    ['stuckUp1', 'uploaded'],
    ['fresh456', 'building'],
    ['done7890', 'deployed'],
  ]);
  const logs = new Map();
  const mockClient = {
    async hGetAll() {
      return Object.fromEntries(processing);
    },
    async hGet(_k, field) {
      return statuses.get(field) ?? null;
    },
    async hSet(_k, field, value) {
      statuses.set(field, value);
      return 1;
    },
    async hDel(_k, field) {
      return processing.delete(field) ? 1 : 0;
    },
    async rPush(key, value) {
      const arr = logs.get(key) ?? [];
      arr.push(value);
      logs.set(key, arr);
      return arr.length;
    },
    async expire() {
      return true;
    },
  };

  const reapedDeletedPrefixes = [];
  const reaped = await reapStaleJobs(mockClient, 5000, 10000, async (prefix) => {
    reapedDeletedPrefixes.push(prefix);
  });
  assert.deepEqual(reaped, ['stale123', 'stuckUp1']);
  assert.deepEqual(reapedDeletedPrefixes, ['output/stale123/', 'output/stuckUp1/']);
  assert.equal(statuses.get('stale123'), 'failed');
  assert.equal(statuses.get('stuckUp1'), 'failed');
  assert.equal(statuses.get('fresh456'), 'building');
  assert.equal(statuses.get('done7890'), 'deployed');
  assert.equal(processing.has('stale123'), false);
  assert.equal(processing.has('stuckUp1'), false);
  assert.equal(processing.has('done7890'), false);
  assert.equal(processing.has('corrupt1'), false);
  assert.equal(processing.has('fresh456'), true);
});

test('runProcess rejects on spawn error and processJob does not overwrite externally failed status', async () => {
  const tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), 'outpost-worker-edge-'));
  const prevTemp = process.env.TEMP_WORK_DIR;
  process.env.TEMP_WORK_DIR = tmpBase;

  try {
    await assert.rejects(
      () => runProcess('nonexistent-binary-outpost-test', ['--version'], tmpBase, 'err', () => {}),
      /ENOENT|not found|failed/i,
    );

    const mock = createMockPublisher();
    mock.publisher.hGet = async () => 'failed';
    const deletedDistPrefixes = [];

    await processJob('abcd1234', {
      publisher: mock.publisher,
      downloadS3Folder: async (_prefix, workDir) => {
        const proj = path.join(workDir, 'output', 'abcd1234');
        fs.mkdirSync(proj, { recursive: true });
        fs.writeFileSync(path.join(proj, 'index.html'), '<h1>Static</h1>');
      },
      copyStaticFiles: async () => {},
      deleteS3Prefix: async (prefix) => {
        deletedDistPrefixes.push(prefix);
      },
    });

    assert.equal(mock.statuses.get('abcd1234'), 'building');
    assert.ok(deletedDistPrefixes.includes('dist/abcd1234/'));
    assert.ok(deletedDistPrefixes.includes('output/abcd1234/'));
  } finally {
    if (prevTemp === undefined) delete process.env.TEMP_WORK_DIR;
    else process.env.TEMP_WORK_DIR = prevTemp;
    fs.rmSync(tmpBase, { recursive: true, force: true });
  }
});

test('buildProject ignores whitespace-only build script and skips --ignore-scripts retry on network error', async () => {
  const tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), 'outpost-worker-neterr-'));
  try {
    fs.writeFileSync(
      path.join(tmpBase, 'package.json'),
      JSON.stringify({ name: 'ws-build', scripts: { build: '   ' } }),
    );
    const wsCalls = [];
    const wsRes = await buildProject(tmpBase, () => {}, {
      checkCommandExists: async () => true,
      runProcess: async (cmd, args) => {
        wsCalls.push({ cmd, args });
      },
    });
    assert.equal(wsRes.ranBuild, false);
    assert.equal(wsCalls.length, 1);

    let installAttempts = 0;
    await assert.rejects(
      () =>
        buildProject(tmpBase, () => {}, {
          checkCommandExists: async () => true,
          runProcess: async () => {
            installAttempts++;
            throw new Error('npm ERR! code ENOTFOUND');
          },
        }),
      /ENOTFOUND/,
    );
    assert.equal(installAttempts, 1);
  } finally {
    fs.rmSync(tmpBase, { recursive: true, force: true });
  }
});

test('processJob uses atomic Lua guard when eval is available and runWorkerTick manages processing hash', async () => {
  const tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), 'outpost-worker-tick-'));
  const prevTemp = process.env.TEMP_WORK_DIR;
  process.env.TEMP_WORK_DIR = tmpBase;

  try {
    const mock = createMockPublisher();
    mock.publisher.eval = async (_script, { arguments: [id] }) => {
      if (mock.statuses.get(id) === 'failed') return 0;
      mock.statuses.set(id, 'deployed');
      return 1;
    };

    await processJob('abcd1234', {
      publisher: mock.publisher,
      downloadS3Folder: async (_prefix, workDir) => {
        const proj = path.join(workDir, 'output', 'abcd1234');
        fs.mkdirSync(proj, { recursive: true });
        fs.writeFileSync(path.join(proj, 'index.html'), '<h1>Hi</h1>');
      },
      copyStaticFiles: async () => {},
      deleteS3Prefix: async () => {},
    });
    assert.equal(mock.statuses.get('abcd1234'), 'deployed');

    const processing = new Map([['stale123', '1000']]);
    const statuses = new Map([['stale123', 'building']]);
    const processed = [];
    const tickClient = {
      async hGetAll() {
        return Object.fromEntries(processing);
      },
      async hGet(_k, field) {
        return statuses.get(field) ?? null;
      },
      async hSet(key, field, value) {
        if (key === 'processing') processing.set(field, value);
        else statuses.set(field, value);
        return 1;
      },
      async hDel(_k, field) {
        return processing.delete(field) ? 1 : 0;
      },
      async rPush() {
        return 1;
      },
      async expire() {
        return true;
      },
    };

    const tickRes = await runWorkerTick(
      {
        subscriber: {
          async brPop() {
            return { element: 'tick1234' };
          },
        },
        publisher: tickClient,
        processJobFn: async (id) => {
          assert.equal(processing.has(id), true);
          processed.push(id);
        },
      },
      { pollTimeoutSeconds: 1, staleAfterMs: 5000, lastReapAt: 0, nowMs: 10000 },
    );

    assert.equal(tickRes.processedId, 'tick1234');
    assert.equal(tickRes.lastReapAt, 10000);
    assert.deepEqual(processed, ['tick1234']);
    assert.equal(statuses.get('stale123'), 'failed');
    assert.equal(processing.has('tick1234'), false);

    // Heartbeat refreshes processing timestamp for long-running jobs
    let heartbeatWrites = 0;
    const hbClient = {
      ...tickClient,
      async hSet(key, field, value) {
        if (key === 'processing') {
          heartbeatWrites++;
          processing.set(field, value);
        }
        return 1;
      },
    };
    await runWorkerTick(
      {
        subscriber: {
          async brPop() {
            return { element: 'hb123456' };
          },
        },
        publisher: hbClient,
        processJobFn: async () => {
          await new Promise((r) => setTimeout(r, 1150));
        },
      },
      { pollTimeoutSeconds: 1, staleAfterMs: 3000, lastReapAt: 10000, nowMs: 10000 },
    );
    assert.ok(heartbeatWrites >= 2);
    assert.equal(processing.has('hb123456'), false);

    const idleTick = await runWorkerTick(
      {
        subscriber: {
          async brPop() {
            return null;
          },
        },
        publisher: tickClient,
      },
      { pollTimeoutSeconds: 1, staleAfterMs: 3000, lastReapAt: 10000, nowMs: 10000 },
    );
    assert.equal(idleTick.processedId, null);
  } finally {
    if (prevTemp === undefined) delete process.env.TEMP_WORK_DIR;
    else process.env.TEMP_WORK_DIR = prevTemp;
    fs.rmSync(tmpBase, { recursive: true, force: true });
  }
});

test('buildProject detects packageManager field without lockfiles and runs yarn workspace build', async () => {
  const tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), 'outpost-pm-field-'));
  try {
    fs.writeFileSync(
      path.join(tmpBase, 'package.json'),
      JSON.stringify({
        name: 'yarn-mono',
        packageManager: 'yarn@4.1.0',
        workspaces: ['packages/*'],
      }),
    );

    const calls = [];
    const res = await buildProject(tmpBase, () => {}, {
      checkCommandExists: async () => true,
      runProcess: async (cmd, args) => {
        calls.push({ cmd, args });
      },
    });
    assert.equal(res.ranBuild, true);
    assert.equal(calls.length, 2);
    assert.equal(calls[0].cmd, 'yarn');
    assert.deepEqual(calls[1].args, ['workspaces', 'run', 'build']);
  } finally {
    fs.rmSync(tmpBase, { recursive: true, force: true });
  }
});

test('runProcess truncates excessive build log lines at MAX_BUILD_LOG_LINES', async () => {
  const prevMax = process.env.MAX_BUILD_LOG_LINES;
  process.env.MAX_BUILD_LOG_LINES = '3';
  const tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), 'outpost-log-cap-'));
  try {
    const logs = [];
    await runProcess(
      'node',
      ['-e', 'for (let i = 1; i <= 10; i++) console.log("line-" + i);'],
      tmpBase,
      'cap',
      (line) => {
        logs.push(line);
      },
    );
    assert.equal(logs.length, 4);
    assert.deepEqual(logs.slice(0, 3), ['[cap] line-1', '[cap] line-2', '[cap] line-3']);
    assert.match(logs[3], /truncated \(limit 3 lines\)/);
  } finally {
    if (prevMax === undefined) delete process.env.MAX_BUILD_LOG_LINES;
    else process.env.MAX_BUILD_LOG_LINES = prevMax;
    fs.rmSync(tmpBase, { recursive: true, force: true });
  }
});

test('redactSecrets masks secret values and processJob injects custom commands & env vars from store', async () => {
  assert.equal(
    redactSecrets('token=my-secret-value-123 and short=ab', ['my-secret-value-123', 'ab']),
    'token=[REDACTED] and short=ab',
  );

  const tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), 'outpost-worker-env-'));
  const prevTemp = process.env.TEMP_WORK_DIR;
  process.env.TEMP_WORK_DIR = tmpBase;

  const mock = createMockPublisher();
  const dbStatuses = [];
  let capturedBuildOptions = null;
  let capturedOutputDir = null;

  const mockStore = {
    async ensureSchema() {},
    async createDeployment() {
      throw new Error('not used');
    },
    async listDeployments() {
      return [];
    },
    async getDeploymentById() {
      return {
        id: 'env12345',
        repoUrl: 'https://github.com/user/app.git',
        deployedUrl: 'http://env12345.localhost:3001/',
        status: 'uploaded',
        installCommand: 'npm ci',
        buildCommand: 'npm run build:custom',
        outputDir: 'custom-dist',
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
        envVars: [{ key: 'API_SECRET', encryptedValue: 'enc:super-secret-xyz' }],
      };
    },
    async updateDeploymentStatus(_id, status) {
      dbStatuses.push(status);
    },
    async deleteDeployment() {
      return true;
    },
    async close() {},
  };

  try {
    await processJob('env12345', {
      publisher: mock.publisher,
      store: mockStore,
      decryptSecret: (v) => v.replace(/^enc:/, ''),
      downloadS3Folder: async (_prefix, workDir) => {
        const proj = path.join(workDir, 'output', 'env12345');
        fs.mkdirSync(proj, { recursive: true });
        fs.writeFileSync(path.join(proj, 'package.json'), JSON.stringify({ name: 'app' }));
      },
      buildProject: async (_dir, onLog, _deps, opts) => {
        capturedBuildOptions = opts;
        await onLog('[build] leaked super-secret-xyz here');
        return { ranBuild: true };
      },
      copyFinalDist: async (_id, _dir, _s3, outDir) => {
        capturedOutputDir = outDir;
      },
      deleteS3Prefix: async () => {},
    });

    assert.equal(capturedBuildOptions.installCommand, 'npm ci');
    assert.equal(capturedBuildOptions.buildCommand, 'npm run build:custom');
    assert.deepEqual(capturedBuildOptions.env, { API_SECRET: 'super-secret-xyz' });
    assert.equal(capturedOutputDir, 'custom-dist');
    assert.deepEqual(dbStatuses, ['building', 'deployed']);
    assert.ok(mock.logs.some((l) => l.includes('[REDACTED]')));
    assert.ok(!mock.logs.some((l) => l.includes('super-secret-xyz')));
  } finally {
    if (prevTemp === undefined) delete process.env.TEMP_WORK_DIR;
    else process.env.TEMP_WORK_DIR = prevTemp;
    fs.rmSync(tmpBase, { recursive: true, force: true });
  }
});

test('processJob cleans up dist prefix on upload failure and skips deployed if deleted mid-build', async () => {
  const tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), 'outpost-worker-del-'));
  const prevTemp = process.env.TEMP_WORK_DIR;
  process.env.TEMP_WORK_DIR = tmpBase;

  try {
    // 1. Partial dist cleanup on failure
    const mockFail = createMockPublisher();
    const deletedPrefixes = [];
    await processJob('fail9999', {
      publisher: mockFail.publisher,
      downloadS3Folder: async (_prefix, workDir) => {
        const proj = path.join(workDir, 'output', 'fail9999');
        fs.mkdirSync(proj, { recursive: true });
        fs.writeFileSync(path.join(proj, 'index.html'), '<h1>hi</h1>');
      },
      copyStaticFiles: async () => {
        throw new Error('S3 upload interrupted');
      },
      deleteS3Prefix: async (prefix) => {
        deletedPrefixes.push(prefix);
      },
    });
    assert.equal(mockFail.statuses.get('fail9999'), 'failed');
    assert.ok(deletedPrefixes.includes('dist/fail9999/'));
    assert.ok(deletedPrefixes.includes('output/fail9999/'));

    // 2. Deleted mid-build (status key removed before completion)
    const mockDeleted = createMockPublisher();
    const deletedOrphan = [];
    await processJob('del12345', {
      publisher: {
        ...mockDeleted.publisher,
        hGet: async () => null,
      },
      downloadS3Folder: async (_prefix, workDir) => {
        const proj = path.join(workDir, 'output', 'del12345');
        fs.mkdirSync(proj, { recursive: true });
        fs.writeFileSync(path.join(proj, 'index.html'), '<h1>hi</h1>');
      },
      copyStaticFiles: async () => {},
      deleteS3Prefix: async (prefix) => {
        deletedOrphan.push(prefix);
      },
    });
    assert.notEqual(mockDeleted.statuses.get('del12345'), 'deployed');
    assert.ok(deletedOrphan.includes('dist/del12345/'));

    // 3. runWorkerTick reaps stale jobs using injected deleteS3Prefix
    const now = Date.now();
    const hashes = new Map([
      ['status', new Map([['stle1234', 'building']])],
      ['processing', new Map([['stle1234', String(now - 20000)]])],
    ]);
    const getHash = (key) => {
      let map = hashes.get(key);
      if (!map) {
        map = new Map();
        hashes.set(key, map);
      }
      return map;
    };
    const reaperPublisher = {
      async hGetAll(key) {
        return Object.fromEntries(getHash(key).entries());
      },
      async hGet(key, field) {
        return getHash(key).get(field) ?? null;
      },
      async hSet(key, field, value) {
        getHash(key).set(field, value);
        return 1;
      },
      async hDel(key, field) {
        return getHash(key).delete(field) ? 1 : 0;
      },
      async rPush() {
        return 1;
      },
      async expire() {
        return true;
      },
    };
    const reapedS3 = [];
    const tickRes = await runWorkerTick(
      {
        subscriber: {
          async brPop() {
            return null;
          },
        },
        publisher: reaperPublisher,
        deleteS3Prefix: async (prefix) => {
          reapedS3.push(prefix);
        },
      },
      {
        pollTimeoutSeconds: 1,
        staleAfterMs: 10000,
        lastReapAt: 0,
        nowMs: now,
      },
    );
    assert.equal(tickRes.processedId, null);
    assert.equal(getHash('status').get('stle1234'), 'failed');
    assert.equal(getHash('processing').has('stle1234'), false);
    assert.deepEqual(reapedS3, ['output/stle1234/']);

    // 4. Deleted mid-build AND subsequently fails: must not resurrect Redis status or logs
    const mockGhost = createMockPublisher();
    let expiredLogs = false;
    await processJob('ghst1234', {
      publisher: {
        ...mockGhost.publisher,
        hGet: async (_key, field) => mockGhost.statuses.get(field) ?? null,
        expire: async () => {
          expiredLogs = true;
          return true;
        },
      },
      downloadS3Folder: async () => {
        mockGhost.statuses.delete('ghst1234');
        throw new Error('NoSuchKey');
      },
      deleteS3Prefix: async () => {},
    });
    assert.equal(mockGhost.statuses.has('ghst1234'), false);
    assert.equal(mockGhost.logs.length, 1); // only initial download log before failure
    assert.equal(expiredLogs, false);
  } finally {
    if (prevTemp === undefined) delete process.env.TEMP_WORK_DIR;
    else process.env.TEMP_WORK_DIR = prevTemp;
    fs.rmSync(tmpBase, { recursive: true, force: true });
  }
});
