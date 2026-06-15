import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import net from 'node:net';
import {
  assertSafeGitTarget,
  isDisallowedHost,
  isDisallowedIp,
  isValidGitUrl,
  resolveSafeTargetIp,
  resolveSafeTargetIps,
  validateBuildConfig,
  validateEnvVars,
} from '../dist/validation.js';
import {
  connectWithIpFailover,
  filterUpstreamHeaders,
  withSafeGitProxy,
} from '../dist/gitProxy.js';

test('isDisallowedIp blocks loopback, private, link-local, CGNAT, and IPv6 ULA/link-local', () => {
  assert.equal(isDisallowedIp('127.0.0.1'), true);
  assert.equal(isDisallowedIp('0177.0.0.1'), true);
  assert.equal(isDisallowedIp('10.0.0.5'), true);
  assert.equal(isDisallowedIp('172.16.0.1'), true);
  assert.equal(isDisallowedIp('172.31.255.254'), true);
  assert.equal(isDisallowedIp('172.32.0.1'), false);
  assert.equal(isDisallowedIp('192.168.1.10'), true);
  assert.equal(isDisallowedIp('169.254.169.254'), true);
  assert.equal(isDisallowedIp('100.64.0.1'), true);
  assert.equal(isDisallowedIp('0.0.0.0'), true);
  assert.equal(isDisallowedIp('224.0.0.1'), true);
  assert.equal(isDisallowedIp('255.255.255.255'), true);
  assert.equal(isDisallowedIp('::1'), true);
  assert.equal(isDisallowedIp('0:0:0:0:0:0:0:1'), true);
  assert.equal(isDisallowedIp('0000:0000:0000:0000:0000:0000:0000:0001'), true);
  assert.equal(isDisallowedIp('0000::1'), true);
  assert.equal(isDisallowedIp('0:0:0:0:0:0:0:0'), true);
  assert.equal(isDisallowedIp('::ffff:127.0.0.1'), true);
  assert.equal(isDisallowedIp('::ffff:7f00:1'), true);
  assert.equal(isDisallowedIp('::ffff:0a00:0001'), true);
  assert.equal(isDisallowedIp('fc00::1'), true);
  assert.equal(isDisallowedIp('fd12:3456::1'), true);
  assert.equal(isDisallowedIp('fe80::1'), true);
  assert.equal(isDisallowedIp('fe80::1%eth0'), true);
  assert.equal(isDisallowedIp('ff02::1'), true);
  assert.equal(isDisallowedIp('2002:7f00:1::'), true);
  assert.equal(isDisallowedIp('2001:0::1'), true);
  assert.equal(isDisallowedIp('64:ff9b::127.0.0.1'), true);
  assert.equal(isDisallowedIp('192.0.0.1'), true);
  assert.equal(isDisallowedIp('192.0.2.1'), true);
  assert.equal(isDisallowedIp('198.18.0.1'), true);
  assert.equal(isDisallowedIp('198.51.100.1'), true);
  assert.equal(isDisallowedIp('203.0.113.1'), true);
  assert.equal(isDisallowedIp('2001:db8::1'), true);
  assert.equal(isDisallowedIp('8.8.8.8'), false);
  assert.equal(isDisallowedIp('2606:4700:4700::1111'), false);
});

test('isDisallowedHost does not false-block domains starting with fc or fd', () => {
  assert.equal(isDisallowedHost('fdroid.org'), false);
  assert.equal(isDisallowedHost('fcbarcelona.com'), false);
  assert.equal(isDisallowedHost('github.com'), false);
  assert.equal(isDisallowedHost('localhost'), true);
  assert.equal(isDisallowedHost('redis'), true);
  assert.equal(isDisallowedHost('service.internal'), true);
  assert.equal(isDisallowedHost('mybox.local'), true);
});

test('isValidGitUrl accepts public HTTP(S) and SSH git URLs and rejects invalid/internal ones', () => {
  assert.equal(isValidGitUrl('https://github.com/user/repo.git'), true);
  assert.equal(isValidGitUrl('https://github.com/org/my..repo.git'), true);
  assert.equal(isValidGitUrl('https://fdroid.org/repo.git'), true);
  assert.equal(isValidGitUrl('git@github.com:user/repo.git'), true);
  assert.equal(isValidGitUrl('git@github.com:org/my..repo.git'), true);
  assert.equal(isValidGitUrl('ssh://git@github.com/user/repo.git'), true);

  assert.equal(isValidGitUrl(''), false);
  assert.equal(isValidGitUrl('file:///etc/passwd'), false);
  assert.equal(isValidGitUrl('git@github.com:../evil.git'), false);
  assert.equal(isValidGitUrl('ssh://git@github.com/../evil.git'), false);
  assert.equal(isValidGitUrl('https://github.com/org/../evil.git'), false);
  assert.equal(isValidGitUrl('http://localhost:3000/repo.git'), false);
  assert.equal(isValidGitUrl('http://169.254.169.254/latest/meta-data'), false);
  assert.equal(isValidGitUrl('git@127.0.0.1:user/repo.git'), false);
  assert.equal(isValidGitUrl('git@0177.0.0.1:user/repo.git'), false);
  assert.equal(isValidGitUrl('git@2130706433:user/repo.git'), false);
  assert.equal(isValidGitUrl('https://user:token@github.com/user/repo.git'), false);

  const prevDisallowed = process.env.DISALLOWED_HOSTS;
  process.env.DISALLOWED_HOSTS = 'blocked.example.com';
  try {
    assert.equal(isDisallowedHost('blocked.example.com'), true);
    assert.equal(isValidGitUrl('https://blocked.example.com/user/repo.git'), false);
  } finally {
    if (prevDisallowed === undefined) delete process.env.DISALLOWED_HOSTS;
    else process.env.DISALLOWED_HOSTS = prevDisallowed;
  }
});

