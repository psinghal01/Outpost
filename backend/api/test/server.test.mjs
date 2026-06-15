import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { buildGitCloneConfig, createApiApp } from '../dist/index.js';

async function withServer(customDeps, fn) {
  const app = createApiApp(customDeps);
  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const addr = server.address();
  const baseUrl = `http://127.0.0.1:${addr.port}`;
  try {
    await fn(baseUrl);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

function createMockRedis(initialStatuses = {}, initialLogs = {}) {
  const statuses = new Map(Object.entries(initialStatuses));
  const logs = new Map(Object.entries(initialLogs));
  const queue = [];
  return {
    statuses,
    logs,
    queue,
    publisher: {
      async hSetNX(_key, field, value) {
        if (statuses.has(field)) return false;
        statuses.set(field, value);
        return true;
      },
      async hSet(_key, field, value) {
        statuses.set(field, value);
        return 1;
      },
      async hDel(_key, field) {
        return statuses.delete(field) ? 1 : 0;
      },
      async lPush(_key, value) {
        queue.unshift(value);
        return queue.length;
      },
    },
    subscriber: {
      async hGet(_key, field) {
        return statuses.get(field) ?? null;
      },
      async lRange(key, start, _stop) {
        const id = key.replace(/^logs:/, '');
        return (logs.get(id) ?? []).slice(start);
      },
    },
  };
}

test('GET /health returns ok', async () => {
  const redis = createMockRedis();
  await withServer(redis, async (baseUrl) => {
    const res = await fetch(`${baseUrl}/health`);
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.status, 'ok');
  });
});

test('POST /deploy validates URL, reserves ID, clones, uploads, and queues job', async () => {
  const redis = createMockRedis();
  let uploadedCount = 0;
  let cleanedDir = false;

  await withServer(
    {
      ...redis,
      assertSafeGitTarget: async (url) => url.trim(),
      cloneRepo: async () => {},
      getAllFiles: () => ['/tmp/repo/index.html'],
      uploadDirectory: async () => {
        uploadedCount++;
        return 1;
      },
      deleteS3Prefix: async () => {},
      removeDirSafe: () => {
        cleanedDir = true;
      },
      generateId: () => 'abcd1234',
    },
    async (baseUrl) => {
      const bad = await fetch(`${baseUrl}/deploy`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({}),
      });
      assert.equal(bad.status, 400);

      const ok = await fetch(`${baseUrl}/deploy`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ repoURL: 'https://github.com/user/repo.git' }),
      });
      assert.equal(ok.status, 200);
      const body = await ok.json();
      assert.equal(body.id, 'abcd1234');
      assert.equal(uploadedCount, 1);
      assert.equal(cleanedDir, true);
      assert.equal(redis.statuses.get('abcd1234'), 'uploaded');
      assert.deepEqual(redis.queue, ['abcd1234']);
    },
  );
});

test('POST /deploy cleans up S3 and Redis status on clone timeout or empty repo', async () => {
  const redis = createMockRedis();
  const deletedPrefixes = [];

  await withServer(
    {
      ...redis,
      assertSafeGitTarget: async (url) => url.trim(),
      cloneRepo: async () => {
        throw new Error('block timeout exceeded');
      },
      getAllFiles: () => [],
      uploadDirectory: async () => 0,
      deleteS3Prefix: async (prefix) => {
        deletedPrefixes.push(prefix);
      },
      removeDirSafe: () => {},
      generateId: () => 'abcd1234',
    },
    async (baseUrl) => {
      const res = await fetch(`${baseUrl}/deploy`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ repoURL: 'https://github.com/user/slow.git' }),
      });
      assert.equal(res.status, 504);
      assert.equal(redis.statuses.has('abcd1234'), false);
      assert.deepEqual(deletedPrefixes, []);
    },
  );
});

test('GET /status and GET /logs validate ID and support fromIndex pagination', async () => {
  const redis = createMockRedis(
    { abcd1234: 'building' },
    { abcd1234: ['line1', 'line2', 'line3'] },
  );

  await withServer(redis, async (baseUrl) => {
    const invalidStatus = await fetch(`${baseUrl}/status?id=bad`);
    assert.equal(invalidStatus.status, 400);

    const statusRes = await fetch(`${baseUrl}/status?id=abcd1234`);
    assert.equal(statusRes.status, 200);
    assert.deepEqual(await statusRes.json(), { status: 'building' });

    const logsRes = await fetch(`${baseUrl}/logs?id=abcd1234&fromIndex=1`);
    assert.equal(logsRes.status, 200);
    assert.deepEqual(await logsRes.json(), {
      logs: ['line2', 'line3'],
      nextIndex: 3,
    });
  });
});

