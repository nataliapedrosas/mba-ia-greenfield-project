import { INestApplication, ValidationPipe } from '@nestjs/common';
import type { ConfigType } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import { ThrottlerStorage, ThrottlerStorageService } from '@nestjs/throttler';
import { Queue } from 'bullmq';
import request from 'supertest';
import { App } from 'supertest/types';
import { DataSource, Repository } from 'typeorm';
import { AppModule } from '../src/app.module';
import { AuthService } from '../src/auth/auth.service';
import { DomainExceptionFilter } from '../src/common/filters/domain-exception.filter';
import { ValidationExceptionFilter } from '../src/common/filters/validation-exception.filter';
import storageConfig from '../src/config/storage.config';
import { MailService } from '../src/mail/mail.service';
import {
  DEFAULT_STORAGE_TIMEOUTS,
  STORAGE_TIMEOUTS,
} from '../src/storage/storage.constants';
import { StorageService } from '../src/storage/storage.service';
import type { StorageTimeouts } from '../src/storage/storage.types';
import { cleanAllTables } from '../src/test/create-test-data-source';
import { putPresignedPart } from '../src/test/put-presigned-part';
import { StorageProxy } from '../src/test/storage-proxy';
import { Video, VideoStatus } from '../src/videos/entities/video.entity';
import { VIDEO_PROCESSING_QUEUE } from '../src/videos/video-queue.constants';
import { videoSourceKey } from '../src/videos/videos.constants';

// A tenth of the real limits, except the connection, so the proportions hold.
const TIMEOUTS: StorageTimeouts = {
  connectionMs: 500,
  inactivityMs: DEFAULT_STORAGE_TIMEOUTS.inactivityMs / 10,
  operationMs: DEFAULT_STORAGE_TIMEOUTS.operationMs / 10,
  completeMs: DEFAULT_STORAGE_TIMEOUTS.completeMs / 10,
  uploadMs: DEFAULT_STORAGE_TIMEOUTS.uploadMs / 10,
};
const MARGIN_MS = 2000;

interface Draft {
  id: string;
  videoId: string;
  parts: { partNumber: number; etag: string }[];
}

interface Route {
  name: string;
  send: () => request.Test;
  limitMs: number;
  /** Status once the storage is back. */
  recovered: number;
}

