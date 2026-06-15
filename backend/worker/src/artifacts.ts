import fs from 'fs';
import path from 'path';
import {
  type OutpostS3Client,
  getAllFiles,
  getDistKey,
  getEnvNumber,
  uploadDirectory,
} from '@outpost/shared';

export function findDistFolder(baseDir: string, customDistDirOverride?: string | null): string {
  const customDistDir = customDistDirOverride?.trim() || process.env.CUSTOM_DIST_DIR?.trim();
  const resolvedBase = path.resolve(baseDir);
  let resolvedCustomDist: string | null = null;
  if (customDistDir) {
    const candidate = path.resolve(baseDir, customDistDir);
    if (candidate !== resolvedBase && !candidate.startsWith(resolvedBase + path.sep)) {
      throw new Error(`Security exception: Invalid output directory "${customDistDir}"`);
    }
    resolvedCustomDist = candidate;
  }

  if (resolvedCustomDist) {
    if (fs.existsSync(resolvedCustomDist) && getAllFiles(resolvedCustomDist).length > 0) {
      return resolvedCustomDist;
    }
    throw new Error(`Configured output directory "${customDistDir}" was not found or is empty`);
  }

  // Prefer non-empty root-level build outputs over deep nested dist/build directories (e.g. examples/*/dist)
  const rootCandidates = [
    path.join(baseDir, 'dist'),
    path.join(baseDir, 'build'),
    path.join(baseDir, 'build/client'),
    path.join(baseDir, 'out'),
    path.join(baseDir, '.output/public'),
    path.join(baseDir, '_site'),
  ];
  const standardCandidates = [
    ...rootCandidates,
    path.join(baseDir, 'apps/web/dist'),
    path.join(baseDir, 'apps/web/build'),
    path.join(baseDir, 'apps/frontend/dist'),
    path.join(baseDir, 'apps/frontend/build'),
    path.join(baseDir, 'web/dist'),
    path.join(baseDir, 'web/build'),
    path.join(baseDir, 'frontend/dist'),
    path.join(baseDir, 'frontend/build'),
    path.join(baseDir, 'client/dist'),
    path.join(baseDir, 'client/build'),
  ];

  for (const candidate of standardCandidates) {
    if (fs.existsSync(candidate) && fs.existsSync(path.join(candidate, 'index.html'))) {
      return candidate;
    }
  }

  for (const candidate of rootCandidates) {
    if (fs.existsSync(candidate) && getAllFiles(candidate).length > 0) {
      return candidate;
    }
  }

  const maxDepth = getEnvNumber('DIST_SEARCH_MAX_DEPTH', 3);

  function searchForDist(dir: string, depth = 0): string | null {
    if (depth > maxDepth || !fs.existsSync(dir)) return null;
    try {
      const entries = fs
        .readdirSync(dir, { withFileTypes: true })
        .sort((a, b) => a.name.localeCompare(b.name));
      for (const entry of entries) {
        if (entry.isDirectory()) {
          if (['node_modules', '.git', '.next', 'coverage'].includes(entry.name)) continue;
          const subPath = path.join(dir, entry.name);
          if (['dist', 'build', 'out'].includes(entry.name)) {
            if (fs.existsSync(path.join(subPath, 'index.html'))) {
              return subPath;
            }
          }
          const found = searchForDist(subPath, depth + 1);
          if (found) return found;
        }
      }
    } catch {
      return null;
    }
    return null;
  }

  const discovered = searchForDist(baseDir);
  if (discovered) return discovered;

  for (const candidate of standardCandidates) {
    if (fs.existsSync(candidate) && getAllFiles(candidate).length > 0) {
      return candidate;
    }
  }

  throw new Error('No build output directory (dist/build/out) found');
}

const EXCLUDED_STATIC_BASENAMES = new Set([
  'package.json',
  'package-lock.json',
  'pnpm-lock.yaml',
  'pnpm-workspace.yaml',
  'yarn.lock',
  'dockerfile',
  'docker-compose.yml',
  'docker-compose.yaml',
]);

/**
 * Filters out dotfiles (except .well-known) and repo/build config files from static deployments.
 */
export function isPublicStaticFile(relativePath: string): boolean {
  const normalized = relativePath.replace(/\\/g, '/').replace(/^\/+/, '');
  if (!normalized) return false;
  const segments = normalized.split('/');
  for (const segment of segments) {
    if (segment.startsWith('.') && segment !== '.well-known') {
      return false;
    }
  }
  const baseName = (segments[segments.length - 1] ?? '').toLowerCase();
  if (EXCLUDED_STATIC_BASENAMES.has(baseName)) {
    return false;
  }
  if (/^tsconfig(\..+)?\.json$/i.test(baseName)) {
    return false;
  }
  return true;
}

export async function copyFinalDist(
  id: string,
  baseDir: string,
  s3Override?: OutpostS3Client,
  customDistDirOverride?: string | null,
): Promise<void> {
  const folderPath = findDistFolder(baseDir, customDistDirOverride);
  console.log(`Copying production build artifacts from: ${folderPath}`);
  await uploadDirectory(folderPath, (rel) => getDistKey(id, rel), s3Override);
}

export async function copyStaticFiles(
  id: string,
  baseDir: string,
  s3Override?: OutpostS3Client,
): Promise<void> {
  console.log(`Copying static files from: ${baseDir}`);
  const uploaded = await uploadDirectory(
    baseDir,
    (rel) => getDistKey(id, rel),
    s3Override,
    isPublicStaticFile,
  );
  if (uploaded === 0) {
    throw new Error('No deployable static files found');
  }
}