test('Malformed JSON returns 400 JSON error and oversized payload returns 413', async () => {
  const redis = createMockRedis();
  await withServer(redis, async (baseUrl) => {
    const res = await fetch(`${baseUrl}/deploy`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{invalid',
    });
    assert.equal(res.status, 400);
    const body = await res.json();
    assert.ok(body.error);

    const bigRes = await fetch(`${baseUrl}/deploy`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        repoURL: 'https://github.com/user/repo.git',
        pad: 'x'.repeat(140000),
      }),
    });
    assert.equal(bigRes.status, 413);
  });
});

test('POST /deploy returns 503 when ID allocation fails, 400 on empty repo, and 404 on missing repo', async () => {
  const exhaustedRedis = createMockRedis({ taken123: 'uploaded' });
  await withServer(
    {
      ...exhaustedRedis,
      assertSafeGitTarget: async (url) => url.trim(),
      generateId: () => 'taken123',
    },
    async (baseUrl) => {
      const res = await fetch(`${baseUrl}/deploy`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ repoURL: 'https://github.com/user/repo.git' }),
      });
      assert.equal(res.status, 503);
    },
  );

  const redis = createMockRedis();
  await withServer(
    {
      ...redis,
      assertSafeGitTarget: async (url) => url.trim(),
      cloneRepo: async () => {},
      getAllFiles: () => [],
      deleteS3Prefix: async () => {},
      removeDirSafe: () => {},
      generateId: () => 'abcd1234',
    },
    async (baseUrl) => {
      const emptyRes = await fetch(`${baseUrl}/deploy`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ repoURL: 'https://github.com/user/empty.git' }),
      });
      assert.equal(emptyRes.status, 400);
      assert.equal(redis.statuses.has('abcd1234'), false);
    },
  );

  await withServer(
    {
      ...redis,
      assertSafeGitTarget: async (url) => url.trim(),
      cloneRepo: async () => {
        throw new Error('remote: Repository not found.');
      },
      deleteS3Prefix: async () => {},
      removeDirSafe: () => {},
      generateId: () => 'abcd1234',
    },
    async (baseUrl) => {
      const notFoundRes = await fetch(`${baseUrl}/deploy`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ repoURL: 'https://github.com/user/missing.git' }),
      });
      assert.equal(notFoundRes.status, 404);
    },
  );
});

test('POST /deploy cleans up on upload failure, and GET /status & /logs handle invalid params and Redis errors', async () => {
  const redis = createMockRedis();
  const deletedPrefixes = [];
  await withServer(
    {
      ...redis,
      assertSafeGitTarget: async (url) => url.trim(),
      cloneRepo: async () => {},
      getAllFiles: () => ['/tmp/repo/index.html'],
      uploadDirectory: async () => {
        throw new Error('S3 upload failed');
      },
      deleteS3Prefix: async (prefix) => {
        deletedPrefixes.push(prefix);
      },
      removeDirSafe: () => {},
      generateId: () => 'abcd1234',
    },
    async (baseUrl) => {
      const res = await fetch(`${baseUrl}/deploy`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ repoURL: 'https://github.com/user/repo.git' }),
      });
      assert.equal(res.status, 500);
      assert.equal(redis.statuses.has('abcd1234'), false);
      assert.deepEqual(deletedPrefixes, ['output/abcd1234/']);
    },
  );

  // Storage upload timeout should return 500, not 504 Git clone timed out
  await withServer(
    {
      ...createMockRedis(),
      assertSafeGitTarget: async (url) => url.trim(),
      cloneRepo: async () => {},
      getAllFiles: () => ['/tmp/repo/index.html'],
      uploadDirectory: async () => {
        throw new Error('S3 upload timed out');
      },
      deleteS3Prefix: async () => {},
      removeDirSafe: () => {},
      generateId: () => 's3to1234',
    },
    async (baseUrl) => {
      const res = await fetch(`${baseUrl}/deploy`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ repoURL: 'https://github.com/user/repo.git' }),
      });
      assert.equal(res.status, 500);
      const body = await res.json();
      assert.equal(body.error, 'Cloning or uploading failed');
    },
  );

  await withServer(
    {
      subscriber: {
        async hGet() {
          throw new Error('Redis down');
        },
        async lRange() {
          throw new Error('Redis down');
        },
      },
    },
    async (baseUrl) => {
      const badFromIndex = await fetch(`${baseUrl}/logs?id=abcd1234&fromIndex=abc`);
      assert.equal(badFromIndex.status, 400);

      const statusErr = await fetch(`${baseUrl}/status?id=abcd1234`);
      assert.equal(statusErr.status, 500);

      const logsErr = await fetch(`${baseUrl}/logs?id=abcd1234`);
      assert.equal(logsErr.status, 500);
    },
  );
});

