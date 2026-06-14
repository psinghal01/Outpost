import 'dotenv/config';
import { createClient } from 'redis';
import { copyFinalDist, copyStaticFiles, downloadS3Folder } from './aws';
import { buildProject } from './utils';
import fs from 'fs';
import path from 'path';

const redURL = process.env.REDIS_URL ?? 'redis://127.0.0.1:6379';
const subscriber = createClient({ url: redURL });
const publisher = createClient({ url: redURL });

subscriber.on('error', (err) => console.error('Redis Subscriber Error:', err));
publisher.on('error', (err) => console.error('Redis Publisher Error:', err));

async function main() {
  await subscriber.connect();
  await publisher.connect();
  console.log('Deploy Service worker connected to Redis. Waiting for build jobs...');

  while (true) {
    const response = await subscriber.brPop('build-queue', 0);
    if (!response || !response.element) {
      continue;
    }

    const id = response.element;
    const projectDir = path.join(__dirname, `output/${id}`);

    try {
      await publisher.rPush(`logs:${id}`, '✦ Downloading source code from storage...');
      await downloadS3Folder(`output/${id}`);
      await publisher.rPush(`logs:${id}`, '✦ Source code downloaded.');

      const hasPackageJson = fs.existsSync(path.join(projectDir, 'package.json'));

      if (hasPackageJson) {
        await publisher.rPush(`logs:${id}`, '✦ Starting build pipeline...');
        await buildProject(id, async (log) => {
          await publisher.rPush(`logs:${id}`, log);
        });
        await publisher.rPush(`logs:${id}`, '✦ Build completed successfully.');

        await publisher.rPush(`logs:${id}`, '✦ Copying build artifacts to production storage...');
        await copyFinalDist(id);
      } else {
        await publisher.rPush(
          `logs:${id}`,
          '✦ No package.json found. Deploying as a static site...',
        );
        await publisher.rPush(`logs:${id}`, '✦ Copying static files to production storage...');
        await copyStaticFiles(id);
      }

      await publisher.rPush(`logs:${id}`, '✦ Artifacts uploaded. Deployment live!');
      await publisher.hSet('status', id, 'deployed');
    } catch (error: any) {
      console.error(`Build failed for id: ${id}`, error);
      await publisher.rPush(`logs:${id}`, `✖ Deployment failed: ${error.message || error}`);
      await publisher.hSet('status', id, 'failed');
    } finally {
      // Clean up workspace to prevent disk leaks
      if (fs.existsSync(projectDir)) {
        fs.rmSync(projectDir, { recursive: true, force: true });
      }
      // Set 1 hour expiration for the log list to save memory
      await publisher.expire(`logs:${id}`, 3600);
    }
  }
}

main().catch(console.error);
