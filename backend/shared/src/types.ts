export type DeploymentStatus =
  'uploading' | 'uploaded' | 'building' | 'deployed' | 'failed' | 'unknown';

export const REDIS_KEYS = {
  buildQueue: 'build-queue',
  statusHash: 'status',
  processingHash: 'processing',
  logsList: (id: string) => `logs:${id}`,
} as const;

export const S3_PREFIXES = {
  source: 'output',
  dist: 'dist',
} as const;

export function getSourcePrefix(id: string): string {
  return `${S3_PREFIXES.source}/${id}`;
}

export function getSourceKey(id: string, relativePath: string): string {
  const cleanRel = relativePath.replace(/\\/g, '/').replace(/^\/+/, '');
  return `${S3_PREFIXES.source}/${id}/${cleanRel}`;
}

export function getDistPrefix(id: string): string {
  return `${S3_PREFIXES.dist}/${id}`;
}

export function getDistKey(id: string, relativePath: string): string {
  const cleanRel = relativePath.replace(/\\/g, '/').replace(/^\/+/, '');
  return `${S3_PREFIXES.dist}/${id}/${cleanRel}`;
}