test('POST /deploy accepts camelCase repoUrl and GET /status returns unknown for missing ID', async () => {
  const redis = createMockRedis();
  await withServer(
    {
      ...redis,
      assertSafeGitTarget: async (url) => url.trim(),
      cloneRepo: async () => {},
      getAllFiles: () => ['/tmp/repo/index.html'],
      uploadDirectory: async () => 1,
      removeDirSafe: () => {},
      generateId: () => 'efgh5678',
    },
    async (baseUrl) => {
      const unknownRes = await fetch(`${baseUrl}/status?id=zzzz9999`);
      assert.equal(unknownRes.status, 200);
      assert.deepEqual(await unknownRes.json(), { status: 'unknown' });

      const camelRes = await fetch(`${baseUrl}/deploy`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ repoUrl: 'https://github.com/user/camel.git' }),
      });
      assert.equal(camelRes.status, 200);
      const body = await camelRes.json();
      assert.equal(body.id, 'efgh5678');
    },
  );
});

test('POST /deploy returns 413 and cleans up when repo exceeds MAX_REPO_SIZE_BYTES', async () => {
  const redis = createMockRedis();
  const prevLimit = process.env.MAX_REPO_SIZE_BYTES;
  process.env.MAX_REPO_SIZE_BYTES = '1024';

  try {
    await withServer(
      {
        ...redis,
        assertSafeGitTarget: async (url) => url.trim(),
        cloneRepo: async () => {},
        getAllFiles: () => ['/tmp/repo/bundle.bin'],
        getTotalFilesSize: () => 2048,
        removeDirSafe: () => {},
        generateId: () => 'size1234',
      },
      async (baseUrl) => {
        const res = await fetch(`${baseUrl}/deploy`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ repoURL: 'https://github.com/user/huge.git' }),
        });
        assert.equal(res.status, 413);
        assert.equal(redis.statuses.has('size1234'), false);
      },
    );
  } finally {
    if (prevLimit === undefined) delete process.env.MAX_REPO_SIZE_BYTES;
    else process.env.MAX_REPO_SIZE_BYTES = prevLimit;
  }
});

test('POST /deploy cleans up on lPush failure, does not leak details, and enforces rate limit', async () => {
  const redis = createMockRedis();
  const deletedPrefixes = [];
  await withServer(
    {
      ...redis,
      publisher: {
        ...redis.publisher,
        async lPush() {
          throw new Error('Redis queue write failed at /internal/path');
        },
      },
      assertSafeGitTarget: async (url) => url.trim(),
      cloneRepo: async () => {},
      getAllFiles: () => ['/tmp/repo/index.html'],
      uploadDirectory: async () => 1,
      deleteS3Prefix: async (prefix) => {
        deletedPrefixes.push(prefix);
      },
      removeDirSafe: () => {},
      generateId: () => 'lpus1234',
    },
    async (baseUrl) => {
      const res = await fetch(`${baseUrl}/deploy`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ repoURL: 'https://github.com/user/repo.git' }),
      });
      assert.equal(res.status, 500);
      const body = await res.json();
      assert.equal(body.details, undefined);
      assert.equal(redis.statuses.has('lpus1234'), false);
      assert.deepEqual(deletedPrefixes, ['output/lpus1234/']);

      const badFrom = await fetch(`${baseUrl}/logs?id=lpus1234&fromIndex=99999999999999999999`);
      assert.equal(badFrom.status, 400);

      const negFrom = await fetch(`${baseUrl}/logs?id=lpus1234&fromIndex=-1`);
      assert.equal(negFrom.status, 400);
    },
  );

  // Default assertSafeGitTarget rejects internal URLs at /deploy
  await withServer(createMockRedis(), async (baseUrl) => {
    const ssrfRes = await fetch(`${baseUrl}/deploy`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ repoURL: 'http://127.0.0.1/repo.git' }),
    });
    assert.equal(ssrfRes.status, 400);
  });

  const prevMax = process.env.DEPLOY_RATE_LIMIT_MAX;
  process.env.DEPLOY_RATE_LIMIT_MAX = '1';
  try {
    const rateRedis = createMockRedis();
    await withServer(
      {
        ...rateRedis,
        assertSafeGitTarget: async (url) => url.trim(),
        cloneRepo: async () => {},
        getAllFiles: () => ['/tmp/repo/index.html'],
        uploadDirectory: async () => 1,
        removeDirSafe: () => {},
        generateId: () => `rl${Math.random().toString(36).slice(2, 8).padEnd(6, '0')}`,
      },
      async (baseUrl) => {
        const first = await fetch(`${baseUrl}/deploy`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ repoURL: 'https://github.com/user/repo.git' }),
        });
        assert.equal(first.status, 200);

        const second = await fetch(`${baseUrl}/deploy`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ repoURL: 'https://github.com/user/repo.git' }),
        });
        assert.equal(second.status, 429);
        assert.ok(second.headers.get('retry-after'));
      },
    );
  } finally {
    if (prevMax === undefined) delete process.env.DEPLOY_RATE_LIMIT_MAX;
    else process.env.DEPLOY_RATE_LIMIT_MAX = prevMax;
  }
});

