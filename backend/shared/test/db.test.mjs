import test from 'node:test';
import assert from 'node:assert/strict';
import { createPgDeploymentStore } from '../dist/index.js';

function createMockPool() {
  const queries = [];
  let failOnInsertEnv = false;
  let closed = false;

  const client = {
    async query(sql, values = []) {
      queries.push({ sql, values, via: 'client' });
      if (failOnInsertEnv && sql.includes('INSERT INTO env_vars')) {
        throw new Error('env insert failed');
      }
      if (sql.includes('INSERT INTO deployments')) {
        return {
          rows: [
            {
              id: values[0],
              repo_url: values[1],
              deployed_url: values[2],
              status: values[3],
              install_command: values[4],
              build_command: values[5],
              output_dir: values[6],
              created_at: new Date('2026-01-01T00:00:00Z'),
              updated_at: new Date('2026-01-01T00:00:00Z'),
            },
          ],
          rowCount: 1,
        };
      }
      return { rows: [], rowCount: 0 };
    },
    release() {
      queries.push({ sql: 'RELEASE', values: [], via: 'client' });
    },
  };

  const pool = {
    async query(sql, values = []) {
      queries.push({ sql, values, via: 'pool' });
      if (sql.includes('FROM deployments d')) {
        return {
          rows: [
            {
              id: 'abcd1234',
              repo_url: 'https://github.com/user/app.git',
              deployed_url: 'http://abcd1234.localhost:3001/',
              status: 'deployed',
              install_command: null,
              build_command: null,
              output_dir: null,
              created_at: '2026-01-01T00:00:00Z',
              updated_at: '2026-01-01T00:01:00Z',
              env_keys: ['API_KEY'],
            },
          ],
          rowCount: 1,
        };
      }
      if (sql.includes('FROM deployments WHERE id = $1')) {
        if (values[0] === 'missing1') return { rows: [], rowCount: 0 };
        return {
          rows: [
            {
              id: values[0],
              repo_url: 'https://github.com/user/app.git',
              deployed_url: 'http://abcd1234.localhost:3001/',
              status: 'deployed',
              install_command: 'npm ci',
              build_command: 'npm run build',
              output_dir: 'dist',
              created_at: new Date('2026-01-01T00:00:00Z'),
              updated_at: new Date('2026-01-01T00:01:00Z'),
            },
          ],
          rowCount: 1,
        };
      }
      if (sql.includes('FROM env_vars WHERE deployment_id = $1')) {
        return {
          rows: [{ env_key: 'API_KEY', encrypted_value: 'v1:iv:tag:data' }],
          rowCount: 1,
        };
      }
      if (sql.startsWith('DELETE FROM deployments')) {
        return { rows: [], rowCount: values[0] === 'abcd1234' ? 1 : 0 };
      }
      return { rows: [], rowCount: 0 };
    },
    async connect() {
      return client;
    },
    async end() {
      closed = true;
    },
    on() {},
  };

  return {
    pool,
    queries,
    setFailOnInsertEnv: (val) => {
      failOnInsertEnv = val;
    },
    isClosed: () => closed,
  };
}

test('createPgDeploymentStore throws when DATABASE_URL is missing', () => {
  const prev = process.env.DATABASE_URL;
  delete process.env.DATABASE_URL;
  try {
    assert.throws(() => createPgDeploymentStore(), /Missing DATABASE_URL/);
  } finally {
    if (prev !== undefined) process.env.DATABASE_URL = prev;
  }
});

test('createPgDeploymentStore CRUD, transaction rollback, and limit clamping work', async () => {
  const mock = createMockPool();
  const store = createPgDeploymentStore(undefined, mock.pool);

  const created = await store.createDeployment({
    id: 'abcd1234',
    repoUrl: 'https://github.com/user/app.git',
    deployedUrl: 'http://abcd1234.localhost:3001/',
    status: 'uploaded',
    envVars: [{ key: 'API_KEY', encryptedValue: 'v1:iv:tag:data' }],
  });
  assert.equal(created.id, 'abcd1234');
  assert.deepEqual(created.envKeys, ['API_KEY']);
  assert.ok(mock.queries.some((q) => q.sql === 'COMMIT'));

  // Rollback on env_vars error
  mock.setFailOnInsertEnv(true);
  await assert.rejects(
    () =>
      store.createDeployment({
        id: 'fail1234',
        repoUrl: 'https://github.com/user/app.git',
        deployedUrl: 'http://fail1234.localhost:3001/',
        status: 'uploaded',
        envVars: [{ key: 'API_KEY', encryptedValue: 'v1:iv:tag:data' }],
      }),
    /env insert failed/,
  );
  assert.ok(mock.queries.some((q) => q.sql === 'ROLLBACK'));
  mock.setFailOnInsertEnv(false);

  // List clamps limit to [1, maxLimit]
  const list = await store.listDeployments(9999);
  assert.equal(list.length, 1);
  assert.deepEqual(list[0].envKeys, ['API_KEY']);
  const listQuery = mock.queries.find((q) => q.sql.includes('FROM deployments d'));
  assert.equal(listQuery.values[0], 200);

  // Get by ID (found and missing)
  const detail = await store.getDeploymentById('abcd1234');
  assert.equal(detail?.envVars[0]?.encryptedValue, 'v1:iv:tag:data');
  assert.equal(await store.getDeploymentById('missing1'), null);

  // Update status and delete
  await store.updateDeploymentStatus('abcd1234', 'failed');
  assert.equal(await store.deleteDeployment('abcd1234'), true);
  assert.equal(await store.deleteDeployment('missing1'), false);

  await store.close();
  assert.equal(mock.isClosed(), true);
});
