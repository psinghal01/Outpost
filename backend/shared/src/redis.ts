import { createClient } from 'redis';
import { getRedisUrl } from './config.js';

export type OutpostRedisClient = ReturnType<typeof createClient>;

export function createOutpostRedisClient(label: string): OutpostRedisClient {
  const client = createClient({ url: getRedisUrl() });
  client.on('error', (err) => console.error(`[Redis:${label}] Error:`, err));
  return client;
}

export async function ensureRedisConnected(client: OutpostRedisClient): Promise<void> {
  if (!client.isOpen) {
    await client.connect();
  }
}

export async function closeRedisClients(...clients: OutpostRedisClient[]): Promise<void> {
  await Promise.allSettled(
    clients.map(async (client) => {
      if (client.isOpen) {
        await client.quit();
      }
    }),
  );
}
