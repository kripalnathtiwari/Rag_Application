# Production-Ready Standalone Hybrid RAG Platform

A standalone, multi-tenant, **Docker-free** SaaS Retrieval-Augmented Generation (RAG) backend built with native Node.js 22+, TypeScript, Express.js, Supabase PostgreSQL (`pgvector` + Full-Text Search + Row-Level Security), Reciprocal Rank Fusion (RRF), OpenAI Responses API & Embeddings (`text-embedding-3-small`), BullMQ + Upstash Redis (TCP), and Cloudflare R2.

## Architecture

- **API Service (`src/api.ts`)**: Express REST API with Helmet, strict CORS allowlist, rate limiting, Zod request validation, JWT auth, multi-tenant RBAC/course isolation, Prometheus/Grafana `/metrics`, `/health`, `/ready`, and OpenAPI Swagger docs (`/api/docs`).
- **Ingestion Worker (`src/worker.ts`)**: Independent native Node.js BullMQ worker process downloading files from Cloudflare R2, extracting and cleaning text (PDF, DOCX, TXT, Markdown, CSV), chunking with page-level tracking, generating batched OpenAI embeddings (with SHA-256 chunk caching & retry backoff), and persisting chunks + `tsvector` + `vector(1536)` to Supabase PostgreSQL.
- **Database (`migrations/`)**:
  - `001_initial_schema.sql`: `tenants`, `users`, `refresh_tokens`, `user_course_permissions`, `documents`, `document_chunks` (HNSW `vector_cosine_ops` + GIN `fts`), `conversations`, `messages`, `audit_logs`.
  - `002_rls_policies.sql`: Transaction-scoped Row-Level Security (`FORCE ROW LEVEL SECURITY`) with `app.current_tenant_id` and `app.current_user_id`.

## API Endpoints

- **Auth**: `POST /api/v1/auth/register`, `POST /api/v1/auth/login`, `POST /api/v1/auth/refresh`, `POST /api/v1/auth/logout`, `POST /api/v1/auth/users`
- **Documents**: `POST /api/v1/documents`, `GET /api/v1/documents`, `GET /api/v1/documents/:id`, `DELETE /api/v1/documents/:id`, `POST /api/v1/documents/:id/reprocess`
- **Ingestion**: `GET /api/v1/ingestion/:jobId`, `GET /api/v1/ingestion/:jobId/progress`
- **Search**: `POST /api/v1/search/semantic`, `POST /api/v1/search/keyword`, `POST /api/v1/search/hybrid`
- **RAG & Conversations**: `POST /api/v1/rag/chat` (supports `stream: true` SSE), `GET /api/v1/rag/conversations`, `GET /api/v1/rag/conversations/:id`, `PATCH /api/v1/rag/conversations/:id`, `DELETE /api/v1/rag/conversations/:id`
- **Health & Docs**: `GET /health`, `GET /ready`, `GET /metrics`, `GET /api/docs`, `GET /api/docs.json`

## Cloud Infrastructure Setup (Docker-Free)

1. **Supabase PostgreSQL**:
   - Create a Supabase project and enable the `vector` extension (`Database -> Extensions -> vector`).
   - Copy the **Connection String** (Transaction/Session Pooler or Direct Postgres URL) into `DATABASE_URL` and set `DB_SSL=true`.
2. **Upstash Redis (TCP)**:
   - Create an Upstash Redis database and copy the **Redis TCP URL** (`rediss://default:<password>@<endpoint>.upstash.io:6379`) into `REDIS_URL`.
   - Do **not** use the Upstash REST URL for BullMQ.
3. **Cloudflare R2**:
   - Create a **private** R2 bucket and S3 API token; set `R2_ACCOUNT_ID`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`, `R2_BUCKET`, and `R2_ENDPOINT`.
4. **OpenAI API**:
   - Set `OPENAI_API_KEY`, `OPENAI_CHAT_MODEL` (default `gpt-4.1-mini`), and `OPENAI_EMBEDDING_MODEL` (default `text-embedding-3-small`).

## Local Development (Windows PowerShell + VS Code)

1. Configure environment variables:
   ```powershell
   cd "c:\Users\ASUS\Desktop\Rag Project\backend"
   Copy-Item .env.example .env
   # Edit .env with your Supabase DATABASE_URL, Upstash REDIS_URL, OPENAI_API_KEY, JWT_SECRET, and R2 credentials
   ```
2. Install dependencies and run SQL migrations against Supabase:
   ```powershell
   npm install
   npm run migrate
   ```
3. Start the API and Worker as separate native Node.js processes in two VS Code PowerShell terminals:
   ```powershell
   # Terminal 1: API (development watch mode)
   npm run dev

   # Terminal 2: Background Ingestion Worker (development watch mode)
   npm run worker:dev
   ```
4. Production build & run locally without Docker:
   ```powershell
   npm run build
   # Terminal 1:
   npm run start
   # Terminal 2:
   npm run worker
   ```

## Testing & Verification

```powershell
npm run typecheck
npm run build
npm run test:unit
npm run test:security
npm run test:integration   # Uses configured Supabase DATABASE_URL and Upstash REDIS_URL (or TEST_DATABASE_URL / TEST_REDIS_URL)
```

### Performance Testing (k6)

```powershell
k6 run -e BASE_URL=http://localhost:3000 -e SCENARIO=sustained_retrieval scripts/k6-load-test.js
k6 run -e BASE_URL=http://localhost:3000 -e SCENARIO=chat_100 scripts/k6-load-test.js
k6 run -e BASE_URL=http://localhost:3000 -e SCENARIO=chat_500 scripts/k6-load-test.js
k6 run -e BASE_URL=http://localhost:3000 -e SCENARIO=ingest_100 scripts/k6-load-test.js
```

## Production Deployment on Railway (Native Node.js, No Docker)

Deploy two independent Railway services pointing to the `backend` directory:

1. **API Service** (`railway.api.json`):
   - **Build command**: `npm install && npm run build`
   - **Start command**: `npm run start`
   - **Healthcheck path**: `/health`
2. **Worker Service** (`railway.worker.json`):
   - **Build command**: `npm install && npm run build`
   - **Start command**: `npm run worker`
3. **Database Migrations**:
   - Never run destructive migrations against production without explicit approval and a backup.
   - Apply versioned migrations deliberately before or after verifying backups via:
     ```powershell
     npm run migrate:prod
     ```
4. **Observability, Graceful Shutdown & Backups**:
   - Structured Pino JSON logs redact credentials, auth headers, and document payloads.
   - Scrape `/metrics` with Prometheus/Grafana for HTTP, DB, OpenAI token/error, retrieval stage, and queue depth metrics.
   - Both `api` and `worker` handle `SIGINT`/`SIGTERM` to drain active HTTP requests, BullMQ jobs, Upstash Redis connections, and PostgreSQL pools cleanly.
   - Enable Supabase daily automated backups + Point-in-Time Recovery (PITR) and Cloudflare R2 object versioning for disaster recovery.
