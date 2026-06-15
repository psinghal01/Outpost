import type { Request } from 'express';
import path from 'path';

function stripPort(hostWithPort: string): string {
  const trimmed = hostWithPort.trim().toLowerCase();
  if (trimmed.startsWith('[')) {
    const closeIdx = trimmed.indexOf(']');
    return closeIdx !== -1 ? trimmed.slice(0, closeIdx + 1) : trimmed;
  }
  return trimmed.replace(/:\d+$/, '');
}

/**
 * Extracts the deployment ID from the subdomain of baseDomain, or falls back to query/header.
 */
export function extractDeploymentId(
  req: Pick<Request, 'hostname' | 'query' | 'headers'>,
  baseDomain: string,
): string {
  const host = (req.hostname || '').toLowerCase();
  const isIpAddress = /^(\d{1,3}\.){3}\d{1,3}$/.test(host);
  const baseHost = stripPort(baseDomain) || 'localhost';

  let id = '';
  if (!isIpAddress && host.endsWith(`.${baseHost}`)) {
    const prefix = host.slice(0, -(baseHost.length + 1));
    if (prefix && !prefix.includes('.')) {
      id = prefix;
    }
  }

  if (!id && typeof req.query.id === 'string' && req.query.id.trim()) {
    id = req.query.id.trim();
  }
  if (
    !id &&
    typeof req.headers['x-deployment-id'] === 'string' &&
    req.headers['x-deployment-id'].trim()
  ) {
    id = req.headers['x-deployment-id'].trim();
  }
  return id;
}

/**
 * Decodes and normalizes a request path, returning null if traversal or malformed encoding is detected.
 */
export function sanitizeRequestPath(reqPath: string): string | null {
  if (!reqPath || !reqPath.trim()) {
    return null;
  }

  let decoded: string;
  try {
    decoded = decodeURIComponent(reqPath);
  } catch {
    return null;
  }

  if (decoded.includes('\0') || decoded.includes('\\') || decoded.split('/').includes('..')) {
    return null;
  }

  const rawPath = decoded === '/' ? '/index.html' : decoded;
  const normalized = path.posix.normalize(rawPath);
  if (normalized.split('/').includes('..')) {
    return null;
  }
  const withIndex = normalized.endsWith('/') ? `${normalized}index.html` : normalized;
  return withIndex.startsWith('/') ? withIndex.slice(1) : withIndex;
}