describe('Video storage unavailable (e2e)', () => {
  let proxy: StorageProxy;
  let app: INestApplication<App>;
  let dataSource: DataSource;
  let videoRepository: Repository<Video>;
  /** Goes through the proxy; the drafts are prepared while it is healthy. */
  let storage: StorageService;
  let throttlerStorage: ThrottlerStorageService;
  let queue: Queue;
  let accessToken: string;
  const uploads: { videoId: string; uploadId: string }[] = [];

  const send = (
    method: 'get' | 'post' | 'delete',
    path: string,
    body?: object,
  ) => {
    throttlerStorage.onApplicationShutdown();
    throttlerStorage.storage.clear();
    const call = request(app.getHttpServer())
      [method](path)
      .set('Authorization', `Bearer ${accessToken}`);
    return body ? call.send(body) : call;
  };

  const newVideo = {
    title: 'Storage down',
    mimeType: 'video/mp4',
    sizeBytes: 4,
  };

  const location = (videoId: string) => ({
    bucket: 'video-originals',
    key: videoSourceKey(videoId),
  });

  const videoOf = (videoId: string) =>
    videoRepository.findOneByOrFail({ id: videoId });

  async function registerAndLogin(): Promise<string> {
    const credentials = {
      email: 'storage-down@example.com',
      password: 'password123',
    };
    const mailService = Reflect.get(
      app.get(AuthService),
      'mailService',
    ) as MailService;
    let confirmationToken = '';
    jest
      .spyOn(mailService, 'sendConfirmationEmail')
      .mockImplementationOnce((_email: string, _name: string, t: string) => {
        confirmationToken = t;
        return Promise.resolve();
      });
    await request(app.getHttpServer())
      .post('/auth/register')
      .send(credentials)
      .expect(201);
    await request(app.getHttpServer())
      .get('/auth/confirm-email')
      .query({ token: confirmationToken })
      .expect(204);
    const login = await request(app.getHttpServer())
      .post('/auth/login')
      .send(credentials)
      .expect(200);
    return (login.body as { access_token: string }).access_token;
  }

  async function uploadedDraft(): Promise<Draft> {
    const created = await send('post', '/videos', newVideo).expect(201);
    const { id } = created.body as { id: string };
    const signed = await send('post', `/videos/${id}/upload/part-urls`, {
      partNumbers: [1],
    }).expect(200);
    const [{ url }] = (signed.body as { parts: { url: string }[] }).parts;
    const { etag } = await putPresignedPart(url, Buffer.from('abcd'));
    const video = await videoRepository.findOneByOrFail({ public_id: id });
    uploads.push({ videoId: video.id, uploadId: video.upload_id });
    return { id, videoId: video.id, parts: [{ partNumber: 1, etag }] };
  }

  async function failedVideo(): Promise<Draft> {
    const draft = await uploadedDraft();
    const video = await videoOf(draft.videoId);
    await storage.completeMultipartUpload(
      location(video.id),
      video.upload_id,
      draft.parts,
    );
    await videoRepository.update(video.id, {
      status: VideoStatus.ERROR,
      failure_code: 'PROCESSING_RETRIES_EXHAUSTED',
    });
    return draft;
  }

  /** Every route that reaches the storage, each on its own video. */
  async function routes(): Promise<{ all: Route[]; videos: Draft[] }> {
    const parts = await uploadedDraft();
    const completed = await uploadedDraft();
    const cancelled = await uploadedDraft();
    const failed = await failedVideo();
    const quick = TIMEOUTS.operationMs;
    return {
      videos: [parts, completed, cancelled, failed],
      all: [
        {
          name: 'POST /videos',
          send: () => send('post', '/videos', newVideo),
          limitMs: quick,
          recovered: 201,
        },
        {
          name: 'part-urls',
          send: () =>
            send('post', `/videos/${parts.id}/upload/part-urls`, {
              partNumbers: [1],
            }),
          limitMs: quick,
          recovered: 200,
        },
        {
          name: 'parts',
          send: () => send('get', `/videos/${parts.id}/upload/parts`),
          limitMs: quick,
          recovered: 200,
        },
        {
          name: 'complete',
          send: () =>
            send('post', `/videos/${completed.id}/upload/complete`, {
              parts: completed.parts,
            }),
          limitMs: TIMEOUTS.completeMs,
          recovered: 202,
        },
        {
          name: 'cancel',
          send: () => send('delete', `/videos/${cancelled.id}/upload`),
          limitMs: quick,
          recovered: 204,
        },
        {
          name: 'reprocess',
          send: () => send('post', `/videos/${failed.id}/reprocess`),
          limitMs: quick,
          recovered: 202,
        },
      ],
    };
  }

  async function expectNothingHeld(videoIds: string[]): Promise<void> {
    // NOWAIT fails if a request left a row lock behind.
    await dataSource.query(
      'SELECT id FROM videos WHERE id = ANY($1) FOR UPDATE NOWAIT',
      [videoIds],
    );
    expect(
      await dataSource.query(
        "SELECT pid FROM pg_stat_activity WHERE datname = current_database() AND state LIKE 'idle in transaction%'",
      ),
    ).toEqual([]);
  }

  async function expectUnavailable(
    outage: string,
    { name, send: call, limitMs }: Route,
  ): Promise<void> {
    const start = Date.now();
    const res = await call();
    const elapsed = Date.now() - start;
    process.stdout.write(`TIMING ${outage}, ${name}: ${elapsed} ms\n`);
    expect(res.status).toBe(503);
    expect(res.body).toEqual({
      statusCode: 503,
      error: 'STORAGE_UNAVAILABLE',
      message: 'Storage is temporarily unavailable, try again later',
    });
    expect(elapsed).toBeLessThan(limitMs + MARGIN_MS);
  }

  async function outageAndRecovery(
    outage: string,
    break_: () => Promise<void> | void,
  ): Promise<void> {
    const { all, videos } = await routes();
    const ids = videos.map((video) => video.videoId);
    const before = await videoRepository.find({ order: { id: 'ASC' } });
    await break_();

    await Promise.all(all.map((route) => expectUnavailable(outage, route)));

    await expectNothingHeld(ids);
    // Same videos, same status and failure code, and no new draft.
    expect(await videoRepository.find({ order: { id: 'ASC' } })).toEqual(
      before,
    );

    await proxy.start();
    for (const route of all) {
      await route.send().expect(route.recovered);
    }
  }

  beforeAll(async () => {
    proxy = await StorageProxy.create();
    await proxy.start();
    const config: ConfigType<typeof storageConfig> = {
      ...storageConfig(),
      endpoint: proxy.endpoint,
    };
    const moduleFixture = await Test.createTestingModule({
      imports: [AppModule],
    })
      .overrideProvider(storageConfig.KEY)
      .useValue(config)
      .overrideProvider(STORAGE_TIMEOUTS)
      .useValue(TIMEOUTS)
      .compile();

    app = moduleFixture.createNestApplication();
    app.useGlobalPipes(
      new ValidationPipe({
        whitelist: true,
        forbidNonWhitelisted: true,
        transform: true,
      }),
    );
    app.useGlobalFilters(
      new DomainExceptionFilter(),
      new ValidationExceptionFilter(),
    );
    // Listening once: otherwise supertest closes the server after the first
    // request, which then waits for the concurrent ones to finish.
    await app.listen(0);

    dataSource = moduleFixture.get(DataSource);
    videoRepository = dataSource.getRepository(Video);
    storage = moduleFixture.get(StorageService);
    throttlerStorage =
      moduleFixture.get<ThrottlerStorageService>(ThrottlerStorage);
    queue = new Queue(VIDEO_PROCESSING_QUEUE, {
      connection: {
        host: process.env.REDIS_HOST ?? 'redis',
        port: Number(process.env.REDIS_PORT ?? 6379),
      },
      prefix: 'bull-test',
    });
    await queue.obliterate({ force: true });
    await cleanAllTables(dataSource);
    throttlerStorage.onApplicationShutdown();
    throttlerStorage.storage.clear();
    accessToken = await registerAndLogin();
  });

  afterEach(async () => {
    await proxy.start();
    // Drafts created by the routes under test are not in `uploads` yet.
    for (const video of await videoRepository.find()) {
      uploads.push({ videoId: video.id, uploadId: video.upload_id });
    }
    for (const { videoId, uploadId } of uploads.splice(0)) {
      await storage.abortMultipartUpload(location(videoId), uploadId);
      await storage.deleteObject(location(videoId));
    }
    await videoRepository.clear();
    await queue.obliterate({ force: true });
  });

  afterAll(async () => {
    await cleanAllTables(dataSource);
    await queue.close();
    await app.close();
    await proxy.stop();
  });

  it('should answer 503 on a silent storage and succeed when it returns', async () => {
    await outageAndRecovery('silent', () => {
      proxy.silent = true;
    });
  }, 120000);

  it('should answer 503 on a closed port and succeed when it returns', async () => {
    await outageAndRecovery('closed port', () => proxy.stop());
  }, 120000);

  it('should recover a completion that the storage applied but never answered', async () => {
    const draft = await uploadedDraft();
    const complete = () =>
      send('post', `/videos/${draft.id}/upload/complete`, {
        parts: draft.parts,
      });
    proxy.muteReplies = true;

    await expectUnavailable('reply lost', {
      name: 'complete',
      send: complete,
      limitMs: TIMEOUTS.completeMs,
      recovered: 202,
    });

    await expectNothingHeld([draft.videoId]);
    expect(await videoOf(draft.videoId)).toMatchObject({
      status: VideoStatus.DRAFT,
    });
    await proxy.start();
    // The object is there: the completion did happen.
    await expect(
      storage.headObject(location(draft.videoId)),
    ).resolves.toMatchObject({ size: 4 });

    const res = await complete().expect(202);

    expect(res.body).toMatchObject({ status: 'processing' });
    expect(proxy.requests.some((line) => line.startsWith('HEAD '))).toBe(true);
    expect(await queue.getJob(draft.videoId)).toBeDefined();
  }, 60000);
});
