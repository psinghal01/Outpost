import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { Readable } from 'node:stream';
import { createProxyApp } from '../dist/index.js';

async function withProxyServer(customDeps, fn) {
  const app = createProxyApp(customDeps);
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

test('GET /health returns 200 JSON (not intercepted by catch-all)', async () => {
  await withProxyServer({}, async (baseUrl) => {
    const res = await fetch(`${baseUrl}/health`);
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.status, 'ok');
  });
});

test('Proxy serves assets with MIME and cache headers, and falls back to index.html for SPA routes', async () => {
  const files = {
    'dist/abcd1234/index.html': '<h1>SPA</h1>',
    'dist/abcd1234/assets/app.js': 'console.log("ok")',
  };
  let streamCalls = 0;

  await withProxyServer(
    {
      headObject: async (key) => {
        if (!(key in files)) {
          const err = new Error('Not Found');
          err.code = 'NoSuchKey';
          throw err;
        }
        return { ContentLength: Buffer.byteLength(files[key]) };
      },
      getObjectStream: (key) => {
        streamCalls++;
        return Readable.from([files[key]]);
      },
    },
    async (baseUrl) => {
      const jsRes = await fetch(`${baseUrl}/assets/app.js?id=abcd1234`);
      assert.equal(jsRes.status, 200);
      assert.match(jsRes.headers.get('content-type') || '', /application\/javascript/);
      assert.match(jsRes.headers.get('cache-control') || '', /public, max-age=/);
      assert.equal(await jsRes.text(), 'console.log("ok")');

      const spaRes = await fetch(`${baseUrl}/dashboard/settings?id=abcd1234`, {
        headers: { accept: 'text/html' },
      });
      assert.equal(spaRes.status, 200);
      assert.match(spaRes.headers.get('content-type') || '', /text\/html/);
      assert.equal(spaRes.headers.get('cache-control'), 'no-cache');
      assert.equal(await spaRes.text(), '<h1>SPA</h1>');

      const beforeHead = streamCalls;
      const headRes = await fetch(`${baseUrl}/dashboard/settings?id=abcd1234`, {
        method: 'HEAD',
        headers: { accept: 'text/html' },
      });
      assert.equal(headRes.status, 200);
      assert.equal(streamCalls, beforeHead);

      const trailingSlashRes = await fetch(`${baseUrl}/dashboard/?id=abcd1234`, {
        headers: { accept: '*/*' },
      });
      assert.equal(trailingSlashRes.status, 200);
      assert.equal(await trailingSlashRes.text(), '<h1>SPA</h1>');

      const appHealthRes = await fetch(`${baseUrl}/health?id=abcd1234`, {
        headers: { accept: 'text/html' },
      });
      assert.equal(appHealthRes.status, 200);
      assert.equal(await appHealthRes.text(), '<h1>SPA</h1>');
    },
  );
});

test('Proxy rejects invalid deployment ID and returns 404 for missing assets', async () => {
  await withProxyServer(
    {
      headObject: async () => {
        const err = new Error('Not Found');
        err.code = 'NoSuchKey';
        throw err;
      },
    },
    async (baseUrl) => {
      const badId = await fetch(`${baseUrl}/?id=invalid`);
      assert.equal(badId.status, 400);

      const missing = await fetch(`${baseUrl}/missing.png?id=abcd1234`, {
        headers: { accept: 'text/html' },
      });
      assert.equal(missing.status, 404);

      const missingJs = await fetch(`${baseUrl}/missing.js?id=abcd1234`, {
        headers: { accept: 'text/html' },
      });
      assert.equal(missingJs.status, 404);

      const missingCsv = await fetch(`${baseUrl}/data.csv?id=abcd1234`, {
        headers: { accept: 'text/html' },
      });
      assert.equal(missingCsv.status, 404);

      const methodNotAllowed = await fetch(`${baseUrl}/?id=abcd1234`, { method: 'POST' });
      assert.equal(methodNotAllowed.status, 405);
    },
  );
});

test('Proxy serves root info page when no ID is present and returns 500 on S3 errors', async () => {
  await withProxyServer(
    {
      headObject: async () => {
        throw new Error('S3 connection refused');
      },
    },
    async (baseUrl) => {
      const rootRes = await fetch(`${baseUrl}/`);
      assert.equal(rootRes.status, 200);
      assert.match(await rootRes.text(), /Outpost Request Handler/);

      const errRes = await fetch(`${baseUrl}/?id=abcd1234`);
      assert.equal(errRes.status, 500);
    },
  );
});

