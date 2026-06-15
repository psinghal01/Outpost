import dns from 'dns/promises';
import net from 'net';
import { getEnvNumber } from '@outpost/shared';

export type DnsLookupFn = (
  hostname: string,
  options: { all: true },
) => Promise<Array<{ address: string; family?: number }>>;

export function stripIpBrackets(host: string): string {
  return host.replace(/^\[|\]$/g, '').trim();
}

const BASE_DISALLOWED_HOSTNAMES = [
  'localhost',
  'redis',
  'postgres',
  'host.docker.internal',
  '0.0.0.0',
];

function getDisallowedHostnames(): Set<string> {
  const extra = (process.env.DISALLOWED_HOSTS || '')
    .split(',')
    .map((h) => h.trim().toLowerCase())
    .filter(Boolean);
  return new Set([...BASE_DISALLOWED_HOSTNAMES, ...extra]);
}

function expandIpv6(ip: string): number[] | null {
  if (!net.isIPv6(ip)) return null;

  let working = ip;
  const lastColon = working.lastIndexOf(':');
  const tail = working.slice(lastColon + 1);
  if (tail.includes('.')) {
    const octets = tail.split('.').map(Number);
    if (octets.length !== 4 || octets.some((o) => !Number.isInteger(o) || o < 0 || o > 255)) {
      return null;
    }
    const hi = ((octets[0]! << 8) | octets[1]!).toString(16);
    const lo = ((octets[2]! << 8) | octets[3]!).toString(16);
    working = `${working.slice(0, lastColon + 1)}${hi}:${lo}`;
  }

  const halves = working.split('::');
  if (halves.length > 2) return null;

  const left = halves[0] ? halves[0].split(':').filter(Boolean) : [];
  const right = halves[1] ? halves[1].split(':').filter(Boolean) : [];
  const missing = 8 - (left.length + right.length);
  if (halves.length === 1 && missing !== 0) return null;
  if (halves.length === 2 && missing < 1) return null;

  const groups = [...left, ...Array<string>(Math.max(0, missing)).fill('0'), ...right];
  if (groups.length !== 8) return null;

  const parsed = groups.map((g) => parseInt(g, 16));
  if (parsed.some((n) => Number.isNaN(n) || n < 0 || n > 0xffff)) return null;
  return parsed;
}

/**
 * Checks whether an IPv4 or IPv6 address belongs to loopback, private, link-local, or CGNAT ranges.
 */
export function isDisallowedIp(rawIp: string): boolean {
  const ip = stripIpBrackets(rawIp.toLowerCase()).split('%')[0] ?? '';

  const ipv4Match = /^(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(ip);
  if (ipv4Match) {
    const rawOctets = [ipv4Match[1]!, ipv4Match[2]!, ipv4Match[3]!, ipv4Match[4]!];
    // Reject non-canonical leading-zero/octal octets (e.g. 0177.0.0.1) as unsafe
    if (rawOctets.some((part) => part.length > 1 && part.startsWith('0'))) {
      return true;
    }
    const [a, b, c, d] = rawOctets.map(Number) as [number, number, number, number];
    if ([a, b, c, d].some((octet) => octet > 255)) {
      return true;
    }
    return (
      a === 0 ||
      a === 10 ||
      a === 127 ||
      a >= 224 ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 0 && c === 0) ||
      (a === 192 && b === 0 && c === 2) ||
      (a === 192 && b === 168) ||
      (a === 198 && (b === 18 || b === 19)) ||
      (a === 198 && b === 51 && c === 100) ||
      (a === 203 && b === 0 && c === 113) ||
      (a === 100 && b >= 64 && b <= 127)
    );
  }

  const h = expandIpv6(ip);
  if (h) {
    const isAllZeroPrefix = h.slice(0, 5).every((v) => v === 0);
    // :: (unspecified) and ::1 (loopback) in any canonical or expanded form
    if (isAllZeroPrefix && h[5] === 0 && h[6] === 0 && (h[7] === 0 || h[7] === 1)) {
      return true;
    }
    // IPv4-mapped (::ffff:0:0/96) and IPv4-compatible (::/96)
    if (isAllZeroPrefix && (h[5] === 0xffff || h[5] === 0)) {
      const hi = h[6]!;
      const lo = h[7]!;
      const ipv4 = `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`;
      return isDisallowedIp(ipv4);
    }
    // fc00::/7 (ULA), fe80::/10 (link-local), ff00::/8 (multicast), 2002::/16 (6to4)
    if (
      (h[0]! & 0xfe00) === 0xfc00 ||
      (h[0]! & 0xffc0) === 0xfe80 ||
      (h[0]! & 0xff00) === 0xff00 ||
      h[0] === 0x2002
    ) {
      return true;
    }
    // 2001::/32 (Teredo), 2001:db8::/32 (Documentation), and 64:ff9b::/96 (NAT64)
    if (
      (h[0] === 0x2001 && (h[1] === 0 || h[1] === 0x0db8)) ||
      (h[0] === 0x0064 && h[1] === 0xff9b)
    ) {
      return true;
    }
  }

  return false;
}

