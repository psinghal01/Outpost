import crypto from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';

const DEFAULT_ID_LEN = 8;
const ALPHABET = 'abcdefghijklmnopqrstuvwxyz0123456789';
const DEPLOYMENT_ID_REGEX = /^[a-z0-9]{8}$/;

/**
 * Validates that a deployment ID matches the generated 8-character lowercase alphanumeric format.
 */
export function isValidDeploymentId(id: string): boolean {
  return DEPLOYMENT_ID_REGEX.test(id);
}

/**
 * Registers SIGINT and SIGTERM handlers that run the shutdown callback once and exit cleanly.
 */
export function registerGracefulShutdown(
  label: string,
  onShutdown: () => Promise<void> | void,
): void {
  let shuttingDown = false;
  const handler = async (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`[${label}] Received ${signal}, shutting down...`);
    try {
      await onShutdown();
      process.exit(0);
    } catch (err) {
      console.error(`[${label}] Error during shutdown:`, err);
      process.exit(1);
    }
  };
  process.on('SIGINT', () => void handler('SIGINT'));
  process.on('SIGTERM', () => void handler('SIGTERM'));
}

/**
 * Generates a URL-safe deployment ID using rejection sampling to avoid modulo bias.
 */
export function generateId(length: number = DEFAULT_ID_LEN): string {
  let id = '';
  const maxByte = 256 - (256 % ALPHABET.length); // 252
  while (id.length < length) {
    const bytes = crypto.randomBytes(length - id.length + 4);
    for (let i = 0; i < bytes.length && id.length < length; i++) {
      const b = bytes[i];
      if (b !== undefined && b < maxByte) {
        id += ALPHABET[b % ALPHABET.length];
      }
    }
  }
  return id;
}

/**
 * Executes async work over items with bounded concurrency to prevent EMFILE and memory spikes.
 */
export async function runInBatches<T, R>(
  items: T[],
  batchSize: number,
  fn: (item: T) => Promise<R>,
): Promise<R[]> {
  const results: R[] = [];
  const safeBatchSize = Math.max(1, batchSize);
  for (let i = 0; i < items.length; i += safeBatchSize) {
    const batch = items.slice(i, i + safeBatchSize);
    const batchResults = await Promise.all(batch.map(fn));
    results.push(...batchResults);
  }
  return results;
}

/**
 * Recursively collects all non-symlink file paths under folderPath, skipping node_modules and .git.
 */
export function getAllFiles(folderPath: string): string[] {
  const response: string[] = [];
  if (!fs.existsSync(folderPath)) return response;

  let entries: string[];
  try {
    entries = fs.readdirSync(folderPath);
  } catch {
    return response;
  }

  for (const entry of entries) {
    if (entry === 'node_modules' || entry === '.git') continue;
    const fullFilePath = path.join(folderPath, entry);
    try {
      const stat = fs.lstatSync(fullFilePath);
      if (stat.isSymbolicLink()) continue;
      if (stat.isDirectory()) {
        response.push(...getAllFiles(fullFilePath));
      } else if (stat.isFile()) {
        response.push(fullFilePath);
      }
    } catch {
      // Ignore unreadable or transient files
    }
  }

  return response;
}

/**
 * Computes the total byte size of a list of local files, ignoring transient or unreadable entries.
 */
export function getTotalFilesSize(filePaths: string[]): number {
  let total = 0;
  for (const filePath of filePaths) {
    try {
      total += fs.statSync(filePath).size;
    } catch {
      // Ignore transient/unreadable files
    }
  }
  return total;
}

/**
 * Removes a directory recursively if it exists, ignoring missing paths.
 */
export function removeDirSafe(dirPath: string): void {
  if (fs.existsSync(dirPath)) {
    fs.rmSync(dirPath, { recursive: true, force: true });
  }
}

/**
 * Returns the temporary working directory for a service, honoring TEMP_WORK_DIR.
 */
export function getTempWorkDir(serviceName: string): string {
  const base = process.env.TEMP_WORK_DIR || path.join(os.tmpdir(), 'outpost');
  return path.join(base, serviceName);
}

const SANDBOX_ENV_KEYS = [
  'PATH',
  'HOME',
  'USERPROFILE',
  'APPDATA',
  'LOCALAPPDATA',
  'TEMP',
  'TMP',
  'SystemRoot',
  'COMSPEC',
] as const;

/**
 * Builds a minimal, cross-platform environment for child processes (git, npm/pnpm/yarn),
 * stripping host secrets while preserving OS paths needed on Linux and Windows.
 */
export function buildSandboxedEnv(extra: Record<string, string> = {}): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...extra };
  for (const key of SANDBOX_ENV_KEYS) {
    if (process.env[key]) {
      env[key] = process.env[key];
    }
  }
  return env;
}
