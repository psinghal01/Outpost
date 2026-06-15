import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  copyFinalDist,
  copyStaticFiles,
  findDistFolder,
  isPublicStaticFile,
} from '../dist/artifacts.js';

test('findDistFolder finds standard dist/build/out directories with index.html', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'outpost-worker-test-'));
  try {
    const distDir = path.join(tmpDir, 'dist');
    fs.mkdirSync(distDir, { recursive: true });
    fs.writeFileSync(path.join(distDir, 'index.html'), '<h1>Hello</h1>');

    assert.equal(findDistFolder(tmpDir), distDir);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('findDistFolder finds monorepo nested dist deterministically', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'outpost-worker-mono-'));
  try {
    const nested = path.join(tmpDir, 'packages', 'app', 'dist');
    fs.mkdirSync(nested, { recursive: true });
    fs.writeFileSync(path.join(nested, 'index.html'), '<h1>App</h1>');

    assert.equal(findDistFolder(tmpDir), nested);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('findDistFolder throws when no build output exists or dist is empty', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'outpost-worker-empty-'));
  try {
    fs.mkdirSync(path.join(tmpDir, 'dist'), { recursive: true });
    assert.throws(() => findDistFolder(tmpDir), /No build output directory/);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('findDistFolder supports .output/public and falls back to non-index.html files', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'outpost-worker-nuxt-'));
  try {
    const nuxtOut = path.join(tmpDir, '.output', 'public');
    fs.mkdirSync(nuxtOut, { recursive: true });
    fs.writeFileSync(path.join(nuxtOut, 'index.html'), '<h1>Nuxt</h1>');
    assert.equal(findDistFolder(tmpDir), nuxtOut);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }

  const tmpDir2 = fs.mkdtempSync(path.join(os.tmpdir(), 'outpost-worker-nohtml-'));
  try {
    const distDir = path.join(tmpDir2, 'dist');
    fs.mkdirSync(distDir, { recursive: true });
    fs.writeFileSync(path.join(distDir, 'bundle.js'), 'console.log(1);');
    assert.equal(findDistFolder(tmpDir2), distDir);
  } finally {
    fs.rmSync(tmpDir2, { recursive: true, force: true });
  }

  const tmpDir3 = fs.mkdtempSync(path.join(os.tmpdir(), 'outpost-worker-custom-'));
  const prevCustom = process.env.CUSTOM_DIST_DIR;
  process.env.CUSTOM_DIST_DIR = 'custom-out';
  try {
    const customDir = path.join(tmpDir3, 'custom-out');
    fs.mkdirSync(customDir, { recursive: true });
    fs.writeFileSync(path.join(customDir, 'index.html'), '<h1>Custom</h1>');
    assert.equal(findDistFolder(tmpDir3), customDir);
  } finally {
    if (prevCustom === undefined) delete process.env.CUSTOM_DIST_DIR;
    else process.env.CUSTOM_DIST_DIR = prevCustom;
    fs.rmSync(tmpDir3, { recursive: true, force: true });
  }

  const tmpDir4 = fs.mkdtempSync(path.join(os.tmpdir(), 'outpost-worker-depth-'));
  const prevDepth = process.env.DIST_SEARCH_MAX_DEPTH;
  process.env.DIST_SEARCH_MAX_DEPTH = '1';
  try {
    const deepDist = path.join(tmpDir4, 'a', 'b', 'dist');
    fs.mkdirSync(deepDist, { recursive: true });
    fs.writeFileSync(path.join(deepDist, 'index.html'), '<h1>Too Deep</h1>');
    assert.throws(() => findDistFolder(tmpDir4), /No build output directory/);
  } finally {
    if (prevDepth === undefined) delete process.env.DIST_SEARCH_MAX_DEPTH;
    else process.env.DIST_SEARCH_MAX_DEPTH = prevDepth;
    fs.rmSync(tmpDir4, { recursive: true, force: true });
  }
});

