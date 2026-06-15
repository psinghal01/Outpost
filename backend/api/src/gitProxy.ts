import dns from 'dns/promises';
import http from 'http';
import net from 'net';
import { getEnvNumber } from '@outpost/shared';
import { type DnsLookupFn, resolveSafeTargetIps } from './validation.js';

function parseAuthority(authority: string, defaultPort: number): { host: string; port: number } {
  if (authority.startsWith('[')) {
    const endIdx = authority.indexOf(']');
    if (endIdx !== -1) {
      const host = authority.slice(1, endIdx);
      const portStr = authority.slice(endIdx + 1).replace(/^:/, '');
      const port = portStr === '' ? defaultPort : Number(portStr);
      return { host, port };
    }
  }
  const colonIdx = authority.lastIndexOf(':');
  if (colonIdx !== -1) {
    const host = authority.slice(0, colonIdx);
    const rawPort = authority.slice(colonIdx + 1);
    const port = rawPort === '' ? defaultPort : Number(rawPort);
    return { host, port };
  }
  return { host: authority, port: defaultPort };
}

function sendHttpError(res: http.ServerResponse, statusCode: number, message: string): void {
  if (!res.headersSent) {
    res.writeHead(statusCode);
    res.end(message);
  } else {
    res.destroy();
  }
}

const HOP_BY_HOP_HEADERS = new Set([
  'connection',
  'keep-alive',
  'proxy-authenticate',
  'proxy-authorization',
  'proxy-connection',
  'te',
  'trailer',
  'transfer-encoding',
  'upgrade',
]);

export function filterUpstreamHeaders(
  headers: http.IncomingHttpHeaders,
  host: string,
): http.OutgoingHttpHeaders {
  const filtered: http.OutgoingHttpHeaders = {};
  for (const [key, value] of Object.entries(headers)) {
    if (!HOP_BY_HOP_HEADERS.has(key.toLowerCase()) && value !== undefined) {
      filtered[key] = value;
    }
  }
  filtered.host = host;
  return filtered;
}

export async function connectWithIpFailover(
  ips: string[],
  port: number,
  timeoutMs: number,
): Promise<net.Socket> {
  let lastErr: unknown;
  for (const ip of ips) {
    try {
      return await new Promise<net.Socket>((resolve, reject) => {
        const socket = net.connect(port, ip);
        socket.setTimeout(timeoutMs, () => {
          socket.destroy(new Error('Upstream TCP connection timed out'));
        });
        const onConnect = () => {
          socket.removeListener('error', onError);
          resolve(socket);
        };
        const onError = (err: Error) => {
          socket.removeListener('connect', onConnect);
          socket.destroy();
          reject(err);
        };
        socket.once('connect', onConnect);
        socket.once('error', onError);
      });
    } catch (err) {
      lastErr = err;
    }
  }
  throw lastErr ?? new Error('Failed to connect to any validated upstream IP');
}

/**
 * Starts an ephemeral localhost HTTP/CONNECT proxy that validates DNS at connect time
 * and pins the TCP connection to validated public IPs, preventing DNS rebinding during git clone.
 */
export async function withSafeGitProxy<T>(
  fn: (proxyUrl: string) => Promise<T>,
  lookupFn: DnsLookupFn = dns.lookup,
): Promise<T> {
  const server = http.createServer(async (req, res) => {
    let targetUrl: URL;
    try {
      targetUrl = new URL(req.url || '');
    } catch {
      sendHttpError(res, 400, 'Bad Request');
      return;
    }
    if (targetUrl.protocol !== 'http:') {
      sendHttpError(res, 400, 'Bad Request');
      return;
    }
    const port = targetUrl.port === '' ? 80 : Number(targetUrl.port);
    if (!Number.isInteger(port) || port < 1 || port > 65535) {
      sendHttpError(res, 400, 'Bad Request');
      return;
    }

    try {
      const safeIps = await resolveSafeTargetIps(targetUrl.hostname, lookupFn);
      const timeoutMs = getEnvNumber('GIT_CLONE_TIMEOUT_MS', 60000);
      const upstreamSocket = await connectWithIpFailover(safeIps, port, timeoutMs).catch(
        () => null,
      );
      if (!upstreamSocket) {
        sendHttpError(res, 502, 'Bad Gateway');
        return;
      }

      const upstream = http.request(
        {
          createConnection: () => upstreamSocket,
          host: upstreamSocket.remoteAddress || safeIps[0],
          port,
          method: req.method,
          path: `${targetUrl.pathname}${targetUrl.search}`,
          headers: filterUpstreamHeaders(req.headers, targetUrl.host),
        },
        (upstreamRes) => {
          upstreamRes.on('error', () => {
            if (!res.headersSent) {
              sendHttpError(res, 502, 'Bad Gateway');
            } else {
              res.destroy();
            }
          });
          res.writeHead(upstreamRes.statusCode || 502, upstreamRes.headers);
          upstreamRes.pipe(res);
        },
      );
      upstream.setTimeout(timeoutMs, () => {
        upstream.destroy(new Error('Upstream HTTP request timed out'));
      });
      upstream.on('error', () => sendHttpError(res, 502, 'Bad Gateway'));
      res.on('close', () => {
        if (!res.writableEnded) {
          upstream.destroy();
        }
      });
      req.on('error', () => upstream.destroy());
      req.pipe(upstream);
    } catch {
      sendHttpError(res, 403, 'Forbidden');
    }
  });

  server.on('connect', async (req, clientSocket, head) => {
    try {
      const { host, port } = parseAuthority(req.url || '', 443);
      if (!Number.isInteger(port) || port < 1 || port > 65535) {
        clientSocket.write('HTTP/1.1 400 Bad Request\r\n\r\n');
        clientSocket.destroy();
        return;
      }
      const safeIps = await resolveSafeTargetIps(host, lookupFn);
      const socketTimeoutMs = getEnvNumber('GIT_CLONE_TIMEOUT_MS', 60000);
      if (clientSocket instanceof net.Socket) {
        clientSocket.setTimeout(socketTimeoutMs, () => clientSocket.destroy());
      }
      let upstreamSocket: net.Socket;
      try {
        upstreamSocket = await connectWithIpFailover(safeIps, port, socketTimeoutMs);
      } catch {
        clientSocket.write('HTTP/1.1 502 Bad Gateway\r\n\r\n');
        clientSocket.destroy();
        return;
      }
      clientSocket.write('HTTP/1.1 200 Connection Established\r\n\r\n');
      if (head.length > 0) upstreamSocket.write(head);
      upstreamSocket.pipe(clientSocket);
      clientSocket.pipe(upstreamSocket);
      upstreamSocket.on('error', () => clientSocket.destroy());
      upstreamSocket.on('close', () => clientSocket.destroy());
      clientSocket.on('error', () => upstreamSocket.destroy());
      clientSocket.on('close', () => upstreamSocket.destroy());
    } catch {
      clientSocket.write('HTTP/1.1 403 Forbidden\r\n\r\n');
      clientSocket.destroy();
    }
  });

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      server.removeListener('error', reject);
      resolve();
    });
  });
  const addr = server.address();
  if (!addr || typeof addr === 'string') {
    server.close();
    throw new Error('Failed to bind local git safety proxy');
  }

  try {
    return await fn(`http://127.0.0.1:${addr.port}`);
  } finally {
    server.closeAllConnections?.();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}
