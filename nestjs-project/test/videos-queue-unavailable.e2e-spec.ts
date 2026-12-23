import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { ThrottlerStorage, ThrottlerStorageService } from '@nestjs/throttler';
import { Queue } from 'bullmq';
import { setTimeout as sleep } from 'node:timers/promises';
import request from 'supertest';
import { App } from 'supertest/types';
import { DataSource, Repository } from 'typeorm';
import { AppModule } from '../src/app.module';
import { AuthService } from '../src/auth/auth.service';
import { DomainExceptionFilter } from '../src/common/filters/domain-exception.filter';
import { ValidationExceptionFilter } from '../src/common/filters/validation-exception.filter';
import queueConfig from '../src/config/queue.config';
import { MailService } from '../src/mail/mail.service';
import { StorageService } from '../src/storage/storage.service';
import { cleanAllTables } from '../src/test/create-test-data-source';
import { putPresignedPart } from '../src/test/put-presigned-part';
import { RedisProxy } from '../src/test/redis-proxy';
import { Video, VideoStatus } from '../src/videos/entities/video.entity';
import { VIDEO_PROCESSING_QUEUE } from '../src/videos/video-queue.constants';
import { videoSourceKey } from '../src/videos/videos.constants';

// The deadline is 5 s; the margin covers the storage calls of the same request.
const LIMIT_MS = 6500;

interface Draft {
  id: string;
  videoId: string;
  parts: { partNumber: number; etag: string }[];
}