test('isPublicStaticFile filters dotfiles and config files while keeping public assets and .well-known', () => {
  assert.equal(isPublicStaticFile('index.html'), true);
  assert.equal(isPublicStaticFile('assets/app.js'), true);
  assert.equal(isPublicStaticFile('.well-known/security.txt'), true);

  assert.equal(isPublicStaticFile('.env'), false);
  assert.equal(isPublicStaticFile('.env.production'), false);
  assert.equal(isPublicStaticFile('.github/workflows/deploy.yml'), false);
  assert.equal(isPublicStaticFile('package.json'), false);
  assert.equal(isPublicStaticFile('package-lock.json'), false);
  assert.equal(isPublicStaticFile('tsconfig.app.json'), false);
  assert.equal(isPublicStaticFile('Dockerfile'), false);
  assert.equal(isPublicStaticFile('docker-compose.yml'), false);
});

test('copyStaticFiles rejects repos with only hidden/config files', async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'outpost-static-empty-'));
  try {
    fs.writeFileSync(path.join(tmpDir, '.env'), 'SECRET=1');
    fs.writeFileSync(path.join(tmpDir, 'package.json'), '{}');
    await assert.rejects(
      () => copyStaticFiles('abcd1234', tmpDir),
      /No deployable static files found/,
    );
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('findDistFolder prefers root dist with files over nested example dist with index.html', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'outpost-root-dist-'));
  try {
    const rootDist = path.join(tmpDir, 'dist');
    const exampleDist = path.join(tmpDir, 'examples', 'demo', 'dist');
    fs.mkdirSync(rootDist, { recursive: true });
    fs.mkdirSync(exampleDist, { recursive: true });
    fs.writeFileSync(path.join(rootDist, 'bundle.js'), 'console.log("root");');
    fs.writeFileSync(path.join(exampleDist, 'index.html'), '<h1>Example</h1>');

    assert.equal(findDistFolder(tmpDir), rootDist);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('copyFinalDist uploads discovered dist files via s3Override', async () => {
  const prevAccess = process.env.ACCESS;
  const prevSecret = process.env.SECRET;
  const prevEndpoint = process.env.ENDPOINT;
  process.env.ACCESS = 'key';
  process.env.SECRET = 'sec';
  process.env.ENDPOINT = 'http://localhost:9000';

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'outpost-copy-dist-'));
  const uploadedKeys = [];
  const mockS3 = {
    config: {
      endpointProvider: async () => ({ url: new URL('http://localhost:9000') }),
      region: async () => 'auto',
      useFipsEndpoint: async () => false,
      useDualstackEndpoint: async () => false,
    },
    async send(command) {
      if (command.constructor.name === 'PutObjectCommand') {
        uploadedKeys.push(command.input.Key);
        return { ETag: '"mock"' };
      }
      return {};
    },
  };

  try {
    const distDir = path.join(tmpDir, 'dist');
    fs.mkdirSync(distDir, { recursive: true });
    fs.writeFileSync(path.join(distDir, 'index.html'), '<h1>Dist</h1>');
    await copyFinalDist('abcd1234', tmpDir, mockS3);
    assert.deepEqual(uploadedKeys, ['dist/abcd1234/index.html']);

    assert.throws(() => findDistFolder(tmpDir, '../escape'), /Security exception/);

    const customDir = path.join(tmpDir, 'custom-assets');
    fs.mkdirSync(customDir, { recursive: true });
    fs.writeFileSync(path.join(customDir, 'app.js'), 'console.log(1);');
    assert.equal(findDistFolder(tmpDir, 'custom-assets'), customDir);
    assert.throws(() => findDistFolder(tmpDir, 'missing-dir'), /Configured output directory/);

    const staticDir = fs.mkdtempSync(path.join(os.tmpdir(), 'outpost-copy-static-'));
    try {
      fs.writeFileSync(path.join(staticDir, 'index.html'), '<h1>Static</h1>');
      fs.writeFileSync(path.join(staticDir, 'package.json'), '{}');
      fs.writeFileSync(path.join(staticDir, '.env'), 'SECRET=1');
      uploadedKeys.length = 0;
      await copyStaticFiles('stat1234', staticDir, mockS3);
      assert.deepEqual(uploadedKeys, ['dist/stat1234/index.html']);
    } finally {
      fs.rmSync(staticDir, { recursive: true, force: true });
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
    const restore = (k, v) => (v === undefined ? delete process.env[k] : (process.env[k] = v));
    restore('ACCESS', prevAccess);
    restore('SECRET', prevSecret);
    restore('ENDPOINT', prevEndpoint);
  }
});
