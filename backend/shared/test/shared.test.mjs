import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { S3Client } from '@aws-sdk/client-s3';
import {
  buildSandboxedEnv,
  closeRedisClients,
  decryptSecret,
  deleteS3Prefix,
  downloadS3Folder,
  encryptSecret,
  ensureBucket,
  ensureRedisConnected,
  generateId,
  getAllFiles,
  getCorsOrigin,
  getDatabaseUrl,
  getDeployBaseDomain,
  getDeployProtocol,
  getDistKey,
  getDistPrefix,
  getEncryptionKey,
  getEnvNumber,
  getRedisUrl,
  getSourceKey,
  getSourcePrefix,
  getStorageConfig,
  getTempWorkDir,
  getTotalFilesSize,
  getTrustProxySetting,
  headObject,
  getObjectStream,
  isRunningInDocker,
  isS3NotFoundError,
  isValidDeploymentId,
  listAllObjects,
  registerGracefulShutdown,
  removeDirSafe,
  resolveDockerHostUrl,
  runInBatches,
  uploadDirectory,
} from '../dist/index.js';

test('generateId produces valid 8-char lowercase alphanumeric IDs', () => {
  for (let i = 0; i < 50; i++) {
    const id = generateId();
    assert.equal(id.length, 8);
    assert.equal(isValidDeploymentId(id), true);
  }
  assert.equal(isValidDeploymentId('ABC12345'), false);
  assert.equal(isValidDeploymentId('short'), false);
  assert.equal(isValidDeploymentId('../etc/p'), false);
});

test('S3 key helpers normalize slashes and prefixes', () => {
  assert.equal(getSourcePrefix('abcd1234'), 'output/abcd1234');
  assert.equal(getDistPrefix('abcd1234'), 'dist/abcd1234');
  assert.equal(getSourceKey('abcd1234', 'src\\app.tsx'), 'output/abcd1234/src/app.tsx');
  assert.equal(getDistKey('abcd1234', '/assets/index.js'), 'dist/abcd1234/assets/index.js');
});

test('isS3NotFoundError detects 404 and S3 not-found codes', () => {
  assert.equal(isS3NotFoundError({ name: 'NoSuchKey' }), true);
  assert.equal(isS3NotFoundError({ code: 'NoSuchKey' }), true);
  assert.equal(isS3NotFoundError({ code: 'NoSuchBucket' }), true);
  assert.equal(isS3NotFoundError({ code: 'NotFound' }), true);
  assert.equal(isS3NotFoundError({ $metadata: { httpStatusCode: 404 } }), true);
  assert.equal(isS3NotFoundError({ statusCode: 404 }), true);
  assert.equal(isS3NotFoundError({ statusCode: 500, code: 'InternalError' }), false);
  assert.equal(isS3NotFoundError(null), false);
});

test('runInBatches processes all items in order with bounded concurrency', async () => {
  let active = 0;
  let maxActive = 0;
  const items = [1, 2, 3, 4, 5, 6, 7];

  const results = await runInBatches(items, 3, async (item) => {
    active++;
    maxActive = Math.max(maxActive, active);
    await new Promise((r) => setTimeout(r, 10));
    active--;
    return item * 2;
  });

  assert.deepEqual(results, [2, 4, 6, 8, 10, 12, 14]);
  assert.ok(maxActive <= 3);
});

test('getAllFiles skips node_modules, .git, and symlinks, and removeDirSafe cleans up', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'outpost-shared-test-'));
  try {
    fs.mkdirSync(path.join(tmpDir, 'src'), { recursive: true });
    fs.mkdirSync(path.join(tmpDir, 'node_modules', 'pkg'), { recursive: true });
    fs.mkdirSync(path.join(tmpDir, '.git', 'objects'), { recursive: true });

    fs.writeFileSync(path.join(tmpDir, 'index.html'), '<html></html>');
    fs.writeFileSync(path.join(tmpDir, 'src', 'main.ts'), 'console.log(1);');
    fs.writeFileSync(path.join(tmpDir, 'node_modules', 'pkg', 'index.js'), '');
    fs.writeFileSync(path.join(tmpDir, '.git', 'objects', 'abc'), '');

    const files = getAllFiles(tmpDir)
      .map((f) => path.relative(tmpDir, f).replace(/\\/g, '/'))
      .sort();
    assert.deepEqual(files, ['index.html', 'src/main.ts']);
    assert.equal(
      getTotalFilesSize(getAllFiles(tmpDir)),
      '<html></html>'.length + 'console.log(1);'.length,
    );
  } finally {
    removeDirSafe(tmpDir);
    assert.equal(fs.existsSync(tmpDir), false);
  }
});

