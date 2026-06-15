import express, { Request, Response } from 'express';
import path from 'path';
import type { Readable } from 'stream';
import {
  type S3ObjectMeta,
  ensureBucket,
  getDeployBaseDomain,
  getDeployProtocol,
  getDistKey,
  getEnvNumber,
  getObjectStream,
  getTrustProxySetting,
  headObject,
  isS3NotFoundError,
  isValidDeploymentId,
  registerGracefulShutdown,
} from '@outpost/shared';
import { extractDeploymentId, sanitizeRequestPath } from './routing.js';

export interface ProxyDeps {
  headObject: (key: string) => Promise<S3ObjectMeta>;
  getObjectStream: (key: string) => Promise<Readable> | Readable;
}

const MIME_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.wasm': 'application/wasm',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.svg': 'image/svg+xml',
  '.webp': 'image/webp',
  '.avif': 'image/avif',
  '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
  '.pdf': 'application/pdf',
  '.xml': 'application/xml',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
  '.webmanifest': 'application/manifest+json',
};

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function getCacheControl(ext: string): string {
  if (ext === '.html' || ext === '') {
    return 'no-cache';
  }
  const maxAge = getEnvNumber('PROXY_CACHE_MAX_AGE', 300, 0);
  return `public, max-age=${maxAge}`;
}