test('POST /deploy maps SSH publickey errors to 404 and respects CORS_ORIGIN', async () => {
  const prevCors = process.env.CORS_ORIGIN;
  process.env.CORS_ORIGIN = 'https://ui.outpost.dev';
  try {
    const redis = createMockRedis();
    await withServer(
      {
        ...redis,
        assertSafeGitTarget: async (url) => url.trim(),
        cloneRepo: async () => {
          throw new Error('Permission denied (publickey).');
        },
        deleteS3Prefix: async () => {},
        removeDirSafe: () => {},
        generateId: () => 'ssh40412',
      },
      async (baseUrl) => {
        const res = await fetch(`${baseUrl}/deploy`, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            origin: 'https://ui.outpost.dev',
          },
          body: JSON.stringify({ repoURL: 'git@github.com:user/private.git' }),
        });
        assert.equal(res.status, 404);
        assert.equal(res.headers.get('access-control-allow-origin'), 'https://ui.outpost.dev');
      },
    );
  } finally {
    if (prevCors === undefined) delete process.env.CORS_ORIGIN;
    else process.env.CORS_ORIGIN = prevCors;
  }
});

test('buildGitCloneConfig pins HTTP proxy and SSH target IP while restricting protocols and redirects', () => {
  const httpCfg = buildGitCloneConfig({ proxyUrl: 'http://127.0.0.1:4321' });
  assert.ok(httpCfg.cloneOptions.includes('http.followRedirects=false'));
  assert.equal(httpCfg.cloneOptions.includes('protocol.file.allow=never'), false);
  assert.equal(httpCfg.allowProtocol, 'http:https:ssh');
  assert.ok(httpCfg.cloneOptions.includes('http.proxy=http://127.0.0.1:4321'));

  const sshCfg = buildGitCloneConfig({
    safeSshIp: '140.82.121.4',
    sshHostname: 'github.com',
  });
  assert.match(sshCfg.sshCommand, /-o Hostname=140\.82\.121\.4 -o HostKeyAlias=github\.com/);
  assert.match(sshCfg.sshCommand, /StrictHostKeyChecking=accept-new/);
  assert.match(sshCfg.sshCommand, /BatchMode=yes/);
});