test('getEnvNumber and getTempWorkDir respect env overrides, min bounds, and fallbacks', () => {
  process.env.TEST_NUM_VALID = '42';
  process.env.TEST_NUM_ZERO = '0';
  process.env.TEST_NUM_INVALID = '-5';
  assert.equal(getEnvNumber('TEST_NUM_VALID', 10), 42);
  assert.equal(getEnvNumber('TEST_NUM_ZERO', 10), 10);
  assert.equal(getEnvNumber('TEST_NUM_ZERO', 10, 0), 0);
  assert.equal(getEnvNumber('TEST_NUM_INVALID', 10), 10);
  assert.equal(getEnvNumber('TEST_NUM_MISSING', 10), 10);

  delete process.env.TEST_NUM_VALID;
  delete process.env.TEST_NUM_ZERO;
  delete process.env.TEST_NUM_INVALID;

  assert.ok(getTempWorkDir('api').endsWith(path.join('outpost', 'api')));
});

test('buildSandboxedEnv strips secrets while preserving OS paths and extra vars', () => {
  const prevSecret = process.env.SECRET;
  process.env.SECRET = 'super-secret-value';
  try {
    const env = buildSandboxedEnv({ CI: 'true' });
    assert.equal(env.CI, 'true');
    assert.equal(env.SECRET, undefined);
  } finally {
    if (prevSecret === undefined) delete process.env.SECRET;
    else process.env.SECRET = prevSecret;
  }
});

test('config helpers read env defaults and Docker host resolution', () => {
  const prevAccess = process.env.ACCESS;
  const prevSecret = process.env.SECRET;
  const prevEndpoint = process.env.ENDPOINT;
  const prevDocker = process.env.IS_DOCKER;
  const prevBase = process.env.DEPLOY_BASE_DOMAIN;
  const prevProto = process.env.DEPLOY_PROTOCOL;
  const prevRedis = process.env.REDIS_URL;

  try {
    delete process.env.ACCESS;
    delete process.env.SECRET;
    delete process.env.ENDPOINT;
    assert.throws(() => getStorageConfig(), /Missing required storage environment variables/);

    process.env.ACCESS = 'key';
    process.env.SECRET = 'sec';
    process.env.ENDPOINT = 'http://localhost:9000';
    process.env.IS_DOCKER = 'true';
    assert.equal(isRunningInDocker(), true);
    assert.equal(resolveDockerHostUrl('http://127.0.0.1:9000'), 'http://host.docker.internal:9000');
    assert.equal(
      resolveDockerHostUrl('http://localhost.localdomain:9000'),
      'http://localhost.localdomain:9000',
    );
    assert.equal(resolveDockerHostUrl('not-a-url'), 'not-a-url');
    assert.equal(getStorageConfig().endpoint, 'http://host.docker.internal:9000');

    process.env.DEPLOY_BASE_DOMAIN = 'outpost.dev';
    process.env.DEPLOY_PROTOCOL = 'https';
    process.env.REDIS_URL = 'redis://custom:6379';
    assert.equal(getDeployBaseDomain(), 'outpost.dev');
    assert.equal(getDeployProtocol(), 'https');
    assert.equal(getRedisUrl(), 'redis://custom:6379');
    process.env.REDIS_URL = 'redis://127.0.0.1:6379';
    assert.equal(getRedisUrl(), 'redis://host.docker.internal:6379');
  } finally {
    const restore = (k, v) => (v === undefined ? delete process.env[k] : (process.env[k] = v));
    restore('ACCESS', prevAccess);
    restore('SECRET', prevSecret);
    restore('ENDPOINT', prevEndpoint);
    restore('IS_DOCKER', prevDocker);
    restore('DEPLOY_BASE_DOMAIN', prevBase);
    restore('DEPLOY_PROTOCOL', prevProto);
    restore('REDIS_URL', prevRedis);
  }
});

