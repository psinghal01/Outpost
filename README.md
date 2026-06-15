# Outpost

![Outpost Hero](docs/outpost-hero.jpg)

Outpost is a local-first, decentralized auto-deployment platform (similar to Vercel/Netlify) featuring a React operator console and deployments dashboard, a hardened repository uploader API, an asynchronous build worker pool, PostgreSQL deployment persistence with AES-256-GCM encrypted environment variables, and a wildcard subdomain request router.

The platform clones Git repositories (HTTP(S) and SSH with SSRF/DNS-rebinding protection), automatically detects package managers (`npm`, `pnpm`, `yarn`) or runs custom build commands, streams redacted build logs in real time, and serves compiled static assets or SPAs from S3-compatible object storage.

---

## High-Level Architecture

```mermaid
flowchart TD
    U[Developer] -->|Paste Git URL / Env Vars| FE[React Frontend]
    FE -->|POST /deploy & Dashboard API| US[API Service]
    FE -->|GET /status & /logs| US
    US -->|SSRF-Safe Git Clone| FS[Local Temp Disk]
    US -->|Upload Source output/id/| R2[(Cloudflare R2 / S3)]
    US -->|Persist Metadata & Encrypted Env| PG[(PostgreSQL)]
    US -->|Push Job ID & Status| REDIS[(Redis Queue & Logs)]

    subgraph Worker [Deploy Worker Pool]
        DS[Deploy Worker] -->|brPop build-queue| REDIS
        DS -->|Read Build Config & Decrypt Env| PG
        DS -->|Download Source| R2
        DS -->|Spawn install & build| SHELL[Sandboxed Subprocess]
        SHELL -->|Redacted stdout/stderr| DS
        DS -->|rPush logs & hSet status| REDIS
        DS -->|Upload dist/id/ artifacts| R2
    end

    subgraph Router [Request Handler]
        RH[Proxy Router] -->|GET wildcard subdomain| R2
        Client[End User] -->|Visit id.localhost:3001| RH
    end
```

---

## What This Repo Contains

- `frontend/` - React 19 console (`/`, `/deploy`, `/dashboard`) with `.env` upload, custom build settings, live log polling, and deployment management
- `backend/shared/` - Shared S3/R2 client, PostgreSQL store (`db.ts`), AES-256-GCM crypto (`crypto.ts`), Redis helpers, config, types, and utilities
- `backend/api/` - Express API server with SSRF/DNS-rebinding protection (`validation.ts`, `gitProxy.ts`), rate limiting, cloning, S3 source upload, and dashboard endpoints
- `backend/worker/` - Asynchronous queue worker with stale-job reaping, secret redaction, package manager detection, and artifact discovery/upload
- `backend/proxy/` - Wildcard subdomain proxy router with MIME mapping, `ETag`/`Last-Modified` (`304`), `HEAD`, and SPA `index.html` fallback
- `README.md` - This guide

---

## Core Flow (How Upload, Build & Serving Work)

1. **Submit Repository**: Paste a public HTTP(S) or SSH Git URL on `/deploy` (optionally setting `installCommand`, `buildCommand`, `outputDir`, and `envVars` or uploading a `.env` file).
2. **Validate & Reserve ID**: The API (`backend/api`) validates the URL, build config, and env keys (blocking reserved system/secret keys), verifies via DNS that the host does not resolve to private/internal IPs, encrypts `envVars` with AES-256-GCM (`ENCRYPTION_KEY`), and reserves a unique 8-char alphanumeric ID in Redis (`status` hash).
3. **SSRF-Safe Clone & Source Upload**:
   - HTTP(S) clones run through an ephemeral localhost proxy (`withSafeGitProxy`) that re-validates DNS at connect time and pins the TCP socket to public IPs.
   - `node_modules`, `.git`, and symlinks are excluded (`getAllFiles`).
   - All remaining source files are uploaded to S3/R2 under `output/<id>/...`, and the deployment record is saved in PostgreSQL (`deployments` + `env_vars` tables).
4. **Queue Build Job**: The API sets Redis status to `uploaded` and pushes `<id>` onto `build-queue`.
5. **Worker Execution & Live Logs**:
   - The worker (`backend/worker`) pops `<id>` via `brPop`, tracks a heartbeat in Redis `processing` hash, downloads `output/<id>/` to a temp workspace, and decrypts any stored `envVars` from PostgreSQL.
   - If `package.json` or custom commands exist, it detects `npm`/`pnpm`/`yarn` (from lockfiles or `packageManager`) and runs install + build inside a sandboxed environment (`buildSandboxedEnv` strips host secrets). Secret values are redacted (`[REDACTED]`) before streaming lines to Redis `logs:<id>`.
   - **Artifact Upload**:
     - If a build ran (or an output directory exists), `findDistFolder` locates `outputDir` / `CUSTOM_DIST_DIR` or standard build folders (`dist`, `build`, `build/client`, `out`, `.output/public`, `_site`, monorepo web/frontend/client dirs) and uploads them to `dist/<id>/...`.
     - For static sites (no `package.json` and no custom commands, or no build script/output), `copyStaticFiles` uploads public files to `dist/<id>/...` while filtering out dotfiles (except `.well-known`), `package.json`, lockfiles, `tsconfig*.json`, and Dockerfiles.
   - **Cleanup & Status**: The worker atomically marks Redis status `deployed` (unless already marked `failed`), updates PostgreSQL, cleans up local temp files and `output/<id>/` in S3, and sets a 24h TTL on `logs:<id>`.