/**
 * Checks whether a hostname is a known internal/local host or a disallowed IP literal.
 */
export function isDisallowedHost(hostname: string): boolean {
  const host = stripIpBrackets(hostname.toLowerCase()).replace(/\.+$/, '');
  if (!host) return true;

  if (getDisallowedHostnames().has(host) || host.endsWith('.local') || host.endsWith('.internal')) {
    return true;
  }

  if (isDisallowedIp(host)) {
    return true;
  }

  // Catch octal/hex/integer IPv4 forms (e.g. 0177.0.0.1, 2130706433) in non-URL inputs like git@host:path
  if (!net.isIP(host)) {
    try {
      const normalized = stripIpBrackets(new URL(`http://${host}`).hostname);
      if (normalized !== host && isDisallowedIp(normalized)) {
        return true;
      }
    } catch {
      return true;
    }
  }

  return false;
}

function hasTraversalSegment(targetPath: string): boolean {
  return targetPath.split(/[\\/]/).includes('..');
}

/**
 * Parses and validates an HTTP(S) or SSH Git URL, returning its normalized URL and hostname.
 */
export function parseGitUrl(rawUrl: string): { url: string; hostname: string } | null {
  const trimmed = rawUrl.trim();
  if (!trimmed || hasTraversalSegment(trimmed)) return null;

  const sshMatch = /^git@([\w.-]+):([\w./+-]+)(?:\.git)?$/.exec(trimmed);
  if (sshMatch) {
    const hostname = sshMatch[1] ?? '';
    const sshPath = sshMatch[2] ?? '';
    if (!sshPath || hasTraversalSegment(sshPath) || isDisallowedHost(hostname)) return null;
    return { url: trimmed, hostname };
  }

  try {
    const parsed = new URL(trimmed);
    const isHttp = parsed.protocol === 'https:' || parsed.protocol === 'http:';
    const isSsh = parsed.protocol === 'ssh:' && parsed.username === 'git' && !parsed.password;
    if (!isHttp && !isSsh) {
      return null;
    }
    if (isHttp && (parsed.username || parsed.password)) {
      return null;
    }
    if (hasTraversalSegment(parsed.pathname)) {
      return null;
    }
    if (isSsh && parsed.pathname.length <= 1) {
      return null;
    }
    if (isDisallowedHost(parsed.hostname)) {
      return null;
    }
    return { url: trimmed, hostname: parsed.hostname };
  } catch {
    return null;
  }
}

export function isValidGitUrl(rawUrl: string): boolean {
  return parseGitUrl(rawUrl) !== null;
}

/**
 * Resolves a hostname to validated public IP addresses (preferring IPv4), rejecting internal/disallowed hosts and IPs.
 */
export async function resolveSafeTargetIps(
  host: string,
  lookupFn: DnsLookupFn = dns.lookup,
): Promise<string[]> {
  const cleanHost = stripIpBrackets(host);
  if (!cleanHost || isDisallowedHost(cleanHost)) {
    throw new Error('Repository host resolves to a disallowed IP address');
  }

  if (net.isIP(cleanHost)) {
    if (isDisallowedIp(cleanHost)) {
      throw new Error('Repository host resolves to a disallowed IP address');
    }
    return [cleanHost];
  }

  const records = await lookupFn(cleanHost, { all: true });
  if (records.length === 0 || records.some((r) => isDisallowedIp(r.address))) {
    throw new Error('Repository host resolves to a disallowed IP address');
  }

  const ipv4 = records.filter((r) => net.isIPv4(r.address)).map((r) => r.address);
  const other = records.filter((r) => !net.isIPv4(r.address)).map((r) => r.address);
  return [...ipv4, ...other];
}

/**
 * Resolves a hostname to a validated public IP address, rejecting internal/disallowed hosts and IPs.
 */
export async function resolveSafeTargetIp(
  host: string,
  lookupFn: DnsLookupFn = dns.lookup,
): Promise<string> {
  const ips = await resolveSafeTargetIps(host, lookupFn);
  return ips[0]!;
}

/**
 * Validates a Git URL and verifies via DNS lookup that it does not resolve to a private/internal IP.
 */
export async function assertSafeGitTarget(
  rawUrl: string,
  lookupFn: DnsLookupFn = dns.lookup,
): Promise<string> {
  const parsed = parseGitUrl(rawUrl);
  if (!parsed) {
    throw new Error('A valid HTTP(S) or SSH Git repoURL is required');
  }

  await resolveSafeTargetIp(parsed.hostname, lookupFn);
  return parsed.url;
}

export interface ValidatedBuildConfig {
  installCommand: string | null;
  buildCommand: string | null;
  outputDir: string | null;
}

export interface PlainEnvVar {
  key: string;
  value: string;
}

const ENV_KEY_REGEX = /^[A-Za-z_][A-Za-z0-9_]*$/;
const DEFAULT_MAX_COMMAND_LENGTH = 500;
const DEFAULT_MAX_OUTPUT_DIR_LENGTH = 200;
const DEFAULT_MAX_ENV_KEY_LENGTH = 128;