test('POST /deploy returns 503 when Redis hSetNX throws and rate limiter caps map size', async () => {
  const redis = createMockRedis();
  await withServer(
    {
      ...redis,
      publisher: {
        ...redis.publisher,
        async hSetNX() {
          throw new Error('Redis connection lost');
        },
      },
      assertSafeGitTarget: async (url) => url.trim(),
    },
    async (baseUrl) => {
      const res = await fetch(`${baseUrl}/deploy`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ repoURL: 'https://github.com/user/repo.git' }),
      });
      assert.equal(res.status, 503);
    },
  );

  const prevPrune = process.env.RATE_LIMIT_PRUNE_THRESHOLD;
  const prevMax = process.env.DEPLOY_RATE_LIMIT_MAX;
  process.env.RATE_LIMIT_PRUNE_THRESHOLD = '2';
  process.env.DEPLOY_RATE_LIMIT_MAX = '1';
  try {
    const app = createApiApp({
      ...createMockRedis(),
      assertSafeGitTarget: async () => {
        throw new Error('bad url');
      },
    });
    app.set('trust proxy', true);
    const server = http.createServer(app);
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const baseUrl = `http://127.0.0.1:${server.address().port}`;
    try {
      for (const ip of ['1.1.1.1', '2.2.2.2', '3.3.3.3']) {
        const res = await fetch(`${baseUrl}/deploy`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', 'x-forwarded-for': ip },
          body: JSON.stringify({ repoURL: 'https://github.com/user/repo.git' }),
        });
        assert.equal(res.status, 400);
      }
      // 1.1.1.1 was evicted when cap (2) was reached, so it is allowed again instead of 429
      const evictedIpRes = await fetch(`${baseUrl}/deploy`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-forwarded-for': '1.1.1.1' },
        body: JSON.stringify({ repoURL: 'https://github.com/user/repo.git' }),
      });
      assert.equal(evictedIpRes.status, 400);
    } finally {
      await new Promise((resolve) => server.close(resolve));
    }
  } finally {
    if (prevPrune === undefined) delete process.env.RATE_LIMIT_PRUNE_THRESHOLD;
    else process.env.RATE_LIMIT_PRUNE_THRESHOLD = prevPrune;
    if (prevMax === undefined) delete process.env.DEPLOY_RATE_LIMIT_MAX;
    else process.env.DEPLOY_RATE_LIMIT_MAX = prevMax;
  }
});

test('Dashboard endpoints list deployments, mask env values, redeploy, and delete cleanly', async () => {
  const dbRows = new Map();
  const mockStore = {
    async ensureSchema() {},
    async createDeployment(input) {
      const now = new Date().toISOString();
      const record = {
        id: input.id,
        repoUrl: input.repoUrl,
        deployedUrl: input.deployedUrl,
        status: input.status,
        installCommand: input.installCommand ?? null,
        buildCommand: input.buildCommand ?? null,
        outputDir: input.outputDir ?? null,
        envVars: input.envVars ?? [],
        createdAt: now,
        updatedAt: now,
      };
      dbRows.set(input.id, record);
      return { ...record, envKeys: record.envVars.map((e) => e.key) };
    },
    async listDeployments() {
      return Array.from(dbRows.values()).map(({ envVars, ...rest }) => ({
        ...rest,
        envKeys: envVars.map((e) => e.key),
      }));
    },
    async getDeploymentById(id) {
      return dbRows.get(id) ?? null;
    },
    async updateDeploymentStatus(id, status) {
      const row = dbRows.get(id);
      if (row) row.status = status;
    },
    async deleteDeployment(id) {
      return dbRows.delete(id);
    },
    async close() {},
  };

  const redis = createMockRedis();
  const deletedS3 = [];
  let seq = 0;
  const ids = ['dash1111', 'dash2222'];

  await withServer(
    {
      ...redis,
      store: mockStore,
      encryptSecret: (val) => `enc:${val}`,
      assertSafeGitTarget: async (url) => url.trim(),
      cloneRepo: async () => {},
      getAllFiles: () => ['/tmp/repo/index.html'],
      uploadDirectory: async () => 1,
      deleteS3Prefix: async (prefix) => {
        deletedS3.push(prefix);
      },
      removeDirSafe: () => {},
      generateId: () => ids[seq++] ?? 'dash9999',
    },
    async (baseUrl) => {
      const createRes = await fetch(`${baseUrl}/deploy`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          repoURL: 'https://github.com/user/dash-app.git',
          installCommand: 'npm ci',
          buildCommand: 'npm run build',
          outputDir: 'dist',
          envVars: [{ key: 'API_TOKEN', value: 'secret-123' }],
        }),
      });
      assert.equal(createRes.status, 200);
      assert.equal(dbRows.get('dash1111').envVars[0].encryptedValue, 'enc:secret-123');

      const listRes = await fetch(`${baseUrl}/deployments`);
      assert.equal(listRes.status, 200);
      const listBody = await listRes.json();
      assert.equal(listBody.deployments.length, 1);
      assert.deepEqual(listBody.deployments[0].envKeys, ['API_TOKEN']);
      assert.equal(listBody.deployments[0].envVars, undefined);

      const envRes = await fetch(`${baseUrl}/deployments/dash1111/env`);
      assert.equal(envRes.status, 200);
      assert.deepEqual(await envRes.json(), { keys: ['API_TOKEN'] });

      const redeployRes = await fetch(`${baseUrl}/deployments/dash1111/redeploy`, {
        method: 'POST',
      });
      assert.equal(redeployRes.status, 200);
      const redeployBody = await redeployRes.json();
      assert.equal(redeployBody.id, 'dash2222');
      assert.equal(dbRows.get('dash2222').buildCommand, 'npm run build');

      const delRes = await fetch(`${baseUrl}/deployments/dash1111`, { method: 'DELETE' });
      assert.equal(delRes.status, 200);
      assert.equal(dbRows.has('dash1111'), false);
      assert.deepEqual(deletedS3.sort(), ['dist/dash1111/', 'output/dash1111/']);
    },
  );
});

