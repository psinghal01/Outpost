export const BACKEND_UPLOAD_URL =
  import.meta.env.VITE_BACKEND_UPLOAD_URL || 'http://localhost:3000';

export const DEPLOY_BASE_DOMAIN = import.meta.env.VITE_DEPLOY_BASE_DOMAIN || 'localhost:3001';

export const DEPLOY_PROTOCOL = import.meta.env.VITE_DEPLOY_PROTOCOL === 'https' ? 'https' : 'http';

function getEnvPositiveInt(raw: string | undefined, fallback: number): number {
  const parsed = Number(raw);
  return Number.isFinite(parsed) && parsed > 0 ? Math.floor(parsed) : fallback;
}

export const POLL_INTERVAL_MS = getEnvPositiveInt(import.meta.env.VITE_POLL_INTERVAL_MS, 3000);

export const MAX_POLL_ERRORS = getEnvPositiveInt(import.meta.env.VITE_MAX_POLL_ERRORS, 5);

export const DEPLOYMENT_ID_REGEX = /^[a-z0-9]{8}$/;

export function isValidDeploymentId(id: string): boolean {
  return DEPLOYMENT_ID_REGEX.test(id);
}

export function getSandboxUrl(id: string): string {
  return `${DEPLOY_PROTOCOL}://${id}.${DEPLOY_BASE_DOMAIN}/`;
}

export const GITHUB_AUTHOR_HANDLE = import.meta.env.VITE_GITHUB_AUTHOR_HANDLE || 'psinghal01';
export const GITHUB_AUTHOR_URL = `https://github.com/${GITHUB_AUTHOR_HANDLE}`;
export const GITHUB_REPO_URL =
  import.meta.env.VITE_GITHUB_REPO_URL || `${GITHUB_AUTHOR_URL}/Outpost`;
export const GITHUB_DOCS_URL = import.meta.env.VITE_GITHUB_DOCS_URL || `${GITHUB_REPO_URL}#readme`;