test('Proxy returns 500 when SPA fallback headObject errors and handles stream errors', async () => {
  await withProxyServer(
    {
      headObject: async (key) => {
        if (key === 'dist/abcd1234/dashboard') {
          const err = new Error('Not Found');
          err.code = 'NoSuchKey';
          throw err;
        }
        throw new Error('S3 timeout on index.html');
      },
    },
    async (baseUrl) => {
      const res = await fetch(`${baseUrl}/dashboard?id=abcd1234`, {
        headers: { accept: 'text/html' },
      });
      assert.equal(res.status, 500);
    },
  );

  await withProxyServer(
    {
      headObject: async () => ({ ContentLength: 100 }),
      getObjectStream: () =>
        new Readable({
          read() {
            this.destroy(new Error('Stream failed'));
          },
        }),
    },
    async (baseUrl) => {
      const res = await fetch(`${baseUrl}/app.js?id=abcd1234`);
      assert.equal(res.status, 500);
    },
  );
});

test('Proxy handles direct HEAD requests and unknown MIME extensions', async () => {
  let streamCalls = 0;
  await withProxyServer(
    {
      headObject: async () => ({ ContentLength: 12 }),
      getObjectStream: () => {
        streamCalls++;
        return Readable.from([Buffer.from('binary-bytes')]);
      },
    },
    async (baseUrl) => {
      const headRes = await fetch(`${baseUrl}/file.bin?id=abcd1234`, { method: 'HEAD' });
      assert.equal(headRes.status, 200);
      assert.equal(headRes.headers.get('content-type'), 'application/octet-stream');
      assert.equal(headRes.headers.get('content-length'), '12');
      assert.equal(streamCalls, 0);

      const getRes = await fetch(`${baseUrl}/file.bin?id=abcd1234`);
      assert.equal(getRes.status, 200);
      assert.equal(getRes.headers.get('content-type'), 'application/octet-stream');
      assert.equal(getRes.headers.get('x-content-type-options'), 'nosniff');
      assert.equal(await getRes.text(), 'binary-bytes');
      assert.equal(streamCalls, 1);

      const headerRes = await fetch(`${baseUrl}/file.bin`, {
        headers: { 'x-deployment-id': 'abcd1234' },
      });
      assert.equal(headerRes.status, 200);
      assert.equal(await headerRes.text(), 'binary-bytes');
    },
  );
});