test('GET /status falls back to store when Redis misses and redeploy returns 400 on invalid URL', async () => {
  const redis = createMockRedis();
  const mockStore = {
    async ensureSchema() {},
    async createDeployment() {
      throw new Error('not used');
    },
    async listDeployments() {
      return [];
    },
    async getDeploymentById(id) {
      if (id === 'abcd1234') {
        return {
          id: 'abcd1234',
          repoUrl: 'http://127.0.0.1/internal.git',
          deployedUrl: 'http://abcd1234.localhost:3001/',
          status: 'deployed',
          installCommand: null,
          buildCommand: null,
          outputDir: null,
          createdAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
          envVars: [],
        };
      }
      return null;
    },
    async updateDeploymentStatus() {},
    async deleteDeployment() {
      return false;
    },
    async close() {},
  };

  await withServer(
    {
      ...redis,
      store: mockStore,
      assertSafeGitTarget: async () => {
        throw new Error('Repository host resolves to a disallowed IP address');
      },
    },
    async (baseUrl) => {
      const statusRes = await fetch(`${baseUrl}/status?id=abcd1234`);
      assert.equal(statusRes.status, 200);
      assert.deepEqual(await statusRes.json(), { status: 'deployed' });

      const redeployRes = await fetch(`${baseUrl}/deployments/abcd1234/redeploy`, {
        method: 'POST',
      });
      assert.equal(redeployRes.status, 400);
      const body = await redeployRes.json();
      assert.match(body.error, /disallowed IP/i);
    },
  );
});

test('POST /deploy returns 503 when encryptSecret fails and store routes handle 503/400/404/500', async () => {
  const redis = createMockRedis();
  await withServer(
    {
      ...redis,
      store: null,
      encryptSecret: () => {
        throw new Error('Missing ENCRYPTION_KEY');
      },
      assertSafeGitTarget: async (url) => url.trim(),
    },
    async (baseUrl) => {
      const deployRes = await fetch(`${baseUrl}/deploy`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          repoURL: 'https://github.com/user/app.git',
          envVars: [{ key: 'API_KEY', value: 'secret' }],
        }),
      });
      assert.equal(deployRes.status, 503);

      const envNoStore = await fetch(`${baseUrl}/deployments/abcd1234/env`);
      assert.equal(envNoStore.status, 503);
    },
  );

  const failingStore = {
    async ensureSchema() {},
    async createDeployment() {
      throw new Error('DB write error');
    },
    async listDeployments() {
      throw new Error('DB read error');
    },
    async getDeploymentById() {
      return null;
    },
    async updateDeploymentStatus() {},
    async deleteDeployment() {
      throw new Error('DB delete error');
    },
    async close() {},
  };

  await withServer(
    {
      ...redis,
      store: failingStore,
    },
    async (baseUrl) => {
      assert.equal((await fetch(`${baseUrl}/deployments`)).status, 500);
      assert.equal((await fetch(`${baseUrl}/deployments/bad/env`)).status, 400);
      assert.equal((await fetch(`${baseUrl}/deployments/abcd1234/env`)).status, 404);
      assert.equal(
        (await fetch(`${baseUrl}/deployments/abcd1234/redeploy`, { method: 'POST' })).status,
        404,
      );
      assert.equal(
        (await fetch(`${baseUrl}/deployments/abcd1234`, { method: 'DELETE' })).status,
        500,
      );
    },
  );
});
