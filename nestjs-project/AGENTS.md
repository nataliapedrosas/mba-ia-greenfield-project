# AGENTS.md

## Environment Startup Verification

**Default behavior:** starting the environment means starting **only infrastructure services** (database, mail, etc.) — **never** start the NestJS application server unless the user explicitly asks to run/serve the project (e.g., "rode o projeto", "suba o servidor", "run the app").

`docker compose up -d` starts every service: the video worker (`nestjs-worker`) starts processing by itself, while the `nestjs-api` container stays idle until the API is started with `npm run start:dev`.

After starting infrastructure, always confirm the containers are up before proceeding:

```bash
docker compose ps   # all services must show status "running"
```

Then verify each infrastructure service is actually ready to accept connections — not just running:

- **PostgreSQL:** `docker compose exec db pg_isready -U streamtube` — expect `accepting connections`
- **Redis:** `docker compose exec redis redis-cli ping` — expect `PONG`
- **MinIO:** `docker compose exec minio curl -f http://localhost:9000/minio/health/live` — expect exit code 0
- **Video worker:** `docker compose logs nestjs-worker` — expect `Connected to Redis (queue "video-processing")`; this can take a few minutes while the container already shows `running`

Only start the NestJS dev server (`npm run start:dev`) when the user **explicitly** asks to run the application — never as part of "start the environment".

## Development Environment

This project runs inside Docker. Always use the container for development:

```bash
# Start containers (the worker starts by itself; the API does not)
docker compose up -d

# Install dependencies (first time only)
docker compose exec nestjs-api npm install

# Run the dev server (watch mode)
docker compose exec nestjs-api npm run start:dev
```

`.env` (see `.env.example`) must define `STORAGE_ACCESS_KEY` and `STORAGE_SECRET_KEY`, and the database needs `npm run migration:run`.

Services:
- `nestjs-api` — NestJS API, port `3000`
- `nestjs-worker` — video worker (`npm run start:worker:dev`), no published port
- `db` — PostgreSQL 17, port `5432`, database `streamtube`, user/password `streamtube`
- `mailpit` — development SMTP, ports `1025` (SMTP) and `8025` (web UI)
- `redis` — Redis 8, job queue, no published port
- `minio` — S3-compatible object storage, port `9000`

All verification and teardown commands run on the **host machine**:

```bash
# Verify NestJS is running (expect 200 + "Hello World!")
curl http://localhost:3000

# Verify PostgreSQL is ready (runs inside the db container)
docker compose exec db pg_isready -U streamtube

# Verify Redis and MinIO are ready
docker compose exec redis redis-cli ping
docker compose exec minio curl -f http://localhost:9000/minio/health/live

# Check container logs
docker compose logs nestjs-api
docker compose logs nestjs-worker
docker compose logs db

# Tear down the entire environment
docker compose down
```

## Commands

**Strict rule:** every `npm`, `npx`, `node`, `tsc`, and test command runs **inside the container**, never on the host. Running on the host causes env-var divergence (`DB_HOST` resolves to `localhost` instead of the Compose service), uses a different Node version, and produces results that do not reflect what runs in CI/prod.

### Container-only commands (always prefix with `docker compose exec nestjs-api`)

```bash
npm run start:dev                        # Dev server with hot-reload
npm run build                            # Compile to dist/
npm run start:prod                       # Run compiled build
npm run start:worker:dev                 # Worker via ts-node (the nestjs-worker service already runs it)
npm run start:worker                     # Compiled worker (dist/worker, after build)

npm test                                 # Unit and integration tests
npm run test:watch                       # Unit and integration tests in watch mode
npm run test:cov                         # Coverage report
npm run test:e2e                         # End-to-end tests (always with --runInBand)

npx tsc --noEmit                         # Type-check (required before declaring a task done)
npm run lint                             # ESLint with auto-fix
npm run format                           # Prettier formatting
```

The worker has no watch mode: after changing code it uses, run `docker compose restart nestjs-worker` on the host. Running `start:worker*` inside `nestjs-api` adds a second consumer of the queue.

### Host-only commands (Docker / connectivity probes)

```bash
docker compose ps
docker compose logs nestjs-api
docker compose logs nestjs-worker
docker compose restart nestjs-worker
docker compose exec db pg_isready -U streamtube
docker compose exec redis redis-cli ping
docker compose exec minio curl -f http://localhost:9000/minio/health/live
curl http://localhost:3000
```

### Test execution

Integration and e2e suites share a single test database. They **must** be run with `--runInBand`:

```bash
docker compose exec nestjs-api npm test -- --runInBand
docker compose exec nestjs-api npm run test:e2e   # already configured
```

Parallel execution causes FK violations, deadlocks, and cross-suite contamination because suites truncate or seed shared tables concurrently.