test('ensureBucket creates missing bucket on NoSuchBucket and throws on unexpected errors', async () => {
  const prevAccess = process.env.ACCESS;
  const prevSecret = process.env.SECRET;
  const prevEndpoint = process.env.ENDPOINT;
  process.env.ACCESS = 'key';
  process.env.SECRET = 'sec';
  process.env.ENDPOINT = 'http://localhost:9000';

  try {
    let created = false;
    await ensureBucket({
      async send(command) {
        if (command.constructor.name === 'HeadBucketCommand') {
          const err = new Error('Missing');
          err.name = 'NoSuchBucket';
          throw err;
        }
        if (command.constructor.name === 'CreateBucketCommand') {
          created = true;
          return {};
        }
        return {};
      },
    });
    assert.equal(created, true);

    await assert.rejects(
      () =>
        ensureBucket({
          async send() {
            throw new Error('AccessDenied');
          },
        }),
      /Storage bucket check failed/,
    );
  } finally {
    const restore = (k, v) => (v === undefined ? delete process.env[k] : (process.env[k] = v));
    restore('ACCESS', prevAccess);
    restore('SECRET', prevSecret);
    restore('ENDPOINT', prevEndpoint);
  }
});

test('listAllObjects paginates, deleteS3Prefix batches >1000 keys, and downloadS3Folder blocks traversal', async () => {
  const prevAccess = process.env.ACCESS;
  const prevSecret = process.env.SECRET;
  const prevEndpoint = process.env.ENDPOINT;
  process.env.ACCESS = 'key';
  process.env.SECRET = 'sec';
  process.env.ENDPOINT = 'http://localhost:9000';

  const deletedBatches = [];
  const allKeys = Array.from({ length: 1005 }, (_, i) => ({ Key: `output/abcd1234/f${i}.txt` }));

  const mockS3 = {
    config: {
      endpointProvider: async () => ({ url: new URL('http://localhost:9000') }),
      region: async () => 'auto',
      useFipsEndpoint: async () => false,
      useDualstackEndpoint: async () => false,
    },
    async send(command) {
      const cmdName = command.constructor.name;
      if (cmdName === 'ListObjectsV2Command') {
        if (!command.input.ContinuationToken) {
          return {
            Contents: allKeys.slice(0, 1000),
            IsTruncated: true,
            NextContinuationToken: 'page2',
          };
        }
        return { Contents: allKeys.slice(1000), IsTruncated: false };
      }
      if (cmdName === 'DeleteObjectsCommand') {
        deletedBatches.push(command.input.Delete.Objects.length);
        return {};
      }
      if (cmdName === 'HeadObjectCommand') {
        return {
          ContentLength: 42,
          ETag: '"abc123"',
          LastModified: new Date('2026-01-01T00:00:00Z'),
        };
      }
      if (cmdName === 'GetObjectCommand') {
        return { Body: Readable.from([`content:${command.input.Key}`]) };
      }
      return {};
    },
  };

  const tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), 'outpost-s3-test-'));
  try {
    const listed = await listAllObjects('output/abcd1234/', mockS3);
    assert.equal(listed.length, 1005);

    const head = await headObject('dist/abcd1234/index.html', mockS3);
    assert.equal(head.ContentLength, 42);
    assert.equal(head.ETag, '"abc123"');
    assert.equal(head.LastModified?.toISOString(), '2026-01-01T00:00:00.000Z');

    const stream = await getObjectStream('dist/abcd1234/index.html', mockS3);
    const chunks = [];
    for await (const chunk of stream) chunks.push(chunk.toString());
    assert.equal(chunks.join(''), 'content:dist/abcd1234/index.html');

    await deleteS3Prefix('output/abcd1234/', mockS3);
    assert.deepEqual(deletedBatches, [1000, 5]);

    const traversalS3 = {
      async send(command) {
        if (command.constructor.name === 'ListObjectsV2Command') {
          return {
            Contents: [{ Key: 'output/abcd1234/../../evil.txt' }],
            IsTruncated: false,
          };
        }
        return mockS3.send(command);
      },
    };
    await assert.rejects(
      () => downloadS3Folder('output/abcd1234', tmpBase, traversalS3),
      /Path traversal detected/,
    );
  } finally {
    fs.rmSync(tmpBase, { recursive: true, force: true });
    const restore = (k, v) => (v === undefined ? delete process.env[k] : (process.env[k] = v));
    restore('ACCESS', prevAccess);
    restore('SECRET', prevSecret);
    restore('ENDPOINT', prevEndpoint);
  }
});