test('Proxy forwards ETag/Last-Modified and returns 304 Not Modified on matching If-None-Match', async () => {
  let streamCalls = 0;
  const lastMod = new Date('2026-01-01T00:00:00Z');
  await withProxyServer(
    {
      headObject: async () => ({
        ContentLength: 5,
        ETag: '"etag-123"',
        LastModified: lastMod,
      }),
      getObjectStream: () => {
        streamCalls++;
        return Readable.from(['hello']);
      },
    },
    async (baseUrl) => {
      const first = await fetch(`${baseUrl}/app.js?id=abcd1234`);
      assert.equal(first.status, 200);
      assert.equal(first.headers.get('etag'), '"etag-123"');
      assert.equal(first.headers.get('last-modified'), lastMod.toUTCString());
      assert.equal(await first.text(), 'hello');
      assert.equal(streamCalls, 1);

      const notMod = await fetch(`${baseUrl}/app.js?id=abcd1234`, {
        headers: { 'if-none-match': '"etag-123"' },
      });
      assert.equal(notMod.status, 304);
      assert.equal(notMod.headers.get('content-length'), null);
      assert.equal(streamCalls, 1);

      const multiNotMod = await fetch(`${baseUrl}/app.js?id=abcd1234`, {
        headers: { 'if-none-match': '"other-tag", W/"etag-123"' },
      });
      assert.equal(multiNotMod.status, 304);
      assert.equal(streamCalls, 1);

      const imsNotMod = await fetch(`${baseUrl}/app.js?id=abcd1234`, {
        headers: { 'if-modified-since': 'Thu, 01 Jan 2026 00:00:00 GMT' },
      });
      assert.equal(imsNotMod.status, 304);
      assert.equal(imsNotMod.headers.get('content-length'), null);
      assert.equal(streamCalls, 1);

      const imsOlderRes = await fetch(`${baseUrl}/app.js?id=abcd1234`, {
        headers: { 'if-modified-since': 'Wed, 31 Dec 2025 23:59:59 GMT' },
      });
      assert.equal(imsOlderRes.status, 200);
      assert.equal(await imsOlderRes.text(), 'hello');
      assert.equal(streamCalls, 2);

      const imsInvalidRes = await fetch(`${baseUrl}/app.js?id=abcd1234`, {
        headers: { 'if-modified-since': 'not-a-valid-date' },
      });
      assert.equal(imsInvalidRes.status, 200);
      assert.equal(await imsInvalidRes.text(), 'hello');
      assert.equal(streamCalls, 3);

      const wildcardNotMod = await fetch(`${baseUrl}/app.js?id=abcd1234`, {
        headers: { 'if-none-match': '*' },
      });
      assert.equal(wildcardNotMod.status, 304);
      assert.equal(streamCalls, 3);

      const mismatchEtag = await fetch(`${baseUrl}/app.js?id=abcd1234`, {
        headers: {
          'if-none-match': '"other-etag"',
          'if-modified-since': 'Thu, 01 Jan 2026 00:00:00 GMT',
        },
      });
      assert.equal(mismatchEtag.status, 200);
      assert.equal(streamCalls, 4);

      const parsedBase = new URL(baseUrl);
      const subdomainBody = await new Promise((resolve, reject) => {
        const req = http.request(
          {
            host: parsedBase.hostname,
            port: Number(parsedBase.port),
            path: '/app.js',
            method: 'GET',
            headers: { host: 'abcd1234.localhost:3001' },
          },
          (res) => {
            assert.equal(res.statusCode, 200);
            let data = '';
            res.on('data', (chunk) => {
              data += chunk.toString();
            });
            res.on('end', () => resolve(data));
          },
        );
        req.on('error', reject);
        req.end();
      });
      assert.equal(subdomainBody, 'hello');
      assert.equal(streamCalls, 5);
    },
  );

  await withProxyServer(
    {
      headObject: async () => ({ ContentLength: 5 }),
      getObjectStream: async () => {
        const err = new Error('NoSuchKey');
        err.name = 'NoSuchKey';
        throw err;
      },
    },
    async (baseUrl) => {
      const raceRes = await fetch(`${baseUrl}/gone.js?id=abcd1234`);
      assert.equal(raceRes.status, 404);
    },
  );

  let streamDestroyed = false;
  await withProxyServer(
    {
      headObject: async () => ({ ContentLength: 1024 * 1024 }),
      getObjectStream: () => {
        const s = new Readable({
          read() {
            this.push(Buffer.alloc(1024, 'a'));
          },
          destroy(err, cb) {
            streamDestroyed = true;
            cb(err);
          },
        });
        return s;
      },
    },
    async (baseUrl) => {
      const parsed = new URL(baseUrl);
      await new Promise((resolve) => {
        const req = http.get(
          { host: parsed.hostname, port: Number(parsed.port), path: '/big.bin?id=abcd1234' },
          (res) => {
            res.once('data', () => {
              req.destroy();
              setTimeout(resolve, 25);
            });
          },
        );
        req.on('error', () => {});
      });
      assert.equal(streamDestroyed, true);
    },
  );
});

test('Proxy falls back to index.html for dotted SPA routes when Accept includes text/html, but not missing JS assets', async () => {
  const html = '<h1>SPA</h1>';
  await withProxyServer(
    {
      headObject: async (key) => {
        if (key === 'dist/abcd1234/index.html') {
          return { ContentLength: Buffer.byteLength(html) };
        }
        const err = new Error('NoSuchKey');
        err.name = 'NoSuchKey';
        throw err;
      },
      getObjectStream: () => Readable.from([html]),
    },
    async (baseUrl) => {
      const dottedRoute = await fetch(`${baseUrl}/users/jane.doe?id=abcd1234`, {
        headers: { accept: 'text/html,application/xhtml+xml' },
      });
      assert.equal(dottedRoute.status, 200);
      assert.equal(await dottedRoute.text(), '<h1>SPA</h1>');

      const missingJs = await fetch(`${baseUrl}/assets/missing.js?id=abcd1234`, {
        headers: { accept: 'text/html,*/*' },
      });
      assert.equal(missingJs.status, 404);
    },
  );
});
