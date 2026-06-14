import 'dotenv/config';
import express, { Request, Response } from 'express';
import cors from 'cors';
import simpleGit from 'simple-git';
import { generate } from './utils';
import path from 'path';
import fs from 'fs';
import { getAllFiles } from './file';
import { uploadFile } from './aws';
import { createClient } from 'redis';

const redURL = process.env.REDIS_URL ?? 'redis://127.0.0.1:6379';

const subscriber = createClient({
  url: redURL,
});

const publisher = createClient({
  url: redURL,
});

subscriber.on('error', (err) => console.error('Redis Subscriber Error:', err));
publisher.on('error', (err) => console.error('Redis Publisher Error:', err));

const app = express();
app.use(cors());
app.use(express.json());

app.post('/deploy', async (req: Request, res: Response) => {
  const repoURL = req.body.repoURL || req.body.repoUrl;
  if (!repoURL || typeof repoURL !== 'string') {
    return res.status(400).json({ error: 'Valid repoURL is required' });
  }

  const id = generate();
  const outputRoot = path.join(__dirname, 'output');
  const repoRoot = path.join(outputRoot, id);

  try {
    await simpleGit().clone(repoURL, repoRoot, ['--depth', '1']);

    const files = getAllFiles(repoRoot);

    await Promise.all(
      files.map(async (file) => {
        const relativePath = path.relative(outputRoot, file).split(path.sep).join('/');
        await uploadFile(`output/${relativePath}`, file);
      }),
    );

    await publisher.lPush('build-queue', id);
    await publisher.hSet('status', id, 'uploaded');

    // Clean up temporary local cloned files to prevent disk exhaustion
    fs.rmSync(repoRoot, { recursive: true, force: true });

    return res.json({
      id,
      message: `Repository queued for build with ID: ${id}`,
    });
  } catch (err: any) {
    console.error(`Deployment failed for ${repoURL}:`, err);
    // Cleanup on error
    if (fs.existsSync(repoRoot)) {
      fs.rmSync(repoRoot, { recursive: true, force: true });
    }
    return res.status(500).json({
      error: 'Cloning or uploading failed',
      details: err.message || err,
    });
  }
});

app.get('/health', (_req: Request, res: Response) => {
  res.json({
    status: 'ok',
    message: 'Outpost Upload Service is running',
  });
});

app.get('/status', async (req: Request, res: Response) => {
  const id = req.query.id;
  if (!id || typeof id !== 'string') {
    return res.status(400).json({ error: 'Missing deployment id' });
  }
  const status = await subscriber.hGet('status', id);
  return res.json({
    status: status || 'unknown',
  });
});

app.get('/logs', async (req: Request, res: Response) => {
  const id = req.query.id;
  if (!id || typeof id !== 'string') {
    return res.status(400).json({ error: 'Missing deployment id' });
  }
  try {
    const logs = await subscriber.lRange(`logs:${id}`, 0, -1);
    return res.json({ logs });
  } catch (err: any) {
    console.error('Error reading logs from Redis', err);
    return res.status(500).json({ error: 'Internal server error reading logs' });
  }
});

const PORT = Number(process.env.PORT) || 3000;

async function start() {
  try {
    if (!publisher.isOpen) {
      await publisher.connect();
    }
    if (!subscriber.isOpen) {
      await subscriber.connect();
    }
    app.listen(PORT, () => console.log(`Upload Service listening on port ${PORT}`));
  } catch (err) {
    console.error('Startup error:', err);
    process.exit(1);
  }
}

start();