6. **Subdomain Proxying**: Visiting `http://<id>.localhost:3001/` (or `?id=<id>` / `x-deployment-id` header) hits `backend/proxy`, which sanitizes the path, streams `dist/<id>/<path>` from S3/R2 with `MIME` + `Cache-Control` + `ETag` headers, and falls back to `dist/<id>/index.html` for SPA routes.

---

## Service Layout & Technology Stack

| Layer                   | Service Folder    | Technology / Packages                                        |
| ----------------------- | ----------------- | ------------------------------------------------------------ |
| **Frontend Console**    | `frontend/`       | React 19, React Router, Vite, Motion, Axios, TailwindCSS     |
| **Shared Core**         | `backend/shared/` | AWS SDK v3 (S3/R2), `pg`, `redis`, Node `crypto`, Config     |
| **API & Upload Server** | `backend/api/`    | Express 5, `simple-git`, `cors`, SSRF HTTP/CONNECT Proxy     |
| **Asynchronous Worker** | `backend/worker/` | Node Child Processes (`spawn`), Redis, PostgreSQL, AWS SDK   |
| **Request Proxy**       | `backend/proxy/`  | Express 5, AWS SDK v3                                        |
| **Datastore / Queues**  | Local / Cloud     | Redis (Queues, Status, Logs) + PostgreSQL (History, Secrets) |
| **Object Storage**      | Local / Cloud     | S3-Compatible Storage (Cloudflare R2 / AWS S3 / MinIO)       |

---

## Local Setup

### Prerequisites

- Docker & Docker Compose (or Node.js 22+, Redis, PostgreSQL, and S3/R2/MinIO)
- S3-compatible bucket (Cloudflare R2, AWS S3, or local MinIO)

---

### Option A: One-Command Startup (Docker Compose - Recommended)

1. Create a `.env` file at the root of `Outpost/` by copying `.env.example` and filling in your storage & encryption settings (`ACCESS`, `SECRET`, `ENDPOINT`, `BUCKET`, `ENCRYPTION_KEY`).

2. Start all services (Redis, PostgreSQL, API, Worker, Proxy, Frontend):
   ```bash
   docker compose up --build
   ```
   Services exposed on localhost:
   - **Frontend Console**: `http://localhost:5173`
   - **Upload & Dashboard API**: `http://localhost:3000`
   - **Request Proxy Router**: `http://localhost:3001`
   - **Redis**: `localhost:6379`
   - **PostgreSQL**: `localhost:5432`

---

### Option B: Manual Local Setup (Without Docker Compose)

1. Start Redis and PostgreSQL (e.g. via Docker):
   ```bash
   docker run -d --name outpost-redis -p 6379:6379 redis:7-alpine
   docker run -d --name outpost-postgres -p 5432:5432 -e POSTGRES_USER=outpost -e POSTGRES_PASSWORD=outpost -e POSTGRES_DB=outpost postgres:16-alpine
   ```
2. Copy `.env.example` to `.env` at the root of `Outpost/` and configure `ACCESS`, `SECRET`, `ENDPOINT`, `BUCKET`, `REDIS_URL`, `DATABASE_URL`, and `ENCRYPTION_KEY`.
3. Install dependencies, build `@outpost/shared` and all services, and start each backend service:
   ```bash
   npm install
   npm run build
   npm run start -w backend/api
   npm run start -w backend/worker
   npm run start -w backend/proxy
   ```
4. Launch the frontend dev server:
   ```bash
   npm run dev -w frontend
   ```
   Open `http://localhost:5173` in your browser.

---

## Development Scripts & Quality Tooling

Run from `Outpost/`:

```bash
# Build all workspaces and run all unit/component tests
npm test

# Typecheck all workspaces without emitting files
npm run typecheck

# Lint all frontend and backend workspaces
npm run lint

# Format all files with Prettier
npm run format

# Verify formatting without modifying files
npm run format:check

# Compile and build all workspaces
npm run build
```

---

## Operational Details

- **Redis Key Expiry**: Deployment logs in `logs:<id>` expire automatically after 24 hours (`LOGS_EXPIRY_SECONDS=86400`).
- **Stale Job Reaper**: Workers periodically reap stuck jobs in the `processing` hash older than `BUILD_TIMEOUT_MS + WORKER_STALE_GRACE_MS` and mark them `failed`.
- **Port Mapping**:
  - `http://localhost:3000` -> Upload & Dashboard API
  - `http://localhost:3001` -> Wildcard Subdomain Proxy Router
  - `http://localhost:5173` -> Developer Console UI
- **Wildcard Subdomains**: In production, configure Nginx/DNS to route `*.yourdomain.com` to port `3001` and set `DEPLOY_BASE_DOMAIN` / `VITE_DEPLOY_BASE_DOMAIN` accordingly. Locally, `http://<id>.localhost:3001/` works out of the box.