describe('Video queue unavailable (e2e)', () => {
  let proxy: RedisProxy;
  let app: INestApplication<App>;
  let dataSource: DataSource;
  let videoRepository: Repository<Video>;
  let storage: StorageService;
  let throttlerStorage: ThrottlerStorageService;
  let accessToken: string;
  /** Connected straight to Redis, to inspect what really reached the queue. */
  let observer: Queue;

  const resetThrottler = () => {
    throttlerStorage.onApplicationShutdown();
    throttlerStorage.storage.clear();
  };

  const post = (path: string, body: object = {}) => {
    resetThrottler();
    return request(app.getHttpServer())
      .post(path)
      .set('Authorization', `Bearer ${accessToken}`)
      .send(body);
  };

  const complete = ({ id, parts }: Draft) =>
    post(`/videos/${id}/upload/complete`, { parts });
  const reprocess = ({ id }: Draft) => post(`/videos/${id}/reprocess`);

  const location = (videoId: string) => ({
    bucket: 'video-originals',
    key: videoSourceKey(videoId),
  });

  async function registerAndLogin(): Promise<string> {
    const credentials = {
      email: 'queue-down@example.com',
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
    const content = Buffer.from('abcd');
    const created = await post('/videos', {
      title: 'Queue down',
      mimeType: 'video/mp4',
      sizeBytes: content.length,
    }).expect(201);
    const { id } = created.body as { id: string };
    const signed = await post(`/videos/${id}/upload/part-urls`, {
      partNumbers: [1],
    }).expect(200);
    const [{ url }] = (signed.body as { parts: { url: string }[] }).parts;
    const { etag } = await putPresignedPart(url, content);
    const video = await videoRepository.findOneByOrFail({ public_id: id });
    return { id, videoId: video.id, parts: [{ partNumber: 1, etag }] };
  }

  async function failedVideo(): Promise<Draft> {
    const draft = await uploadedDraft();
    const video = await videoRepository.findOneByOrFail({ id: draft.videoId });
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

  /** Both routes at once: 503 in time, nothing held and the video unchanged. */
  async function expectUnavailable(
    outage: string,
    draft: Draft,
    failed: Draft,
  ): Promise<void> {
    await Promise.all(
      [
        { route: 'complete', send: () => complete(draft) },
        { route: 'reprocess', send: () => reprocess(failed) },
      ].map(async ({ route, send }) => {
        const start = Date.now();
        const res = await send();
        const elapsed = Date.now() - start;
        process.stdout.write(`TIMING ${outage}, ${route}: ${elapsed} ms\n`);
        expect(res.status).toBe(503);
        expect(res.body).toEqual({
          statusCode: 503,
          error: 'VIDEO_QUEUE_UNAVAILABLE',
          message:
            'Video processing is temporarily unavailable, try again later',
        });
        expect(elapsed).toBeLessThan(LIMIT_MS);
      }),
    );

    // NOWAIT fails if the request left a row lock behind.
    await dataSource.query(
      'SELECT id FROM videos WHERE id = ANY($1) FOR UPDATE NOWAIT',
      [[draft.videoId, failed.videoId]],
    );
    expect(
      await dataSource.query(
        "SELECT pid FROM pg_stat_activity WHERE datname = current_database() AND state LIKE 'idle in transaction%'",
      ),
    ).toEqual([]);
    expect(
      await videoRepository.findOneByOrFail({ id: draft.videoId }),
    ).toMatchObject({ status: VideoStatus.DRAFT });
    expect(
      await videoRepository.findOneByOrFail({ id: failed.videoId }),
    ).toMatchObject({
      status: VideoStatus.ERROR,
      failure_code: 'PROCESSING_RETRIES_EXHAUSTED',
    });
  }

  /** The client reconnects on its own schedule, so the calls are repeated. */
  async function expectRecovery(draft: Draft, failed: Draft): Promise<void> {
    await proxy.start();
    for (const send of [() => complete(draft), () => reprocess(failed)]) {
      let res = await send();
      for (let tries = 0; res.status === 503 && tries < 60; tries++) {
        await sleep(500);
        res = await send();
      }
      expect(res.status).toBe(202);
      expect(res.body).toMatchObject({ status: 'processing' });
    }
    expect(await observer.getJob(draft.videoId)).toBeDefined();
    expect(await observer.getJob(failed.videoId)).toBeDefined();
  }

  beforeAll(async () => {
    proxy = await RedisProxy.create();
    const moduleFixture = await Test.createTestingModule({
      imports: [AppModule],
    })
      .overrideProvider(queueConfig.KEY)
      .useValue({ host: '127.0.0.1', port: proxy.port, prefix: 'bull-test' })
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
    // Redis is unreachable here: the application must start anyway.
    await app.init();

    dataSource = moduleFixture.get(DataSource);
    videoRepository = dataSource.getRepository(Video);
    storage = moduleFixture.get(StorageService);
    throttlerStorage =
      moduleFixture.get<ThrottlerStorageService>(ThrottlerStorage);
    observer = new Queue(VIDEO_PROCESSING_QUEUE, {
      connection: {
        host: process.env.REDIS_HOST ?? 'redis',
        port: Number(process.env.REDIS_PORT ?? 6379),
      },
      prefix: 'bull-test',
    });
    await observer.obliterate({ force: true });
    await cleanAllTables(dataSource);
    resetThrottler();
    accessToken = await registerAndLogin();
  });

  afterEach(async () => {
    for (const video of await videoRepository.find()) {
      await storage.abortMultipartUpload(location(video.id), video.upload_id);
      await storage.deleteObject(location(video.id));
    }
    await videoRepository.clear();
    await observer.obliterate({ force: true });
  });

  afterAll(async () => {
    await cleanAllTables(dataSource);
    await observer.close();
    await app.close();
    await proxy.stop();
  });

  // Must run first: the application has not reached Redis yet.
  it('should answer 503 when Redis was never reached, leaving no job behind', async () => {
    const draft = await uploadedDraft();
    const failed = await failedVideo();

    await expectUnavailable('never connected', draft, failed);

    await proxy.start();
    // Longer than the reconnection delay, so an abandoned command would run.
    await sleep(25000);
    expect(await observer.getJob(draft.videoId)).toBeUndefined();
    expect(await observer.getJob(failed.videoId)).toBeUndefined();

    await expectRecovery(draft, failed);
  }, 120000);

  it('should answer 503 when the connection drops and succeed when it returns', async () => {
    const draft = await uploadedDraft();
    const failed = await failedVideo();
    await proxy.stop();
    await sleep(500);

    await expectUnavailable('connection lost', draft, failed);
    await expectRecovery(draft, failed);
  }, 120000);

  it('should answer 503 when Redis stops replying and succeed when it returns', async () => {
    const draft = await uploadedDraft();
    const failed = await failedVideo();
    proxy.silent = true;

    await expectUnavailable('not replying', draft, failed);
    await proxy.stop();
    await expectRecovery(draft, failed);
  }, 120000);
});