During active development, run only the tests related to the file being changed (`npm test -- path/to/file.spec.ts`). Before declaring a task done, run the full suite — see the global `AGENTS.md` → "Definition of Done (Technical)".

## Long-running Processes

Commands that never exit (dev server, watch modes) must be run in the background using command execution — otherwise the agent blocks indefinitely waiting for the process to return.

This applies to: `start:dev`, `start:prod`, `start:worker`, `start:worker:dev`, `test:watch`, and any other persistent process.

## Test Type Selection

Choose the suffix by what the test really does, not by where the code under test lives. The suffix is a contract that drives Jest config (`testRegex`, parallelism), CI steps, and reader expectations.

| Suffix                  | Purpose                                                              | DB / external I/O | Location                     |
|-------------------------|----------------------------------------------------------------------|-------------------|------------------------------|
| `*.spec.ts`             | **Unit** — pure logic, all collaborators mocked                      | Forbidden         | Next to the source file      |
| `*.integration-spec.ts` | **Integration** — exercises real DB, real repositories, real modules | Required          | Next to the source file      |
| `*.e2e-spec.ts`         | **End-to-end** — full HTTP cycle via `supertest`                     | Required          | `nestjs-project/test/`       |

A test that constructs a `TypeOrmModule.forRoot`, opens a connection, or hits the `db` service **must** be `*.integration-spec.ts`, never `*.spec.ts`. A test that boots the full Nest application and makes HTTP calls **must** be `*.e2e-spec.ts`.

Conventions for **how to write** each kind of test (mocking patterns, AAA structure, override strategies for global guards, etc.) live in `.claude/rules/nestjs-testing.md`; read this file before creating or editing a test file.

## Regras do projeto (leitura obrigatória)

Antes de criar ou editar arquivos que correspondam aos padrões abaixo, leia o arquivo de regra indicado.

| Padrão de arquivos | Arquivo de regra a ler antes de criar ou editar esses arquivos |
|---|---|
| `nestjs-project/src/auth/**` | `.claude/rules/auth-jwt.md` |
| `nestjs-project/src/**/*.ts` | `.claude/rules/nestjs-common-conventions.md` |
| `nestjs-project/**/*.controller.ts` | `.claude/rules/nestjs-controllers.md` |
| `nestjs-project/**/*.dto.ts` | `.claude/rules/nestjs-dtos.md` |
| `nestjs-project/**/*.entity.ts` | `.claude/rules/nestjs-entities.md` |
| `nestjs-project/**/*.controller.ts`<br>`nestjs-project/**/*.guard.ts`<br>`nestjs-project/**/*.interceptor.ts`<br>`nestjs-project/**/*.pipe.ts`<br>`nestjs-project/**/*.filter.ts` | `.claude/rules/nestjs-layer-separation.md` |
| `nestjs-project/src/**/*.module.ts` | `.claude/rules/nestjs-modules.md` |
| `nestjs-project/**/*.service.ts` | `.claude/rules/nestjs-services.md` |
| `nestjs-project/**/*.spec.ts`<br>`nestjs-project/**/*.integration-spec.ts`<br>`nestjs-project/**/*.e2e-spec.ts`<br>`nestjs-project/test/**` | `.claude/rules/nestjs-testing.md` |
| `nestjs-project/**/migrations/**`<br>`nestjs-project/**/*data-source.ts` | `.claude/rules/typeorm-migrations.md` |
| `nestjs-project/src/**/*.service.ts`<br>`nestjs-project/src/**/*.repository.ts` | `.claude/rules/typeorm-queries.md` |
| `nestjs-project/src/**/*.ts`<br>`nestjs-project/test/**/*.ts` | `.claude/rules/typescript-strict.md` |

## Jest Configuration

These settings are required in `package.json` (jest config) and `test/jest-e2e.json` for the project's tests to work correctly:

- `setupFiles`: `dotenv/config`, then `test/setup-env.ts` (in tests it points `STORAGE_PUBLIC_ENDPOINT` to `minio:9000` and sets `QUEUE_PREFIX=bull-test`, so the Compose worker does not consume test jobs). Without `dotenv/config`, `.env` is not loaded inside the Jest process. `DB_HOST`, `JWT_SECRET`, etc. fall back to undefined or to the host's `localhost`, breaking container-to-container DNS.
- `testRegex: '.*\\.(spec|integration-spec)\\.ts$'` — covers both unit (`*.spec.ts`) and integration (`*.integration-spec.ts`) suffixes.

Do not add new test-file suffixes; if a new test type is needed, update the regex deliberately.

## Environment File Conventions

`.env` is parsed by both Docker Compose and `dotenv` — values containing shell-special characters (`<`, `>`, `|`, `&`, spaces) **must be quoted** or rewritten:

```dotenv
# Wrong — the unquoted angle brackets are shell redirection syntax and break parsing
MAIL_FROM=StreamTube <noreply@streamtube.local>

# Right — quote the value
MAIL_FROM="StreamTube <noreply@streamtube.local>"
```

Whenever possible, prefer storing only the bare address in `.env` and composing display names in code (e.g., in `mail.config.ts`) so the file stays shell-safe.

## Build Assets

`tsc` (and therefore `nest build`) only emits compiled `.ts` files to `dist/`. Any non-TypeScript runtime asset — Handlebars templates (`.hbs`), JSON fixtures, static config files, etc. — must be declared in `nest-cli.json` under `compilerOptions.assets` (with `watchAssets: true` for dev). Without that, the file exists in `src/` but is missing in `dist/` and runtime fails only after build.

## Architecture

NestJS with standard module structure. Source lives in `src/`, compiled output in `dist/`.

- Each domain feature gets its own module (e.g., `UsersModule`, `VideosModule`) registered in `AppModule`
- Controllers handle HTTP routing; Services hold business logic; both are scoped to their module
- There are two entry points: `src/main.ts` (API, `AppModule`) and `src/worker.ts` (video worker, `WorkerModule`)

## Videos Module (Phase 03)

Video upload, processing and delivery. The video bytes of uploads, streaming and downloads never go through the API: the client talks to the object storage with presigned URLs.

### Modules and folders

| Path | Responsibility |
|---|---|
| `src/videos/` | `VideosModule`: `Video` entity, routes, access rules and status changes made by the API. Also holds `VideoQueueModule` (`video-queue.*`), the queue producer |
| `src/storage/` | `StorageModule`: S3 operations, presigned URLs, time limits and storage errors |
| `src/video-processing/` | `MediaService` (`ffprobe`/`ffmpeg`) and `VideoProcessor` (queue consumer). No module of its own: both are providers of `WorkerModule` |
| `src/worker.ts`, `src/worker.module.ts` | Worker entry point, an application context without HTTP |

### Routes

`{id}` is the 11-character public ID, not the internal UUID. "Required" is a Bearer access token; "Optional" (`@OptionalAuth()`) accepts anonymous calls, but an invalid token still gets 401. The controller allows 100 requests per 60s, instead of the global 10.

| Method | Path | Auth | Success | Purpose |
|---|---|---|---|---|
| POST | `/videos` | Required | 201 | Create the draft and open the multipart upload |
| GET | `/videos/{id}` | Optional | 200 | Get the video resource |
| GET | `/videos/{id}/stream` | Optional | 200 | Get a presigned URL to stream the original |
| GET | `/videos/{id}/download` | Optional | 200 | Get a presigned URL to download the original |
| POST | `/videos/{id}/upload/part-urls` | Required | 200 | Get presigned URLs for upload parts |
| GET | `/videos/{id}/upload/parts` | Required | 200 | List the parts already stored, to resume |
| POST | `/videos/{id}/upload/complete` | Required | 202 | Complete the upload and queue the processing |
| POST | `/videos/{id}/reprocess` | Required | 202 | Queue a failed video again |
| DELETE | `/videos/{id}/upload` | Required | 204 | Cancel a draft upload and remove the video |

### Upload flow

1. `POST /videos` with `title`, `mimeType` and `sizeBytes` opens the multipart upload and creates the `draft`. The response has `id`, `partSize` and `partCount`.
2. `POST .../upload/part-urls` signs the requested part numbers.
3. The client `PUT`s each part straight to the storage and keeps the returned `ETag`. To resume, `GET .../upload/parts` lists what is already there.
4. `POST .../upload/complete` with the `parts` (`partNumber`, `etag`) completes the multipart, checks the object size against `sizeBytes` and, under a row lock, sets `processing` and enqueues the job before the commit.

On a video that is no longer a draft, `complete` answers 202 with the current status and queues nothing.

### Status cycle

| From → To | When |
|---|---|
| (new) → `draft` | `POST /videos` |
| `draft` → `processing` | `upload/complete` succeeds |
| `draft` → `error` | `upload/complete` finds a size different from the declared one or above the maximum: the object is deleted, the answer is 422 and `failure_code` is `UPLOAD_SIZE_MISMATCH` |
| `processing` → `ready` | The worker finishes |
| `processing` → `error` | Invalid or unsupported file (`INVALID_MEDIA`, `UNSUPPORTED_MEDIA_FORMAT`, no retry), or all attempts failed (`PROCESSING_RETRIES_EXHAUSTED`) |
| `error` → `processing` | `reprocess`, only when `failure_code` is not permanent (`PERMANENT_FAILURE_CODES`) and the original still exists; otherwise 422 `VIDEO_NOT_REPROCESSABLE`. 409 `VIDEO_JOB_LOCKED` if the previous job is still locked |
| `draft` → removed | `DELETE .../upload` |

