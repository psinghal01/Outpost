import 'dotenv/config';
import { S3 } from 'aws-sdk';
import express, { Request, Response } from 'express';
import fs from 'fs';
import path from 'path';

const accessKeyId = process.env.ACCESS;
const secretAccessKey = process.env.SECRET;
const rawEndpoint = process.env.ENDPOINT;
const bucket = process.env.BUCKET || 'outpost';

if (!accessKeyId || !secretAccessKey || !rawEndpoint) {
  throw new Error('Missing required environment variables');
}

const isDocker = fs.existsSync('/.dockerenv') || process.env.IS_DOCKER === 'true';
const endpoint = isDocker
  ? rawEndpoint
      .replace('127.0.0.1', 'host.docker.internal')
      .replace('localhost', 'host.docker.internal')
  : rawEndpoint;

const s3 = new S3({
  accessKeyId,
  secretAccessKey,
  endpoint,
  s3ForcePathStyle: true,
  signatureVersion: 'v4',
});

const app = express();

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
  '.ico': 'image/x-icon',
  '.txt': 'text/plain; charset=utf-8',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.otf': 'font/otf',
  '.pdf': 'application/pdf',
  '.xml': 'application/xml',
};

app.get('*', async (req: Request, res: Response) => {
  const host = req.hostname || '';
  const parts = host.split('.');

  // Extract ID from subdomain (e.g. "abc.localhost" -> "abc"), header, or query param
  let id = '';
  const firstPart = parts[0];
  if (parts.length > 1 && firstPart && firstPart !== 'localhost' && firstPart !== '127') {
    id = firstPart;
  } else if (typeof req.query.id === 'string') {
    id = req.query.id;
  } else if (typeof req.headers['x-deployment-id'] === 'string') {
    id = req.headers['x-deployment-id'];
  }

  if (!id) {
    return res.status(200).send(`
      <!DOCTYPE html>
      <html lang="en">
        <head><meta charset="utf-8"><title>Outpost Request Handler</title></head>
        <body style="font-family: sans-serif; padding: 2rem; background: #0b0f19; color: #f1f5f9;">
          <h2>Outpost Request Handler</h2>
          <p>This service routes requests to deployed preview and production builds.</p>
          <p>Access your deployment via subdomain (e.g. <code>http://&lt;id&gt;.localhost:3001/</code>) or with <code>?id=&lt;id&gt;</code>.</p>
        </body>
      </html>
    `);
  }

  const rawPath = req.path === '/' ? '/index.html' : req.path;
  const filePath = rawPath.startsWith('/') ? rawPath.slice(1) : rawPath;
  const ext = path.extname(filePath).toLowerCase();

  try {
    const contents = await s3
      .getObject({
        Bucket: bucket,
        Key: `dist/${id}/${filePath}`,
      })
      .promise();

    const contentType = MIME_TYPES[ext] || 'application/octet-stream';
    res.set('Content-Type', contentType);
    return res.send(contents.Body);
  } catch (err: any) {
    if (err.code === 'NoSuchKey' || err.statusCode === 404) {
      // SPA Fallback: if requesting a client-side route without a file extension, try index.html
      if (!ext || ext === '') {
        try {
          const fallback = await s3
            .getObject({
              Bucket: bucket,
              Key: `dist/${id}/index.html`,
            })
            .promise();

          res.set('Content-Type', 'text/html; charset=utf-8');
          return res.send(fallback.Body);
        } catch {
          // If index.html is also missing, fall through to 404
        }
      }
      return res.status(404).send('Not Found');
    }

    console.error(`Error fetching file dist/${id}/${filePath}:`, err);
    return res.status(500).send('Internal Server Error');
  }
});

const PORT = process.env.PORT || 3001;
app.listen(PORT, () => {
  console.log(`Outpost request handler listening on port ${PORT}`);
});