test('assertSafeGitTarget rejects literal private IPs and private DNS resolutions', async () => {
  await assert.rejects(
    () => assertSafeGitTarget('http://127.0.0.1/repo.git'),
    /valid HTTP\(S\) or SSH Git repoURL|disallowed IP/i,
  );

  await assert.rejects(
    () =>
      assertSafeGitTarget('https://rebind.example.com/repo.git', async () => [
        { address: '10.0.0.1' },
      ]),
    /disallowed IP/i,
  );

  await assert.rejects(
    () => assertSafeGitTarget('https://empty.example.com/repo.git', async () => []),
    /disallowed IP/i,
  );

  const valid = await assertSafeGitTarget('https://github.com/user/repo.git', async () => [
    { address: '140.82.121.4' },
  ]);
  assert.equal(valid, 'https://github.com/user/repo.git');

  const validSsh = await assertSafeGitTarget('git@github.com:user/repo.git', async () => [
    { address: '140.82.121.4' },
  ]);
  assert.equal(validSsh, 'git@github.com:user/repo.git');

  assert.equal(isValidGitUrl('http://[::1]/repo.git'), false);
  assert.equal(isValidGitUrl('http://LOCALHOST/repo.git'), false);
  assert.equal(isValidGitUrl('http://localhost./repo.git'), false);
  assert.equal(isValidGitUrl('https://metadata.google.internal./repo.git'), false);
  assert.equal(isValidGitUrl('https://[2606:4700:4700::1111]/user/repo.git'), true);
});

test('withSafeGitProxy rejects CONNECT to private/rebound IPs at connection time', async () => {
  await withSafeGitProxy(
    async (proxyUrl) => {
      const parsed = new URL(proxyUrl);
      const response = await new Promise((resolve, reject) => {
        const socket = net.connect(Number(parsed.port), parsed.hostname, () => {
          socket.write(
            'CONNECT rebind.example.com:443 HTTP/1.1\r\nHost: rebind.example.com:443\r\n\r\n',
          );
        });
        let data = '';
        socket.on('data', (chunk) => {
          data += chunk.toString();
        });
        socket.on('end', () => resolve(data));
        socket.on('close', () => resolve(data));
        socket.on('error', reject);
      });
      assert.match(response, /^HTTP\/1\.1 403 Forbidden/);

      const badPortResp = await new Promise((resolve, reject) => {
        const socket = net.connect(Number(parsed.port), parsed.hostname, () => {
          socket.write('CONNECT github.com:99999 HTTP/1.1\r\nHost: github.com:99999\r\n\r\n');
        });
        let data = '';
        socket.on('data', (chunk) => {
          data += chunk.toString();
        });
        socket.on('end', () => resolve(data));
        socket.on('close', () => resolve(data));
        socket.on('error', reject);
      });
      assert.match(badPortResp, /^HTTP\/1\.1 400 Bad Request/);

      const zeroPortResp = await new Promise((resolve, reject) => {
        const socket = net.connect(Number(parsed.port), parsed.hostname, () => {
          socket.write('CONNECT github.com:0 HTTP/1.1\r\nHost: github.com:0\r\n\r\n');
        });
        let data = '';
        socket.on('data', (chunk) => {
          data += chunk.toString();
        });
        socket.on('end', () => resolve(data));
        socket.on('close', () => resolve(data));
        socket.on('error', reject);
      });
      assert.match(zeroPortResp, /^HTTP\/1\.1 400 Bad Request/);
    },
    async () => [{ address: '127.0.0.1' }],
  );

  const orderedIps = await resolveSafeTargetIps('dual.example.com', async () => [
    { address: '2606:4700:4700::1111' },
    { address: '140.82.121.4' },
  ]);
  assert.deepEqual(orderedIps, ['140.82.121.4', '2606:4700:4700::1111']);
  assert.equal(
    await resolveSafeTargetIp('dual.example.com', async () => [
      { address: '2606:4700:4700::1111' },
      { address: '140.82.121.4' },
    ]),
    '140.82.121.4',
  );
});