test('ensureRedisConnected and closeRedisClients respect client open state', async () => {
  let connectCalls = 0;
  let quitCalls = 0;
  const closedClient = {
    isOpen: false,
    async connect() {
      connectCalls++;
      this.isOpen = true;
    },
    async quit() {
      quitCalls++;
      this.isOpen = false;
    },
  };
  await ensureRedisConnected(closedClient);
  await ensureRedisConnected(closedClient);
  assert.equal(connectCalls, 1);

  await closeRedisClients(closedClient);
  await closeRedisClients(closedClient);
  assert.equal(quitCalls, 1);
});

test('getTrustProxySetting and getCorsOrigin parse env overrides safely', () => {
  const prevTrust = process.env.TRUST_PROXY;
  const prevCors = process.env.CORS_ORIGIN;

  try {
    delete process.env.TRUST_PROXY;
    assert.equal(getTrustProxySetting(), false);
    process.env.TRUST_PROXY = 'true';
    assert.equal(getTrustProxySetting(), true);
    process.env.TRUST_PROXY = '2';
    assert.equal(getTrustProxySetting(), 2);
    process.env.TRUST_PROXY = 'invalid';
    assert.equal(getTrustProxySetting(), false);

    delete process.env.CORS_ORIGIN;
    assert.equal(getCorsOrigin(), '*');
    process.env.CORS_ORIGIN = 'https://app.outpost.dev';
    assert.equal(getCorsOrigin(), 'https://app.outpost.dev');
    process.env.CORS_ORIGIN = 'https://a.dev, https://b.dev';
    assert.deepEqual(getCorsOrigin(), ['https://a.dev', 'https://b.dev']);
  } finally {
    if (prevTrust === undefined) delete process.env.TRUST_PROXY;
    else process.env.TRUST_PROXY = prevTrust;
    if (prevCors === undefined) delete process.env.CORS_ORIGIN;
    else process.env.CORS_ORIGIN = prevCors;
  }
});

test('registerGracefulShutdown runs shutdown callback once and exits cleanly', async () => {
  const handlers = new Map();
  const origOn = process.on.bind(process);
  const origExit = process.exit;
  const exitCodes = [];
  let shutdownCalls = 0;

  process.on = (event, listener) => {
    if (event === 'SIGINT' || event === 'SIGTERM') {
      handlers.set(event, listener);
      return process;
    }
    return origOn(event, listener);
  };
  process.exit = (code) => {
    exitCodes.push(code);
  };

  try {
    registerGracefulShutdown('test-svc', async () => {
      shutdownCalls++;
    });

    assert.ok(handlers.has('SIGINT'));
    assert.ok(handlers.has('SIGTERM'));

    await handlers.get('SIGINT')();
    await handlers.get('SIGTERM')();
    assert.equal(shutdownCalls, 1);
    assert.deepEqual(exitCodes, [0]);

    registerGracefulShutdown('test-err-svc', async () => {
      throw new Error('shutdown failed');
    });
    await handlers.get('SIGINT')();
    assert.deepEqual(exitCodes, [0, 1]);
  } finally {
    process.on = origOn;
    process.exit = origExit;
  }
});

test('uploadDirectory uploads filtered files with normalized keys', async () => {
  const prevAccess = process.env.ACCESS;
  const prevSecret = process.env.SECRET;
  const prevEndpoint = process.env.ENDPOINT;
  process.env.ACCESS = 'key';
  process.env.SECRET = 'sec';
  process.env.ENDPOINT = 'http://localhost:9000';

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'outpost-upload-test-'));
  const uploadedKeys = [];
  const mockS3 = new S3Client({
    region: 'auto',
    endpoint: 'http://localhost:9000',
    forcePathStyle: true,
    credentials: { accessKeyId: 'key', secretAccessKey: 'sec' },
  });
  mockS3.send = async (command) => {
    if (command.constructor.name === 'PutObjectCommand') {
      uploadedKeys.push(command.input.Key);
      return { ETag: '"mock-etag"' };
    }
    return {};
  };

  try {
    fs.mkdirSync(path.join(tmpDir, 'assets'), { recursive: true });
    fs.writeFileSync(path.join(tmpDir, 'index.html'), '<h1>Hi</h1>');
    fs.writeFileSync(path.join(tmpDir, 'assets', 'app.js'), 'console.log(1);');
    fs.writeFileSync(path.join(tmpDir, '.env'), 'SECRET=nope');

    const count = await uploadDirectory(
      tmpDir,
      (rel) => getDistKey('abcd1234', rel),
      mockS3,
      (rel) => !rel.startsWith('.'),
    );
    assert.equal(count, 2);
    assert.deepEqual(uploadedKeys.sort(), [
      'dist/abcd1234/assets/app.js',
      'dist/abcd1234/index.html',
    ]);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
    const restore = (k, v) => (v === undefined ? delete process.env[k] : (process.env[k] = v));
    restore('ACCESS', prevAccess);
    restore('SECRET', prevSecret);
    restore('ENDPOINT', prevEndpoint);
  }
});

