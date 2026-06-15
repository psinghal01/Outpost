import crypto from 'crypto';
import { getEncryptionKey } from './config.js';

const ALGORITHM = 'aes-256-gcm';
const IV_BYTES = 12;
const VERSION_PREFIX = 'v1';

/**
 * Encrypts a plaintext secret using AES-256-GCM and returns a versioned payload string.
 */
export function encryptSecret(plaintext: string, keyOverride?: Buffer): string {
  const key = keyOverride ?? getEncryptionKey();
  if (key.length !== 32) {
    throw new Error('Encryption key must be 32 bytes for AES-256-GCM');
  }
  const iv = crypto.randomBytes(IV_BYTES);
  const cipher = crypto.createCipheriv(ALGORITHM, key, iv);
  const encrypted = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const authTag = cipher.getAuthTag();
  return `${VERSION_PREFIX}:${iv.toString('base64')}:${authTag.toString('base64')}:${encrypted.toString('base64')}`;
}

/**
 * Decrypts a versioned AES-256-GCM payload produced by encryptSecret.
 */
export function decryptSecret(payload: string, keyOverride?: Buffer): string {
  const parts = payload.split(':');
  if (parts.length !== 4 || parts[0] !== VERSION_PREFIX) {
    throw new Error('Invalid encrypted secret payload format');
  }
  const [, ivB64, tagB64, dataB64] = parts;
  if (!ivB64 || !tagB64 || dataB64 === undefined) {
    throw new Error('Malformed encrypted secret payload');
  }

  const key = keyOverride ?? getEncryptionKey();
  if (key.length !== 32) {
    throw new Error('Encryption key must be 32 bytes for AES-256-GCM');
  }

  const iv = Buffer.from(ivB64, 'base64');
  const authTag = Buffer.from(tagB64, 'base64');
  const encrypted = Buffer.from(dataB64, 'base64');

  const decipher = crypto.createDecipheriv(ALGORITHM, key, iv);
  decipher.setAuthTag(authTag);
  const decrypted = Buffer.concat([decipher.update(encrypted), decipher.final()]);
  return decrypted.toString('utf8');
}
