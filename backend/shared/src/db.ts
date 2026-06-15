import { Pool } from 'pg';
import { getDatabaseUrl, getEnvNumber } from './config.js';
import type { DeploymentStatus } from './types.js';

export interface EncryptedEnvVarRecord {
  key: string;
  encryptedValue: string;
}

export interface DeploymentRecord {
  id: string;
  repoUrl: string;
  deployedUrl: string;
  status: DeploymentStatus;
  installCommand: string | null;
  buildCommand: string | null;
  outputDir: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface DeploymentSummary extends DeploymentRecord {
  envKeys: string[];
}

export interface DeploymentDetail extends DeploymentRecord {
  envVars: EncryptedEnvVarRecord[];
}

export interface CreateDeploymentInput {
  id: string;
  repoUrl: string;
  deployedUrl: string;
  status: DeploymentStatus;
  installCommand?: string | null;
  buildCommand?: string | null;
  outputDir?: string | null;
  envVars?: EncryptedEnvVarRecord[];
}

export interface DeploymentStore {
  ensureSchema(): Promise<void>;
  createDeployment(input: CreateDeploymentInput): Promise<DeploymentSummary>;
  listDeployments(limit?: number): Promise<DeploymentSummary[]>;
  getDeploymentById(id: string): Promise<DeploymentDetail | null>;
  updateDeploymentStatus(id: string, status: DeploymentStatus): Promise<void>;
  deleteDeployment(id: string): Promise<boolean>;
  close(): Promise<void>;
}

const SCHEMA_SQL = `
CREATE TABLE IF NOT EXISTS deployments (
  id VARCHAR(16) PRIMARY KEY,
  repo_url TEXT NOT NULL,
  deployed_url TEXT NOT NULL,
  status VARCHAR(32) NOT NULL,
  install_command TEXT,
  build_command TEXT,
  output_dir TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS env_vars (
  id BIGSERIAL PRIMARY KEY,
  deployment_id VARCHAR(16) NOT NULL REFERENCES deployments(id) ON DELETE CASCADE,
  env_key VARCHAR(255) NOT NULL,
  encrypted_value TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (deployment_id, env_key)
);

CREATE INDEX IF NOT EXISTS idx_deployments_created_at ON deployments(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_env_vars_deployment_id ON env_vars(deployment_id);
`;

interface DeploymentRow {
  id: string;
  repo_url: string;
  deployed_url: string;
  status: string;
  install_command: string | null;
  build_command: string | null;
  output_dir: string | null;
  created_at: Date | string;
  updated_at: Date | string;
  env_keys?: string[] | null;
}

function toIsoString(value: Date | string): string {
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString();
}

function mapRow(row: DeploymentRow): DeploymentRecord {
  return {
    id: row.id,
    repoUrl: row.repo_url,
    deployedUrl: row.deployed_url,
    status: row.status as DeploymentStatus,
    installCommand: row.install_command,
    buildCommand: row.build_command,
    outputDir: row.output_dir,
    createdAt: toIsoString(row.created_at),
    updatedAt: toIsoString(row.updated_at),
  };
}

export interface DbPoolClientLike {
  query<T = Record<string, unknown>>(
    text: string,
    values?: unknown[],
  ): Promise<{ rows: T[]; rowCount: number | null }>;
  release(): void;
}

export interface DbPoolLike {
  query<T = Record<string, unknown>>(
    text: string,
    values?: unknown[],
  ): Promise<{ rows: T[]; rowCount: number | null }>;
  connect(): Promise<DbPoolClientLike>;
  end(): Promise<void>;
  on?(event: 'error', listener: (err: Error) => void): unknown;
}

/**
 * Creates a PostgreSQL-backed DeploymentStore using pg.Pool with automatic idempotent schema creation.
 */
export function createPgDeploymentStore(
  connectionString?: string,
  poolOverride?: DbPoolLike,
): DeploymentStore {
  const resolvedUrl = poolOverride ? 'override' : (connectionString ?? getDatabaseUrl());
  if (!resolvedUrl) {
    throw new Error('Missing DATABASE_URL environment variable');
  }

  const pool: DbPoolLike = poolOverride ?? new Pool({ connectionString: resolvedUrl });
  pool.on?.('error', (err) => {
    console.error('[Postgres] Unexpected idle client error:', err);
  });
  let schemaPromise: Promise<void> | null = null;

  const ensureSchema = async (): Promise<void> => {
    if (!schemaPromise) {
      schemaPromise = pool
        .query(SCHEMA_SQL)
        .then(() => undefined)
        .catch((err) => {
          schemaPromise = null;
          throw err;
        });
    }
    return schemaPromise;
  };

  return {
    ensureSchema,

    async createDeployment(input: CreateDeploymentInput): Promise<DeploymentSummary> {
      await ensureSchema();
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        const res = await client.query<DeploymentRow>(
          `INSERT INTO deployments (id, repo_url, deployed_url, status, install_command, build_command, output_dir)
           VALUES ($1, $2, $3, $4, $5, $6, $7)
           RETURNING *`,
          [
            input.id,
            input.repoUrl,
            input.deployedUrl,
            input.status,
            input.installCommand ?? null,
            input.buildCommand ?? null,
            input.outputDir ?? null,
          ],
        );

        const envVars = input.envVars ?? [];
        for (const item of envVars) {
          await client.query(
            `INSERT INTO env_vars (deployment_id, env_key, encrypted_value)
             VALUES ($1, $2, $3)
             ON CONFLICT (deployment_id, env_key)
             DO UPDATE SET encrypted_value = EXCLUDED.encrypted_value`,
            [input.id, item.key, item.encryptedValue],
          );
        }

        await client.query('COMMIT');
        const row = res.rows[0];
        if (!row) {
          throw new Error('Failed to insert deployment record');
        }
        return {
          ...mapRow(row),
          envKeys: envVars.map((e) => e.key),
        };
      } catch (err) {
        await client.query('ROLLBACK').catch(() => {});
        throw err;
      } finally {
        client.release();
      }
    },

    async listDeployments(limit?: number): Promise<DeploymentSummary[]> {
      await ensureSchema();
      const defaultLimit = getEnvNumber('DEPLOYMENTS_LIST_DEFAULT_LIMIT', 50);
      const maxLimit = getEnvNumber('DEPLOYMENTS_LIST_MAX_LIMIT', 200);
      const requested = limit ?? defaultLimit;
      const safeLimit = Math.max(1, Math.min(maxLimit, Math.floor(requested)));
      const res = await pool.query<DeploymentRow>(
        `SELECT d.*,
                COALESCE(
                  ARRAY_AGG(e.env_key ORDER BY e.env_key) FILTER (WHERE e.env_key IS NOT NULL),
                  '{}'
                ) AS env_keys
         FROM deployments d
         LEFT JOIN env_vars e ON e.deployment_id = d.id
         GROUP BY d.id
         ORDER BY d.created_at DESC
         LIMIT $1`,
        [safeLimit],
      );
      return res.rows.map((row) => ({
        ...mapRow(row),
        envKeys: Array.isArray(row.env_keys) ? row.env_keys : [],
      }));
    },

    async getDeploymentById(id: string): Promise<DeploymentDetail | null> {
      await ensureSchema();
      const res = await pool.query<DeploymentRow>(`SELECT * FROM deployments WHERE id = $1`, [id]);
      const row = res.rows[0];
      if (!row) return null;

      const envRes = await pool.query<{ env_key: string; encrypted_value: string }>(
        `SELECT env_key, encrypted_value FROM env_vars WHERE deployment_id = $1 ORDER BY env_key`,
        [id],
      );

      return {
        ...mapRow(row),
        envVars: envRes.rows.map((e) => ({
          key: e.env_key,
          encryptedValue: e.encrypted_value,
        })),
      };
    },

    async updateDeploymentStatus(id: string, status: DeploymentStatus): Promise<void> {
      await ensureSchema();
      await pool.query(`UPDATE deployments SET status = $2, updated_at = NOW() WHERE id = $1`, [
        id,
        status,
      ]);
    },

    async deleteDeployment(id: string): Promise<boolean> {
      await ensureSchema();
      const res = await pool.query(`DELETE FROM deployments WHERE id = $1`, [id]);
      return (res.rowCount ?? 0) > 0;
    },

    async close(): Promise<void> {
      await pool.end();
    },
  };
}
