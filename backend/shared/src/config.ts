import 'dotenv/config';
import crypto from 'crypto';
import fs from 'fs';

export interface StorageConfig {
  accessKeyId: string;
  secretAccessKey: string;
  endpoint: string;
  bucket: string;
}

export function isRunningInDocker(): boolean {
  return fs.existsSync('/.dockerenv') || process.env.IS_DOCKER === 'true';
}

export function resolveDockerHostUrl(rawUrl: string): string {
  if (!isRunningInDocker()) return rawUrl;
  try {
    const parsed = new URL(rawUrl);
    if (parsed.hostname === '127.0.0.1' || parsed.hostname === 'localhost') {
      parsed.hostname = 'host.docker.internal';
      return parsed.toString().replace(/\/$/, rawUrl.endsWith('/') ? '/' : '');
    }
    return rawUrl;
  } catch {
    return rawUrl;
  }
}

export function getStorageConfig(): StorageConfig {
  const accessKeyId = process.env.ACCESS;
  const secretAccessKey = process.env.SECRET;
  const rawEndpoint = process.env.ENDPOINT;
  const bucket = process.env.BUCKET || 'outpost';

  if (!accessKeyId || !secretAccessKey || !rawEndpoint) {
    throw new Error('Missing required storage environment variables (ACCESS, SECRET, ENDPOINT)');
  }

  return {
    accessKeyId,
    secretAccessKey,
    endpoint: resolveDockerHostUrl(rawEndpoint),
    bucket,
  };
}

export function getRedisUrl(): string {
  return resolveDockerHostUrl(process.env.REDIS_URL ?? 'redis://127.0.0.1:6379');
}

export function getDatabaseUrl(): string | null {
  const raw = process.env.DATABASE_URL?.trim();
  return raw ? resolveDockerHostUrl(raw) : null;
}

/**
 * Derives a 32-byte AES-256-GCM key from ENCRYPTION_KEY (64-char hex, base64, or passphrase).
 */
export function getEncryptionKey(): Buffer {
  const raw = process.env.ENCRYPTION_KEY?.trim();
  if (!raw) {
    throw new Error('Missing ENCRYPTION_KEY environment variable for secret encryption');
  }
  if (/^[0-9a-fA-F]{64}$/.test(raw)) {
    return Buffer.from(raw, 'hex');
  }
  if (/^[A-Za-z0-9+/]{43}=$/.test(raw)) {
    const decoded = Buffer.from(raw, 'base64');
    if (decoded.length === 32) return decoded;
  }
  return crypto.createHash('sha256').update(raw).digest();
}

export function getDeployBaseDomain(): string {
  return process.env.DEPLOY_BASE_DOMAIN || 'localhost:3001';
}

export function getDeployProtocol(): 'http' | 'https' {
  return process.env.DEPLOY_PROTOCOL === 'https' ? 'https' : 'http';
}

export function getEnvNumber(name: string, fallback: number, min: number = 1): number {
  const raw = process.env[name];
  if (!raw) return fallback;
  const parsed = Number(raw);
  return Number.isFinite(parsed) && parsed >= min ? parsed : fallback;
}

export function getTrustProxySetting(): boolean | number {
  const raw = process.env.TRUST_PROXY?.trim().toLowerCase();
  if (!raw || raw === 'false' || raw === '0') return false;
  if (raw === 'true') return true;
  const parsed = Number(raw);
  return Number.isInteger(parsed) && parsed >= 0 ? parsed : false;
}

export function getCorsOrigin(): string | string[] {
  const raw = process.env.CORS_ORIGIN?.trim();
  if (!raw || raw === '*') return '*';
  const origins = raw
    .split(',')
    .map((o) => o.trim())
    .filter(Boolean);
  if (origins.length === 0) return '*';
  return origins.length === 1 ? origins[0]! : origins;
}
