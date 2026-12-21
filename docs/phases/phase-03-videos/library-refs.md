---
libs:
  "@nestjs/bullmq":
    version: "11.0.5"
    context7_id: "/nestjs/docs.nestjs.com"
    fetched_at: "2026-12-20"
  bullmq:
    version: "6.9.0"
    context7_id: "/taskforcesh/bullmq"
    fetched_at: "2026-12-20"
  ioredis:
    version: "6.1.1"
    context7_id: "/redis/ioredis"
    fetched_at: "2026-12-20"
  "@aws-sdk/client-s3":
    version: "3.1194.0"
    context7_id: "/aws/aws-sdk-js-v3"
    fetched_at: "2026-12-20"
  "@aws-sdk/s3-request-presigner":
    version: "3.1194.0"
    context7_id: "/aws/aws-sdk-js-v3"
    fetched_at: "2026-12-20"
sources_mtime:
  docs/decisions/technical-decisions-phase-03-videos.md: "2026-12-20T20:55:38-04:00"
---

# phase-03-videos — Library References

Distilled docs for libraries decided in this slice. None is installed yet.

**About versions:** Context7 supplied the API docs, from each repository's current branch, not pinned to the versions below. The version numbers were checked in the npm registry (`npm view`) on 2026-12-20. Install the listed versions explicitly: `@nestjs/bullmq` has a newer major (12.0.2) and `ioredis` a newer release (6.2.0).

## @nestjs/bullmq

`11.0.5`. Peer ranges: `@nestjs/common` and `@nestjs/core` `^10 || ^11`; `bullmq` `^3 || ^4 || ^5 || ^6`.

**Why this version:** 11.0.5 is the version recorded in TD-01, on the same major as the project's NestJS 11. Peer dependencies do not force it: 12.0.2 accepts `@nestjs/common` and `@nestjs/core` `^10 || ^11 || ^12` and `bullmq` `^3` to `^6` (`npm view`, 2026-12-20). One verified difference is that 12.0.2 is published as ES module (`"type": "module"`), and this project's `package.json` does not declare that type. Whether 12.0.2 works with this project's build and Jest setup was not tested.

```typescript
BullModule.forRootAsync({
  inject: [queueConfig.KEY],
  useFactory: (cfg: ConfigType<typeof queueConfig>) => ({
    connection: { host: cfg.host, port: cfg.port }, // host = Compose service name
  }),
});
BullModule.registerQueue({ name: 'video-processing' });
```

- Producer: `constructor(@InjectQueue('video-processing') private queue: Queue)`.
- Consumer: `@Processor('video-processing')` class extending `WorkerHost`, implementing `process(job)`; events via `@OnWorkerEvent('failed')`.

## bullmq

`6.9.0`. Node `>=14.18.0`. `ioredis` (`>=5.0.0`) and `redis` (`>=5.0.0`) are optional peers: install `ioredis` explicitly.

**Why this version:** `@nestjs/bullmq` 11.0.5 lists `bullmq` 6.0.9 in its `devDependencies`, so the integration is developed against major 6 (`npm view`, 2026-12-20). Recorded in TD-01 (Revisions).

- `add` with a `jobId` that still exists in the queue is ignored. Removed jobs do not count as duplicates.
- Reprocess (TD-07): `const job = await queue.getJob(videoId); await job?.remove();` then `queue.add(name, data, { jobId: videoId })`.
- Retry: `{ attempts: 3, backoff: { type: 'exponential', delay, jitter: 0.5 } }`.
- Permanent failure (invalid media): throw `UnrecoverableError`, which skips the remaining attempts.
- Redis must run with `maxmemory-policy noeviction`.

**v5 to v6:** the migration guide lists no change to the APIs above. It removes `repeat` jobs and `debounce` (use Job Schedulers and deduplication) and makes `queue.resume()` asynchronous; this phase uses none of them. In the published 6.9.0 package, `UnrecoverableError`, `getJob`, `remove` and the `jitter` option are present.

`WorkerHost` and `@OnWorkerEvent` come from `@nestjs/bullmq`, which accepts `bullmq` 6 as a peer.

## ioredis

`6.1.1`, the version in `bullmq` 6.9.0 `devDependencies`. Node `>=20`.

- BullMQ loads it with `require` when `connection` receives options such as `{ host, port }`; no client needs to be created by the application.
- 6.x uses the RESP3 protocol by default (`protocol: 2` keeps the v5 behavior). It supports Redis 6.2 and newer; this phase uses 8.2.7.

## @aws-sdk/client-s3

`3.1194.0`. Node `>=20`.

```typescript
new S3Client({ endpoint, region, forcePathStyle: true, credentials }); // path style for MinIO
```

- Commands used: `CreateMultipartUpload`, `UploadPart`, `ListParts`, `CompleteMultipartUpload`, `AbortMultipartUpload`, `HeadObject`, `GetObject`, `DeleteObject`.
- `ListParts` returns part numbers, ETags, sizes and dates. It is paginated (up to 1000 parts per call; this phase has about 96).
- `requestChecksumCalculation` and `responseChecksumValidation` default to `WHEN_SUPPORTED`. For presigned part uploads against MinIO, set `WHEN_REQUIRED` and prove it with an integration test.

## @aws-sdk/s3-request-presigner

`3.1194.0`. Node `>=20`.

```typescript
const url = await getSignedUrl(publicClient, new UploadPartCommand(input), { expiresIn: 3600 });
```

- `expiresIn` defaults to 900 seconds; part URLs use 3600 (TD-02).
- Sign with a client configured with the public endpoint (TD-03): the host is part of the signature.
- Download: `GetObjectCommand` with `ResponseContentDisposition: 'attachment; ...'` (TD-06).

## Container images (not npm libs)

As recorded in TD-01 and TD-03, not re-checked here: `redis:8.2.7-alpine`; `bitnamilegacy/minio:2025.7.23-debian-12-r5` (pinned by digest in TD-03; fallback `rustfs/rustfs:1.1.0`).

FFmpeg/ffprobe (TD-04): installed in the worker image with the package manager of its Debian base image (backend image `node:25.6.0-slim`). The exact version is not pinned; record the installed one at build time with `ffmpeg -version`.