function hasControlChars(value: string): boolean {
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (code < 32 || code === 127) return true;
  }
  return false;
}
const RESERVED_ENV_KEYS = new Set([
  'PATH',
  'HOME',
  'USERPROFILE',
  'APPDATA',
  'LOCALAPPDATA',
  'TEMP',
  'TMP',
  'SYSTEMROOT',
  'COMSPEC',
  'LD_PRELOAD',
  'LD_LIBRARY_PATH',
  'NODE_OPTIONS',
  'GIT_SSH_COMMAND',
  'GIT_ALLOW_PROTOCOL',
  'GIT_TERMINAL_PROMPT',
  'ACCESS',
  'SECRET',
  'ENDPOINT',
  'BUCKET',
  'REDIS_URL',
  'DATABASE_URL',
  'ENCRYPTION_KEY',
  'AWS_REGION',
  'AWS_ACCESS_KEY_ID',
  'AWS_SECRET_ACCESS_KEY',
]);

function normalizeOptionalCommand(raw: unknown, label: string): string | null {
  if (raw === undefined || raw === null) return null;
  if (typeof raw !== 'string') {
    throw new Error(`${label} must be a string`);
  }
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const maxLen = getEnvNumber('MAX_BUILD_COMMAND_LENGTH', DEFAULT_MAX_COMMAND_LENGTH);
  if (trimmed.length > maxLen || hasControlChars(trimmed)) {
    throw new Error(`${label} contains invalid characters or exceeds ${maxLen} characters`);
  }
  return trimmed;
}

/**
 * Validates optional per-deployment build/install commands and output directory.
 */
export function validateBuildConfig(raw: {
  installCommand?: unknown;
  buildCommand?: unknown;
  outputDir?: unknown;
}): ValidatedBuildConfig {
  const installCommand = normalizeOptionalCommand(raw.installCommand, 'installCommand');
  const buildCommand = normalizeOptionalCommand(raw.buildCommand, 'buildCommand');

  let outputDir: string | null = null;
  if (raw.outputDir !== undefined && raw.outputDir !== null) {
    if (typeof raw.outputDir !== 'string') {
      throw new Error('outputDir must be a string');
    }
    const normalized = raw.outputDir
      .trim()
      .replace(/\\/g, '/')
      .replace(/^\/+|\/+$/g, '');
    if (normalized) {
      const maxOutputDirLen = getEnvNumber('MAX_OUTPUT_DIR_LENGTH', DEFAULT_MAX_OUTPUT_DIR_LENGTH);
      if (
        raw.outputDir.trim().startsWith('/') ||
        /^[a-zA-Z]:/.test(raw.outputDir.trim()) ||
        hasControlChars(normalized) ||
        normalized.split('/').includes('..') ||
        normalized.length > maxOutputDirLen
      ) {
        throw new Error('outputDir must be a safe relative path');
      }
      outputDir = normalized;
    }
  }

  return { installCommand, buildCommand, outputDir };
}

/**
 * Validates and deduplicates user-supplied environment variables, blocking reserved system/secret keys.
 */
export function validateEnvVars(raw: unknown): PlainEnvVar[] {
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw)) {
    throw new Error('envVars must be an array of { key, value } objects');
  }

  const maxVars = getEnvNumber('MAX_ENV_VARS', 50);
  const maxValueBytes = getEnvNumber('MAX_ENV_VALUE_BYTES', 8192);
  if (raw.length > maxVars) {
    throw new Error(`A maximum of ${maxVars} environment variables is allowed`);
  }

  const deduped = new Map<string, string>();
  for (const item of raw) {
    if (!item || typeof item !== 'object') {
      throw new Error('Each environment variable must be an object with key and value');
    }
    const { key, value } = item as { key?: unknown; value?: unknown };
    if (typeof key !== 'string' || typeof value !== 'string') {
      throw new Error('Environment variable key and value must be strings');
    }
    const trimmedKey = key.trim();
    const maxKeyLen = getEnvNumber('MAX_ENV_KEY_LENGTH', DEFAULT_MAX_ENV_KEY_LENGTH);
    if (!trimmedKey || trimmedKey.length > maxKeyLen || !ENV_KEY_REGEX.test(trimmedKey)) {
      throw new Error(`Invalid environment variable key: "${trimmedKey}"`);
    }
    if (RESERVED_ENV_KEYS.has(trimmedKey.toUpperCase())) {
      throw new Error(`Environment variable key "${trimmedKey}" is reserved`);
    }
    if (value.includes('\0') || Buffer.byteLength(value, 'utf8') > maxValueBytes) {
      throw new Error(
        `Environment variable "${trimmedKey}" exceeds size limit or contains null bytes`,
      );
    }
    deduped.set(trimmedKey, value);
  }

  if (deduped.size > maxVars) {
    throw new Error(`A maximum of ${maxVars} environment variables is allowed`);
  }

  return Array.from(deduped.entries()).map(([key, value]) => ({ key, value }));
}