### Queue and worker

- Queue `video-processing`, job `process-video`, payload `{ videoId }`, `jobId` = video UUID. 3 attempts with exponential backoff; completed jobs are removed, failed ones stay until a reprocess replaces them (`src/videos/video-queue.constants.ts`).
- The worker only acts on a video in `processing`. It downloads the original to a temporary directory, probes it, checks container and codecs, generates a JPEG thumbnail and uploads it.
- On success it writes `status`, `size_bytes`, `duration`, `width`, `height`, `video_codec`, `audio_codec` and `container`, and clears `failure_code` and `failure_message`.

### Storage

| Bucket (default) | Object key |
|---|---|
| `video-originals` | `videos/{videoId}/source` |
| `video-thumbnails` | `videos/{videoId}/thumbnail.jpg` |

- `{videoId}` is the internal UUID. API and worker operate through `STORAGE_ENDPOINT` (`http://minio:9000`); URLs are signed with `STORAGE_PUBLIC_ENDPOINT` (`http://localhost:9000`), which the client must reach. The host is part of the signature, so a URL cannot be rewritten.
- URL validity: upload parts, thumbnail and download 1h; stream 6h (`src/videos/videos.constants.ts`).
- Stream and download return `{ url, expiresAt }` for the original file (there is no transcoding). The download URL makes the storage answer it as an attachment named after the title.

### Access rules

| Caller | `GET /videos/{id}` | `stream` / `download` | Upload routes and `reprocess` |
|---|---|---|---|
| Owner (of the channel) | Any status; `failureCode` while in `error` | Only `ready` | Allowed, subject to status |
| Other user | Only `ready` | Only `ready` | 404 |
| Anonymous | Only `ready` | Only `ready` | 401 |

A video the caller may not see answers 404 `VIDEO_NOT_FOUND`, the same as an unknown ID. Media fields and the thumbnail URL are `null` unless the video is `ready`.

### 503 errors

- `VIDEO_QUEUE_UNAVAILABLE` (`upload/complete`, `reprocess`): Redis could not be reached or did not answer within 5s. The database change is rolled back. After a `complete`, the object may already be assembled: calling `complete` again recovers it.
- `STORAGE_UNAVAILABLE` (`POST /videos`, `part-urls`, `parts`, `complete`, `reprocess`, `DELETE`): timeout, connection failure or 5xx from the storage (`src/storage/storage.constants.ts`). The video status is unchanged and `POST /videos` creates none. Repeating the call is safe.
- Reading the video, `stream` and `download` only sign URLs, without calling the storage.

### Limits and formats

- Declared MIME type `video/mp4` or `video/webm`; up to 10,000,000,000 bytes, in parts of 100 MiB (at most 96); title up to 100 characters (`src/videos/videos.constants.ts`).
- Accepted by the worker: MP4 with H.264 and AAC, or WebM with VP8/VP9/AV1 and Opus/Vorbis, with or without audio (`src/video-processing/media.constants.ts`, which also has the process time limits).

### Known limitations

Recorded in [progress.md](../docs/phases/phase-03-videos/progress.md):

- MKV passes as WebM and MOV as MP4 when their codecs are accepted.
- A video can stay stuck in `processing` (for example, the database is down when the worker records the failure, or a queue command is applied after the 503). Nothing reconciles it and `reprocess` only accepts `error`.
- A worker killed in the middle of a job leaves its temporary directory in `/tmp`.
- `width`/`height` ignore non-square pixels.
- The API does not check that the original exists before signing `stream`/`download`.
- The thumbnail URL exposes the internal UUID.
- Files near the maximum size were not processed; time limits are estimates. With a silent storage, `complete` holds the row lock and a database connection for up to 120s.
- Not tested against a real S3. There, a `complete` repeated while one longer than 120s is still running may get an undue 410 `UPLOAD_EXPIRED`.

## Code Conventions

- **TypeScript:** `nodenext` module resolution, `ES2023` target, `strictNullChecks` on, `noImplicitAny` off
- **Decorators:** `emitDecoratorMetadata` + `experimentalDecorators` enabled — required for NestJS DI
- **Prettier:** single quotes, trailing commas everywhere
- **ESLint:** `no-explicit-any` allowed; `no-floating-promises` and `no-unsafe-argument` are warnings

## REST Conventions

This is a RESTful API. All endpoints must follow standard REST conventions — correct HTTP methods, proper status codes, plural resource nouns, and consistent URL structure. Details are enforced via rules on controller files.