export function createProxyApp(customDeps?: Partial<ProxyDeps>) {
  const deps: ProxyDeps = {
    headObject: customDeps?.headObject ?? headObject,
    getObjectStream: customDeps?.getObjectStream ?? getObjectStream,
  };

  const app = express();
  app.set('trust proxy', getTrustProxySetting());

  function setObjectResponseHeaders(
    res: Response,
    ext: string,
    meta?: S3ObjectMeta,
    includeContentLength = true,
  ): void {
    res.set('Content-Type', MIME_TYPES[ext] || 'application/octet-stream');
    res.set('Cache-Control', getCacheControl(ext));
    res.set('X-Content-Type-Options', 'nosniff');
    if (includeContentLength && typeof meta?.ContentLength === 'number') {
      res.set('Content-Length', String(meta.ContentLength));
    }
    if (meta?.ETag) {
      res.set('ETag', meta.ETag);
    }
    if (meta?.LastModified) {
      res.set('Last-Modified', meta.LastModified.toUTCString());
    }
  }

  function isNotModified(req: Request, meta?: S3ObjectMeta): boolean {
    const ifNoneMatch = req.headers['if-none-match'];
    if (typeof ifNoneMatch === 'string' && meta?.ETag) {
      const normalizedEtag = meta.ETag.replace(/^W\//, '').trim();
      const candidates = ifNoneMatch
        .split(',')
        .map((tag) => tag.trim().replace(/^W\//, '').trim())
        .filter(Boolean);
      if (candidates.includes('*') || candidates.includes(normalizedEtag)) {
        return true;
      }
      return false;
    }
    const ifModifiedSince = req.headers['if-modified-since'];
    if (typeof ifModifiedSince === 'string' && meta?.LastModified) {
      const sinceMs = Date.parse(ifModifiedSince);
      if (Number.isFinite(sinceMs)) {
        return Math.floor(meta.LastModified.getTime() / 1000) <= Math.floor(sinceMs / 1000);
      }
    }
    return false;
  }

  async function sendS3Object(
    req: Request,
    res: Response,
    key: string,
    ext: string,
    meta?: S3ObjectMeta,
  ): Promise<void> {
    if (isNotModified(req, meta)) {
      setObjectResponseHeaders(res, ext, meta, false);
      res.status(304).end();
      return;
    }

    if (req.method === 'HEAD') {
      setObjectResponseHeaders(res, ext, meta);
      res.status(200).end();
      return;
    }

    let stream: Readable;
    try {
      stream = await deps.getObjectStream(key);
    } catch (streamInitErr) {
      if (isS3NotFoundError(streamInitErr)) {
        if (!res.headersSent) {
          res.status(404).send('Not Found');
        }
        return;
      }
      console.error(`Error opening stream ${key}:`, streamInitErr);
      if (!res.headersSent) {
        res.status(500).send('Internal Server Error');
      }
      return;
    }

    setObjectResponseHeaders(res, ext, meta);

    res.on('close', () => {
      if (!stream.destroyed) {
        stream.destroy();
      }
    });
    stream.on('error', (streamErr) => {
      console.error(`Error streaming ${key}:`, streamErr);
      if (!res.headersSent) {
        res.status(500).send('Internal Server Error');
      } else {
        res.destroy();
      }
    });
    stream.pipe(res);
  }

  app.get('/health', (req: Request, res: Response, next) => {
    if (extractDeploymentId(req, getDeployBaseDomain())) {
      next();
      return;
    }
    res.json({ status: 'ok', message: 'Outpost Proxy Service is running' });
  });

  app.use(async (req: Request, res: Response) => {
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.set('Allow', 'GET, HEAD');
      return res.status(405).send('Method Not Allowed');
    }

    const id = extractDeploymentId(req, getDeployBaseDomain());

    if (!id) {
      const safeProtocol = escapeHtml(getDeployProtocol());
      const safeDomain = escapeHtml(getDeployBaseDomain());
      return res.status(200).send(`
      <!DOCTYPE html>
      <html lang="en">
        <head><meta charset="utf-8"><title>Outpost Request Handler</title></head>
        <body style="font-family: sans-serif; padding: 2rem; background: #0b0f19; color: #f1f5f9;">
          <h2>Outpost Request Handler</h2>
          <p>This service routes requests to deployed preview and production builds.</p>
          <p>Access your deployment via subdomain (e.g. <code>${safeProtocol}://&lt;id&gt;.${safeDomain}/</code>) or with <code>?id=&lt;id&gt;</code>.</p>
        </body>
      </html>
    `);
    }

    if (!isValidDeploymentId(id)) {
      return res.status(400).send('Invalid deployment ID');
    }

    const filePath = sanitizeRequestPath(req.path);
    if (!filePath) {
      return res.status(400).send('Invalid path');
    }

    const ext = path.extname(filePath).toLowerCase();
    const objectKey = getDistKey(id, filePath);

    try {
      const meta = await deps.headObject(objectKey);
      await sendS3Object(req, res, objectKey, ext, meta);
      return;
    } catch (err: unknown) {
      if (isS3NotFoundError(err)) {
        const acceptsHtml = (req.headers.accept || '').includes('text/html');
        const isDirIndex = req.path.endsWith('/');
        const isSpaHtmlCandidate = acceptsHtml && (ext === '.html' || !MIME_TYPES[ext]);
        if (filePath !== 'index.html' && (isDirIndex || ext === '' || isSpaHtmlCandidate)) {
          const fallbackKey = getDistKey(id, 'index.html');
          try {
            const fallbackMeta = await deps.headObject(fallbackKey);
            await sendS3Object(req, res, fallbackKey, '.html', fallbackMeta);
            return;
          } catch (fallbackErr: unknown) {
            if (!isS3NotFoundError(fallbackErr)) {
              console.error(`Error fetching fallback ${fallbackKey}:`, fallbackErr);
              return res.status(500).send('Internal Server Error');
            }
          }
        }
        return res.status(404).send('Not Found');
      }

      console.error(`Error fetching file ${objectKey}:`, err);
      return res.status(500).send('Internal Server Error');
    }
  });

  return app;
}

async function start() {
  const port = getEnvNumber('PORT', 3001);
  try {
    await ensureBucket();
    const app = createProxyApp();
    const server = app.listen(port, () => {
      console.log(`Outpost Proxy listening on port ${port}`);
    });

    registerGracefulShutdown('proxy', async () => {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    });
  } catch (err) {
    console.error('Proxy startup error:', err);
    process.exit(1);
  }
}

if (require.main === module) {
  void start();
}