test('downloadS3Folder writes nested objects to disk and rejects on stream errors', async () => {
  const prevAccess = process.env.ACCESS;
  const prevSecret = process.env.SECRET;
  const prevEndpoint = process.env.ENDPOINT;
  process.env.ACCESS = 'key';
  process.env.SECRET = 'sec';
  process.env.ENDPOINT = 'http://localhost:9000';

  const tmpBase = fs.mkdtempSync(path.join(os.tmpdir(), 'outpost-dl-test-'));
  const files = {
    'output/abcd1234/index.html': '<h1>Hi</h1>',
    'output/abcd1234/src/app.js': 'console.log(1);',
  };
  const okS3 = {
    async send(command) {
      if (command.constructor.name === 'ListObjectsV2Command') {
        return {
          Contents: [
            { Key: 'output/abcd1234/' },
            { Key: 'output/abcd1234/index.html' },
            { Key: 'output/abcd1234/src/app.js' },
          ],
          IsTruncated: false,
        };
      }
      if (command.constructor.name === 'GetObjectCommand') {
        return { Body: Readable.from([files[command.input.Key]]) };
      }
      return {};
    },
  };

  try {
    await downloadS3Folder('output/abcd1234', tmpBase, okS3);
    assert.equal(
      fs.readFileSync(path.join(tmpBase, 'output', 'abcd1234', 'index.html'), 'utf8'),
      '<h1>Hi</h1>',
    );
    assert.equal(
      fs.readFileSync(path.join(tmpBase, 'output', 'abcd1234', 'src', 'app.js'), 'utf8'),
      'console.log(1);',
    );

    const errS3 = {
      async send(command) {
        if (command.constructor.name === 'ListObjectsV2Command') {
          return { Contents: [{ Key: 'output/abcd1234/bad.txt' }], IsTruncated: false };
        }
        if (command.constructor.name === 'GetObjectCommand') {
          return {
            Body: new Readable({
              read() {
                this.destroy(new Error('S3 read aborted'));
              },
            }),
          };
        }
        return {};
      },
    };
    await assert.rejects(
      () => downloadS3Folder('output/abcd1234', tmpBase, errS3),
      /S3 read aborted/,
    );
  } finally {
    fs.rmSync(tmpBase, { recursive: true, force: true });
    const restore = (k, v) => (v === undefined ? delete process.env[k] : (process.env[k] = v));
    restore('ACCESS', prevAccess);
    restore('SECRET', prevSecret);
    restore('ENDPOINT', prevEndpoint);
  }
});

test('encryptSecret and decryptSecret round-trip AES-256-GCM payloads and validate keys', () => {
  const prevKey = process.env.ENCRYPTION_KEY;
  const prevDb = process.env.DATABASE_URL;
  try {
    delete process.env.ENCRYPTION_KEY;
    assert.throws(() => getEncryptionKey(), /Missing ENCRYPTION_KEY/);

    process.env.ENCRYPTION_KEY = 'a'.repeat(64);
    assert.equal(getEncryptionKey().length, 32);
    const cipher = encryptSecret('super-secret-token-123');
    assert.ok(cipher.startsWith('v1:'));
    assert.ok(!cipher.includes('super-secret-token-123'));
    assert.equal(decryptSecret(cipher), 'super-secret-token-123');

    const wrongKey = Buffer.alloc(32, 9);
    assert.throws(() => decryptSecret(cipher, wrongKey));
    assert.throws(() => decryptSecret('bad-format'), /Invalid encrypted secret/);

    delete process.env.DATABASE_URL;
    assert.equal(getDatabaseUrl(), null);
    process.env.DATABASE_URL = 'postgresql://outpost:outpost@localhost:5432/outpost';
    assert.equal(getDatabaseUrl(), 'postgresql://outpost:outpost@localhost:5432/outpost');
  } finally {
    if (prevKey === undefined) delete process.env.ENCRYPTION_KEY;
    else process.env.ENCRYPTION_KEY = prevKey;
    if (prevDb === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = prevDb;
  }
});
