import test from 'node:test';
import assert from 'node:assert/strict';
import { extractDeploymentId, sanitizeRequestPath } from '../dist/routing.js';

test('extractDeploymentId extracts subdomain only from configured baseDomain or query/header', () => {
  assert.equal(
    extractDeploymentId(
      { hostname: 'abcd1234.localhost', query: {}, headers: {} },
      'localhost:3001',
    ),
    'abcd1234',
  );

  assert.equal(
    extractDeploymentId(
      { hostname: 'abcd1234.outpost.dev', query: {}, headers: {} },
      'outpost.dev',
    ),
    'abcd1234',
  );

  // External domain or multi-level subdomain should NOT be extracted as deployment ID
  assert.equal(
    extractDeploymentId({ hostname: 'abcd1234.evil.com', query: {}, headers: {} }, 'outpost.dev'),
    '',
  );
  assert.equal(
    extractDeploymentId(
      { hostname: 'foo.abcd1234.outpost.dev', query: {}, headers: {} },
      'outpost.dev',
    ),
    '',
  );

  // Query and header fallbacks
  assert.equal(
    extractDeploymentId(
      { hostname: '127.0.0.1', query: { id: 'abcd1234' }, headers: {} },
      'localhost:3001',
    ),
    'abcd1234',
  );
  assert.equal(
    extractDeploymentId(
      { hostname: 'localhost', query: {}, headers: { 'x-deployment-id': 'abcd1234' } },
      'localhost:3001',
    ),
    'abcd1234',
  );
  assert.equal(
    extractDeploymentId({ hostname: 'abcd1234.example.com', query: {}, headers: {} }, '[::1]:3001'),
    '',
  );
  assert.equal(
    extractDeploymentId(
      { hostname: '[::1]', query: { id: 'abcd1234' }, headers: {} },
      'localhost:3001',
    ),
    'abcd1234',
  );
});

test('sanitizeRequestPath decodes URI, normalizes root, and blocks traversal/malformed paths', () => {
  assert.equal(sanitizeRequestPath('/'), 'index.html');
  assert.equal(sanitizeRequestPath('/assets/'), 'assets/index.html');
  assert.equal(sanitizeRequestPath('/assets/app.js'), 'assets/app.js');
  assert.equal(sanitizeRequestPath('/assets/my%20file.js'), 'assets/my file.js');
  assert.equal(sanitizeRequestPath('/foo..bar.js'), 'foo..bar.js');

  assert.equal(sanitizeRequestPath(''), null);
  assert.equal(sanitizeRequestPath('   '), null);
  assert.equal(sanitizeRequestPath('/../etc/passwd'), null);
  assert.equal(sanitizeRequestPath('/%2e%2e/etc/passwd'), null);
  assert.equal(sanitizeRequestPath('/%E0%A4%A'), null);
  assert.equal(sanitizeRequestPath('/file%00.js'), null);
  assert.equal(sanitizeRequestPath('/a\\b.js'), null);
});