test('withSafeGitProxy blocks plain HTTP requests to private IPs', async () => {
  await withSafeGitProxy(
    async (proxyUrl) => {
      const parsed = new URL(proxyUrl);
      const statusCode = await new Promise((resolve, reject) => {
        const req = http.request(
          {
            host: parsed.hostname,
            port: Number(parsed.port),
            method: 'GET',
            path: 'http://rebind.example.com/info/refs',
          },
          (res) => {
            res.resume();
            resolve(res.statusCode);
          },
        );
        req.on('error', reject);
        req.end();
      });
      assert.equal(statusCode, 403);

      const zeroPortHttpStatus = await new Promise((resolve, reject) => {
        const req = http.request(
          {
            host: parsed.hostname,
            port: Number(parsed.port),
            method: 'GET',
            path: 'http://rebind.example.com:0/info/refs',
          },
          (res) => {
            res.resume();
            resolve(res.statusCode);
          },
        );
        req.on('error', reject);
        req.end();
      });
      assert.equal(zeroPortHttpStatus, 400);

      const relativeHttpStatus = await new Promise((resolve, reject) => {
        const req = http.request(
          {
            host: parsed.hostname,
            port: Number(parsed.port),
            method: 'GET',
            path: '/relative/path',
          },
          (res) => {
            res.resume();
            resolve(res.statusCode);
          },
        );
        req.on('error', reject);
        req.end();
      });
      assert.equal(relativeHttpStatus, 400);
    },
    async () => [{ address: '10.0.0.1' }],
  );
});

test('filterUpstreamHeaders strips hop-by-hop headers and sets upstream host', () => {
  const filtered = filterUpstreamHeaders(
    {
      host: '127.0.0.1:9999',
      'proxy-connection': 'keep-alive',
      connection: 'keep-alive',
      'transfer-encoding': 'chunked',
      'x-custom': 'yes',
    },
    'github.com',
  );
  assert.equal(filtered.host, 'github.com');
  assert.equal(filtered['proxy-connection'], undefined);
  assert.equal(filtered.connection, undefined);
  assert.equal(filtered['transfer-encoding'], undefined);
  assert.equal(filtered['x-custom'], 'yes');
});

test('connectWithIpFailover fails over to secondary IP when primary IP is unreachable', async () => {
  const closedServer = net.createServer();
  await new Promise((resolve) => closedServer.listen(0, '127.0.0.1', resolve));
  const deadPort = closedServer.address().port;
  await new Promise((resolve) => closedServer.close(resolve));

  const healthyUpstream = http.createServer((_req, res) => {
    res.writeHead(200, { 'content-type': 'text/plain' });
    res.end('failover-ok');
  });
  await new Promise((resolve) => healthyUpstream.listen(0, '127.0.0.1', resolve));
  const healthyPort = healthyUpstream.address().port;

  try {
    // Primary IP (::1) refuses connection on healthyPort; failover succeeds on 127.0.0.1
    const socket = await connectWithIpFailover(['::1', '127.0.0.1'], healthyPort, 2000);
    socket.destroy();

    // Rejects when all candidate IPs fail
    await assert.rejects(() => connectWithIpFailover(['::1', '127.0.0.1'], deadPort, 2000));
  } finally {
    await new Promise((resolve) => healthyUpstream.close(resolve));
  }
});

test('validateBuildConfig and validateEnvVars enforce safe commands, relative outputDir, and non-reserved env keys', () => {
  assert.deepEqual(
    validateBuildConfig({
      installCommand: '  npm ci  ',
      buildCommand: 'npm run build:prod',
      outputDir: 'apps/web/dist/',
    }),
    {
      installCommand: 'npm ci',
      buildCommand: 'npm run build:prod',
      outputDir: 'apps/web/dist',
    },
  );

  // Leading slash in raw outputDir is rejected as absolute path
  assert.throws(() => validateBuildConfig({ outputDir: '/etc/passwd' }), /safe relative path/);
  assert.throws(() => validateBuildConfig({ outputDir: '../dist' }), /safe relative path/);
  assert.throws(() => validateBuildConfig({ buildCommand: 'echo \x00' }), /invalid characters/);

  const validEnv = validateEnvVars([
    { key: 'VITE_API_URL', value: 'https://api.example.com' },
    { key: 'VITE_API_URL', value: 'https://v2.example.com' },
  ]);
  assert.deepEqual(validEnv, [{ key: 'VITE_API_URL', value: 'https://v2.example.com' }]);

  assert.throws(() => validateEnvVars([{ key: 'PATH', value: '/evil' }]), /reserved/);
  assert.throws(() => validateEnvVars([{ key: 'ENCRYPTION_KEY', value: 'x' }]), /reserved/);
  assert.throws(() => validateEnvVars([{ key: '123BAD', value: 'x' }]), /Invalid environment/);
  assert.equal(isDisallowedHost('postgres'), true);
});
