import { getQueueToken } from '@nestjs/bullmq';
import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { ThrottlerStorage, ThrottlerStorageService } from '@nestjs/throttler';
import { Queue, UnrecoverableError, Worker } from 'bullmq';
import request from 'supertest';
import { App } from 'supertest/types';
import { DataSource, Repository } from 'typeorm';
import { AppModule } from '../src/app.module';
import { AuthService } from '../src/auth/auth.service';
import { DomainExceptionFilter } from '../src/common/filters/domain-exception.filter';
import { ValidationExceptionFilter } from '../src/common/filters/validation-exception.filter';
import { MailService } from '../src/mail/mail.service';
import { MultipartUploadNotFoundError } from '../src/storage/storage.errors';
import { StorageService } from '../src/storage/storage.service';
import { cleanAllTables } from '../src/test/create-test-data-source';
import { putPresignedPart } from '../src/test/put-presigned-part';
import { Video, VideoStatus } from '../src/videos/entities/video.entity';
import { VIDEO_PROCESSING_QUEUE } from '../src/videos/video-queue.constants';
import { VideoQueueService } from '../src/videos/video-queue.service';
import { videoSourceKey } from '../src/videos/videos.constants';

interface StartUploadBody {
  id?: string;
  title?: string;
  status?: string;
  partSize?: number;
  partCount?: number;
  statusCode?: number;
  error?: string;
}

interface PartUrlsBody {
  parts: { partNumber: number; url: string; expiresAt: string }[];
  error?: string;
}

interface UploadedPartsBody {
  parts: { partNumber: number; etag: string; size: number }[];
  error?: string;
}

const unquote = (etag: string) => etag.replace(/"/g, '');

describe('Video upload (e2e)', () => {
  let app: INestApplication<App>;
  let dataSource: DataSource;
  let videoRepository: Repository<Video>;
  let storage: StorageService;
  let throttlerStorage: ThrottlerStorageService;
  let accessToken: string;
  let queue: Queue;

  const validBody = {
    title: 'My video',
    mimeType: 'video/mp4',
    sizeBytes: 1000,
  };

  const post = (body: object, token: string | null = accessToken) => {
    const req = request(app.getHttpServer()).post('/videos');
    if (token) req.set('Authorization', `Bearer ${token}`);
    return req.send(body);
  };

  // Clearing the counters alone leaves their expiry timers running, and one
  // that fires without its counter throws in the middle of another test.
  const resetThrottler = () => {
    throttlerStorage.onApplicationShutdown();
    throttlerStorage.storage.clear();
  };

  async function registerAndLogin(email: string): Promise<string> {
    const password = 'password123';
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
      .send({ email, password })
      .expect(201);
    await request(app.getHttpServer())
      .get('/auth/confirm-email')
      .query({ token: confirmationToken })
      .expect(204);
    const login = await request(app.getHttpServer())
      .post('/auth/login')
      .send({ email, password })
      .expect(200);
    return (login.body as { access_token: string }).access_token;
  }

  beforeAll(async () => {
    const moduleFixture = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();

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
    await app.init();

    dataSource = moduleFixture.get(DataSource);
    videoRepository = dataSource.getRepository(Video);
    storage = moduleFixture.get(StorageService);
    queue = moduleFixture.get(getQueueToken(VIDEO_PROCESSING_QUEUE));
    // obliterate() below must never reach the prefix of the Compose worker.
    expect(queue.opts.prefix).toBe('bull-test');
    throttlerStorage =
      moduleFixture.get<ThrottlerStorageService>(ThrottlerStorage);
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(async () => {
    await cleanAllTables(dataSource);
    resetThrottler();
    accessToken = await registerAndLogin('uploader@example.com');
    resetThrottler();
  });

  afterEach(async () => {
    // Do not leave multipart uploads open in MinIO.
    for (const video of await videoRepository.find()) {
      await storage.abortMultipartUpload(
        { bucket: 'video-originals', key: videoSourceKey(video.id) },
        video.upload_id,
      );
    }
    jest.restoreAllMocks();
  });

  it('should return 201 with the draft and no internal identifiers', async () => {
    const res = await post(validBody).expect(201);

    const body = res.body as StartUploadBody;
    expect(body).toEqual({
      id: expect.stringMatching(/^[A-Za-z0-9_-]{11}$/) as string,
      title: 'My video',
      status: 'draft',
      partSize: 104857600,
      partCount: 1,
    });
    const video = await videoRepository.findOneByOrFail({ public_id: body.id });
    const raw = JSON.stringify(res.body);
    expect(raw).not.toContain(video.id);
    expect(raw).not.toContain(video.upload_id);
  });

  it('should accept 10000000000 bytes with 96 parts', async () => {
    const res = await post({ ...validBody, sizeBytes: 10_000_000_000 }).expect(
      201,
    );

    expect((res.body as StartUploadBody).partCount).toBe(96);
  });

  it('should accept video/webm', async () => {
    await post({ ...validBody, mimeType: 'video/webm' }).expect(201);
  });

  it('should save the title without surrounding spaces', async () => {
    const res = await post({ ...validBody, title: '  Spaced out  ' }).expect(
      201,
    );

    expect((res.body as StartUploadBody).title).toBe('Spaced out');
    const video = await videoRepository.findOneByOrFail({
      public_id: (res.body as StartUploadBody).id,
    });
    expect(video.title).toBe('Spaced out');
  });

  it.each([
    ['sizeBytes above 10 GB', { sizeBytes: 10_000_000_001 }],
    ['sizeBytes zero', { sizeBytes: 0 }],
    ['sizeBytes not an integer', { sizeBytes: 10.5 }],
    ['sizeBytes as a string', { sizeBytes: '1000' }],
    ['mimeType not allowed', { mimeType: 'video/avi' }],
    ['title only spaces', { title: '   ' }],
    ['title empty', { title: '' }],
    ['title above 100 characters', { title: 'a'.repeat(101) }],
    ['unknown field', { visibility: 'public' }],
  ])('should return 400 and create nothing for %s', async (_name, change) => {
    const res = await post({ ...validBody, ...change }).expect(400);

    expect((res.body as StartUploadBody).error).toBe('VALIDATION_ERROR');
    expect(await videoRepository.count()).toBe(0);
  });

  it('should return 400 for a title with a null byte, without touching storage or database', async () => {
    const createUpload = jest.spyOn(
      app.get(StorageService),
      'createMultipartUpload',
    );
    const abortUpload = jest.spyOn(
      app.get(StorageService),
      'abortMultipartUpload',
    );

    const res = await post({ ...validBody, title: 'My\u0000video' });

    expect({
      status: res.status,
      multipartCreated: createUpload.mock.calls.length,
      multipartAborted: abortUpload.mock.calls.length,
      videos: await videoRepository.count(),
    }).toEqual({
      status: 400,
      multipartCreated: 0,
      multipartAborted: 0,
      videos: 0,
    });
    expect(res.body).toEqual({
      statusCode: 400,
      error: 'VALIDATION_ERROR',
      message: ['title must not contain null bytes'],
    });
  });

  it('should return 400 for a mimeType with a null byte', async () => {
    const res = await post({ ...validBody, mimeType: 'video/mp4\u0000' });

    expect(res.status).toBe(400);
    expect((res.body as StartUploadBody).error).toBe('VALIDATION_ERROR');
    expect(await videoRepository.count()).toBe(0);
  });

  it('should keep accents, emojis and other alphabets in the title', async () => {
    const title = 'Ação é 🎬👩‍💻 Видео 動画 فيديو';

    const res = await post({ ...validBody, title }).expect(201);

    const body = res.body as StartUploadBody;
    expect(body.title).toBe(title);
    const video = await videoRepository.findOneByOrFail({ public_id: body.id });
    expect(video.title).toBe(title);
  });

  it('should return 400 when a required field is missing', async () => {
    await post({ title: 'No size', mimeType: 'video/mp4' }).expect(400);
    expect(await videoRepository.count()).toBe(0);
  });

  it('should accept a title of exactly 100 characters', async () => {
    await post({ ...validBody, title: 'a'.repeat(100) }).expect(201);
  });

  it('should return 401 without a token', async () => {
    await post(validBody, null).expect(401);
    expect(await videoRepository.count()).toBe(0);
  });

  it('should return 401 with an invalid token', async () => {
    await post(validBody, 'not-a-jwt').expect(401);
  });

  it('should still serve the 11th request within 60 seconds', async () => {
    for (let i = 0; i < 11; i++) {
      await post(validBody).expect(201);
    }
  });

  it('should answer 429 once the route limit of 100 is exceeded', async () => {
    for (let i = 0; i < 100; i++) {
      await post({ ...validBody, title: '' }).expect(400);
    }

    await post(validBody).expect(429);
  });

  describe('upload resumption', () => {
    let otherToken: string;

    const startDraft = async (token = accessToken): Promise<string> => {
      const res = await post(validBody, token).expect(201);
      return (res.body as StartUploadBody).id!;
    };
    const partUrls = (
      id: string,
      body: object,
      token: string | null = accessToken,
    ) => {
      const req = request(app.getHttpServer()).post(
        `/videos/${id}/upload/part-urls`,
      );
      if (token) req.set('Authorization', `Bearer ${token}`);
      return req.send(body);
    };
    const listParts = (id: string, token: string | null = accessToken) => {
      const req = request(app.getHttpServer()).get(
        `/videos/${id}/upload/parts`,
      );
      if (token) req.set('Authorization', `Bearer ${token}`);
      return req;
    };
    const abortMultipart = async (publicId: string) => {
      const video = await videoRepository.findOneByOrFail({
        public_id: publicId,
      });
      await storage.abortMultipartUpload(
        { bucket: 'video-originals', key: videoSourceKey(video.id) },
        video.upload_id,
      );
    };

    beforeEach(async () => {
      otherToken = await registerAndLogin('other@example.com');
      resetThrottler();
    });

    it('should issue one usable URL per part and list the uploaded part', async () => {
      const id = await startDraft();

      const res = await partUrls(id, { partNumbers: [2, 1] }).expect(200);

      const body = res.body as PartUrlsBody;
      expect(body.parts.map((p) => p.partNumber)).toEqual([2, 1]);
      for (const part of body.parts) {
        const remaining = new Date(part.expiresAt).getTime() - Date.now();
        expect(remaining).toBeGreaterThan(55 * 60 * 1000);
        expect(remaining).toBeLessThanOrEqual(60 * 60 * 1000);
      }
      const sent = await putPresignedPart(
        body.parts[1].url,
        Buffer.from('hello'),
      );
      expect(sent.status).toBe(200);

      const listed = await listParts(id).expect(200);
      expect((listed.body as UploadedPartsBody).parts).toEqual([
        { partNumber: 1, etag: expect.any(String) as string, size: 5 },
      ]);
      expect(unquote((listed.body as UploadedPartsBody).parts[0].etag)).toBe(
        unquote(sent.etag),
      );
    });

    it('should list the uploaded parts in ascending order of partNumber', async () => {
      const id = await startDraft();
      const urls = (
        (await partUrls(id, { partNumbers: [3, 1, 2] }).expect(200))
          .body as PartUrlsBody
      ).parts;
      for (const part of urls) {
        const sent = await putPresignedPart(
          part.url,
          Buffer.from(`part-${part.partNumber}`),
        );
        expect(sent.status).toBe(200);
      }

      const res = await listParts(id).expect(200);

      expect(
        (res.body as UploadedPartsBody).parts.map((p) => p.partNumber),
      ).toEqual([1, 2, 3]);
    });

    it('should list no parts for a draft with nothing uploaded', async () => {
      const id = await startDraft();

      const res = await listParts(id).expect(200);

      expect(res.body).toEqual({ parts: [] });
    });

    it.each([
      ['missing partNumbers', {}],
      ['partNumbers not an array', { partNumbers: 1 }],
      ['empty partNumbers', { partNumbers: [] }],
      ['partNumber zero', { partNumbers: [0] }],
      ['partNumber above 96', { partNumbers: [97] }],
      ['partNumber not an integer', { partNumbers: [1.5] }],
      ['partNumber as a string', { partNumbers: ['1'] }],
      ['repeated partNumber', { partNumbers: [1, 1] }],
      [
        'more than 96 items',
        { partNumbers: Array.from({ length: 97 }, (_, i) => i) },
      ],
      ['unknown field', { partNumbers: [1], extra: true }],
    ])('should return 400 for %s', async (_name, body) => {
      const id = await startDraft();

      const res = await partUrls(id, body).expect(400);

      expect((res.body as PartUrlsBody).error).toBe('VALIDATION_ERROR');
    });

    it('should accept all 96 part numbers', async () => {
      const id = await startDraft();

      const res = await partUrls(id, {
        partNumbers: Array.from({ length: 96 }, (_, i) => i + 1),
      }).expect(200);

      expect((res.body as PartUrlsBody).parts).toHaveLength(96);
    });

    it('should return 401 without a token on both routes', async () => {
      const id = await startDraft();

      await partUrls(id, { partNumbers: [1] }, null).expect(401);
      await listParts(id, null).expect(401);
    });

    it('should return 404 for a video of another user on both routes', async () => {
      const id = await startDraft();

      const urls = await partUrls(id, { partNumbers: [1] }, otherToken).expect(
        404,
      );
      const parts = await listParts(id, otherToken).expect(404);

      expect((urls.body as { error: string }).error).toBe('VIDEO_NOT_FOUND');
      expect((parts.body as { error: string }).error).toBe('VIDEO_NOT_FOUND');
    });

    it('should return 404 for an unknown video on both routes', async () => {
      await partUrls('doesnotexist', { partNumbers: [1] }).expect(404);
      await listParts('doesnotexist').expect(404);
    });

    it('should answer 404, not 409, to another user when the video is not a draft', async () => {
      const id = await startDraft();
      await videoRepository.update(
        { public_id: id },
        { status: VideoStatus.PROCESSING },
      );

      await partUrls(id, { partNumbers: [1] }, otherToken).expect(404);
      await listParts(id, otherToken).expect(404);
    });

    it.each([VideoStatus.PROCESSING, VideoStatus.READY, VideoStatus.ERROR])(
      'should return 409 on both routes when the video status is %s',
      async (status) => {
        const id = await startDraft();
        await videoRepository.update({ public_id: id }, { status });

        const urls = await partUrls(id, { partNumbers: [1] }).expect(409);
        const parts = await listParts(id).expect(409);

        expect((urls.body as { error: string }).error).toBe(
          'INVALID_VIDEO_STATUS',
        );
        expect((parts.body as { error: string }).error).toBe(
          'INVALID_VIDEO_STATUS',
        );
      },
    );

    it('should return 410 on both routes after the multipart is aborted', async () => {
      const id = await startDraft();
      await abortMultipart(id);

      const urls = await partUrls(id, { partNumbers: [1] }).expect(410);
      const parts = await listParts(id).expect(410);

      expect((urls.body as { error: string }).error).toBe('UPLOAD_EXPIRED');
      expect((parts.body as { error: string }).error).toBe('UPLOAD_EXPIRED');
    });
  });

  describe('upload completion', () => {
    const content = Buffer.from('video-bytes');
    const anyParts = { parts: [{ partNumber: 1, etag: '"abc"' }] };

    const complete = (
      id: string,
      body: object,
      token: string | null = accessToken,
    ) => {
      const req = request(app.getHttpServer()).post(
        `/videos/${id}/upload/complete`,
      );
      if (token) req.set('Authorization', `Bearer ${token}`);
      return req.send(body);
    };
    const findVideo = (publicId: string) =>
      videoRepository.findOneByOrFail({ public_id: publicId });
    const locationOf = (video: Video) => ({
      bucket: 'video-originals',
      key: videoSourceKey(video.id),
    });
    const jobCount = async () => (await queue.getJobCounts('waiting')).waiting;
    const errorOf = (res: { body: unknown }) =>
      (res.body as { error: string }).error;

    /** Draft with its single part already uploaded through the signed URL. */
    const uploadDraft = async (declaredSize = content.length) => {
      const started = await post({
        ...validBody,
        sizeBytes: declaredSize,
      }).expect(201);
      const id = (started.body as StartUploadBody).id!;
      const urls = await request(app.getHttpServer())
        .post(`/videos/${id}/upload/part-urls`)
        .set('Authorization', `Bearer ${accessToken}`)
        .send({ partNumbers: [1] })
        .expect(200);
      const sent = await putPresignedPart(
        (urls.body as PartUrlsBody).parts[0].url,
        content,
      );
      expect(sent.status).toBe(200);
      return { id, body: { parts: [{ partNumber: 1, etag: sent.etag }] } };
    };

    beforeEach(async () => {
      await queue.obliterate({ force: true });
    });

    afterAll(async () => {
      await queue.obliterate({ force: true });
    });

    it('should return 202 processing and add a job with the video id', async () => {
      const { id, body } = await uploadDraft();

      const res = await complete(id, body).expect(202);

      expect(res.body).toEqual({
        id,
        title: 'My video',
        status: 'processing',
      });
      const video = await findVideo(id);
      expect(video.status).toBe(VideoStatus.PROCESSING);
      expect((await queue.getJob(video.id))?.id).toBe(video.id);
      expect(await jobCount()).toBe(1);
    });

    it('should return 202 with the current state when repeated, without a new job', async () => {
      const { id, body } = await uploadDraft();
      await complete(id, body).expect(202);
      const enqueue = jest.spyOn(app.get(VideoQueueService), 'enqueue');

      const res = await complete(id, body).expect(202);

      expect((res.body as StartUploadBody).status).toBe('processing');
      expect(enqueue).not.toHaveBeenCalled();
      expect(await jobCount()).toBe(1);
    });

    it('should answer 202 to simultaneous calls and add a single job', async () => {
      const { id, body } = await uploadDraft();
      const enqueue = jest.spyOn(app.get(VideoQueueService), 'enqueue');

      const responses = await Promise.all(
        Array.from({ length: 5 }, () => complete(id, body)),
      );

      expect(responses.map((r) => r.status)).toEqual(Array(5).fill(202));
      expect(enqueue).toHaveBeenCalledTimes(1);
      expect(await jobCount()).toBe(1);
    });

    it('should return 500 and stay a draft when the enqueue fails, then recover', async () => {
      const { id, body } = await uploadDraft();
      jest
        .spyOn(app.get(VideoQueueService), 'enqueue')
        .mockRejectedValueOnce(new Error('redis down'));

      await complete(id, body).expect(500);
      expect((await findVideo(id)).status).toBe(VideoStatus.DRAFT);
      expect(await jobCount()).toBe(0);

      await complete(id, body).expect(202);
      expect((await findVideo(id)).status).toBe(VideoStatus.PROCESSING);
      expect(await jobCount()).toBe(1);
    });

    it('should return 422 for a wrong etag and accept a corrected call', async () => {
      const { id, body } = await uploadDraft();

      const res = await complete(id, {
        parts: [{ partNumber: 1, etag: '"00000000000000000000000000000000"' }],
      }).expect(422);

      expect(errorOf(res)).toBe('INVALID_UPLOAD_PARTS');
      expect((await findVideo(id)).status).toBe(VideoStatus.DRAFT);
      expect(await jobCount()).toBe(0);
      await complete(id, body).expect(202);
    });

    it.each([
      ['only a null byte', '\u0000'],
      ['a null byte inside', '"ab\u0000c"'],
    ])(
      'should return 400 for an etag with %s, without calling the storage',
      async (_name, etag) => {
        const started = await post(validBody).expect(201);
        const id = (started.body as StartUploadBody).id!;
        const completeInStorage = jest.spyOn(
          app.get(StorageService),
          'completeMultipartUpload',
        );

        const res = await complete(id, { parts: [{ partNumber: 1, etag }] });

        expect(res.status).toBe(400);
        expect(res.body).toEqual({
          statusCode: 400,
          error: 'VALIDATION_ERROR',
          message: ['parts.0.etag must not contain null bytes'],
        });
        expect(completeInStorage).not.toHaveBeenCalled();
        expect((await findVideo(id)).status).toBe(VideoStatus.DRAFT);
      },
    );

    it('should return 422 on size mismatch, delete the object and set error; a repeat returns 202 error (ADV-2)', async () => {
      const { id, body } = await uploadDraft(content.length + 1);

      const res = await complete(id, body).expect(422);

      expect(errorOf(res)).toBe('UPLOAD_SIZE_MISMATCH');
      const video = await findVideo(id);
      expect(video.status).toBe(VideoStatus.ERROR);
      expect(video.failure_code).toBe('UPLOAD_SIZE_MISMATCH');
      expect(await storage.headObject(locationOf(video))).toBeNull();

      const enqueue = jest.spyOn(app.get(VideoQueueService), 'enqueue');
      const repeated = await complete(id, body).expect(202);

      expect(repeated.body).toEqual({
        id,
        title: 'My video',
        status: 'error',
      });
      expect(enqueue).not.toHaveBeenCalled();
      expect(await jobCount()).toBe(0);
    });

    it('should return 410 when the multipart and the object are gone', async () => {
      const { id, body } = await uploadDraft();
      const video = await findVideo(id);
      await storage.abortMultipartUpload(locationOf(video), video.upload_id);

      const res = await complete(id, body).expect(410);

      expect(errorOf(res)).toBe('UPLOAD_EXPIRED');
      expect((await findVideo(id)).status).toBe(VideoStatus.DRAFT);
      expect(await jobCount()).toBe(0);
    });

    it('should return 404 for an unknown video and for another user', async () => {
      const { id, body } = await uploadDraft();
      const otherToken = await registerAndLogin('other@example.com');

      expect(errorOf(await complete(id, body, otherToken).expect(404))).toBe(
        'VIDEO_NOT_FOUND',
      );
      await complete('doesnotexist', body).expect(404);
      expect((await findVideo(id)).status).toBe(VideoStatus.DRAFT);
    });

    it('should return 401 without a token', async () => {
      await complete('doesnotexist', anyParts, null).expect(401);
    });

    const part = (partNumber: unknown, etag: unknown = '"abc"') => ({
      partNumber,
      etag,
    });

    it.each([
      ['missing parts', {}],
      ['parts not an array', { parts: part(1) }],
      ['empty parts', { parts: [] }],
      [
        'more than 96 items',
        { parts: Array.from({ length: 97 }, (_, i) => part(i + 1)) },
      ],
      ['repeated partNumber', { parts: [part(1), part(1)] }],
      ['partNumber zero', { parts: [part(0)] }],
      ['partNumber above 96', { parts: [part(97)] }],
      ['partNumber not an integer', { parts: [part(1.5)] }],
      ['partNumber as a string', { parts: [part('1')] }],
      ['empty etag', { parts: [part(1, '')] }],
      ['etag not a string', { parts: [part(1, 5)] }],
      ['missing etag', { parts: [{ partNumber: 1 }] }],
      ['item not an object', { parts: [1] }],
      ['null item', { parts: [null] }],
      ['array item', { parts: [[]] }],
      ['unknown field in item', { parts: [{ ...part(1), size: 1 }] }],
      ['unknown field', { parts: [part(1)], extra: true }],
    ])('should return 400 for %s', async (_name, body) => {
      // Validation runs before any check, so nothing needs to be uploaded.
      const started = await post(validBody).expect(201);
      const id = (started.body as StartUploadBody).id!;

      const res = await complete(id, body).expect(400);

      expect(errorOf(res)).toBe('VALIDATION_ERROR');
      expect((await findVideo(id)).status).toBe(VideoStatus.DRAFT);
    });
  });

  describe('upload cancellation', () => {
    const content = Buffer.from('video-bytes');

    const cancel = (id: string, token: string | null = accessToken) => {
      const req = request(app.getHttpServer()).delete(`/videos/${id}/upload`);
      if (token) req.set('Authorization', `Bearer ${token}`);
      return req;
    };
    const errorOf = (res: { body: unknown }) =>
      (res.body as { error: string }).error;

    /** Draft with one part already uploaded through the signed URL. */
    const uploadDraft = async () => {
      const started = await post({
        ...validBody,
        sizeBytes: content.length,
      }).expect(201);
      const id = (started.body as StartUploadBody).id!;
      const urls = await request(app.getHttpServer())
        .post(`/videos/${id}/upload/part-urls`)
        .set('Authorization', `Bearer ${accessToken}`)
        .send({ partNumbers: [1] })
        .expect(200);
      const sent = await putPresignedPart(
        (urls.body as PartUrlsBody).parts[0].url,
        content,
      );
      expect(sent.status).toBe(200);
      const video = await videoRepository.findOneByOrFail({ public_id: id });
      return {
        id,
        video,
        location: {
          bucket: 'video-originals',
          key: videoSourceKey(video.id),
        },
        etag: sent.etag,
      };
    };

    const expectRemoved = async ({
      video,
      location,
    }: Awaited<ReturnType<typeof uploadDraft>>) => {
      expect(await videoRepository.existsBy({ id: video.id })).toBe(false);
      await expect(
        storage.listParts(location, video.upload_id),
      ).rejects.toBeInstanceOf(MultipartUploadNotFoundError);
      expect(await storage.headObject(location)).toBeNull();
    };

    it('should return 204 without body and remove a draft with an active multipart', async () => {
      const draft = await uploadDraft();

      const res = await cancel(draft.id).expect(204);

      expect(res.text).toBe('');
      await expectRemoved(draft);
      expect(errorOf(await cancel(draft.id).expect(404))).toBe(
        'VIDEO_NOT_FOUND',
      );
    });

    it('should return 204 when the multipart has already expired', async () => {
      const draft = await uploadDraft();
      await storage.abortMultipartUpload(draft.location, draft.video.upload_id);

      await cancel(draft.id).expect(204);

      await expectRemoved(draft);
    });

    it('should return 204 and delete the object already in storage', async () => {
      const draft = await uploadDraft();
      await storage.completeMultipartUpload(
        draft.location,
        draft.video.upload_id,
        [{ partNumber: 1, etag: draft.etag }],
      );
      expect(await storage.headObject(draft.location)).not.toBeNull();

      await cancel(draft.id).expect(204);

      await expectRemoved(draft);
    });

    it('should return 404 for an unknown video and for another user', async () => {
      const draft = await uploadDraft();
      const otherToken = await registerAndLogin('other@example.com');

      expect(errorOf(await cancel(draft.id, otherToken).expect(404))).toBe(
        'VIDEO_NOT_FOUND',
      );
      await cancel('doesnotexist').expect(404);

      await expect(
        storage.listParts(draft.location, draft.video.upload_id),
      ).resolves.toHaveLength(1);
    });

    it('should return 401 without a token', async () => {
      await cancel('doesnotexist', null).expect(401);
    });

    it.each([VideoStatus.PROCESSING, VideoStatus.READY, VideoStatus.ERROR])(
      'should return 409 and keep everything when the video status is %s',
      async (status) => {
        const draft = await uploadDraft();
        await videoRepository.update({ id: draft.video.id }, { status });

        const res = await cancel(draft.id).expect(409);

        expect(errorOf(res)).toBe('INVALID_VIDEO_STATUS');
        expect(await videoRepository.existsBy({ id: draft.video.id })).toBe(
          true,
        );
        await expect(
          storage.listParts(draft.location, draft.video.upload_id),
        ).resolves.toHaveLength(1);
      },
    );
  });

  describe('reprocessing', () => {
    const content = Buffer.from('video-bytes');
    let worker: Worker | undefined;

    const reprocess = (id: string, token: string | null = accessToken) => {
      const req = request(app.getHttpServer()).post(`/videos/${id}/reprocess`);
      if (token) req.set('Authorization', `Bearer ${token}`);
      return req;
    };
    const errorOf = (res: { body: unknown }) =>
      (res.body as { error: string }).error;
    const workerOptions = () => ({
      connection: queue.opts.connection,
      prefix: queue.opts.prefix,
    });

    /** Uploaded and completed video, then marked as failed with its job waiting. */
    const failedVideo = async (
      failureCode = 'PROCESSING_RETRIES_EXHAUSTED',
    ) => {
      const started = await post({
        ...validBody,
        sizeBytes: content.length,
      }).expect(201);
      const id = (started.body as StartUploadBody).id!;
      const urls = await request(app.getHttpServer())
        .post(`/videos/${id}/upload/part-urls`)
        .set('Authorization', `Bearer ${accessToken}`)
        .send({ partNumbers: [1] })
        .expect(200);
      const sent = await putPresignedPart(
        (urls.body as PartUrlsBody).parts[0].url,
        content,
      );
      expect(sent.status).toBe(200);
      await request(app.getHttpServer())
        .post(`/videos/${id}/upload/complete`)
        .set('Authorization', `Bearer ${accessToken}`)
        .send({ parts: [{ partNumber: 1, etag: sent.etag }] })
        .expect(202);
      const video = await videoRepository.findOneByOrFail({ public_id: id });
      await videoRepository.update(
        { id: video.id },
        { status: VideoStatus.ERROR, failure_code: failureCode },
      );
      return {
        id,
        videoId: video.id,
        location: {
          bucket: 'video-originals',
          key: videoSourceKey(video.id),
        },
      };
    };

    /** Runs the waiting job until it stays in the queue as failed. */
    const failJob = async () => {
      const failing = new Worker(
        queue.name,
        () => Promise.reject(new UnrecoverableError('broken')),
        workerOptions(),
      );
      worker = failing;
      await new Promise((resolve) => failing.once('failed', resolve));
      await failing.close();
    };

    const statusOf = async (videoId: string) =>
      (await videoRepository.findOneByOrFail({ id: videoId })).status;

    beforeEach(async () => {
      await queue.obliterate({ force: true });
    });

    afterEach(async () => {
      await worker?.close();
      worker = undefined;
    });

    afterAll(async () => {
      await queue.obliterate({ force: true });
    });

    it('should return 202 processing and replace the failed job with a new one', async () => {
      const { id, videoId } = await failedVideo();
      await failJob();
      expect((await queue.getJob(videoId))?.attemptsMade).toBe(1);

      const res = await reprocess(id).expect(202);

      expect(res.body).toEqual({
        id,
        title: 'My video',
        status: 'processing',
      });
      expect(await statusOf(videoId)).toBe(VideoStatus.PROCESSING);
      const job = await queue.getJob(videoId);
      expect(job?.attemptsMade).toBe(0);
      expect(await job?.getState()).toBe('waiting');
      expect(await queue.getJobCounts('waiting', 'failed')).toEqual({
        waiting: 1,
        failed: 0,
      });
    });

    it('should accept only one of two simultaneous calls', async () => {
      const { id, videoId } = await failedVideo();
      await failJob();

      const responses = await Promise.all([reprocess(id), reprocess(id)]);

      expect(responses.map((res) => res.status).sort()).toEqual([202, 409]);
      expect(await statusOf(videoId)).toBe(VideoStatus.PROCESSING);
      expect(await queue.getJobCounts('waiting')).toEqual({ waiting: 1 });
    });

    it('should return 404 for an unknown video and for another user', async () => {
      const { id, videoId } = await failedVideo();
      const otherToken = await registerAndLogin('other@example.com');

      expect(errorOf(await reprocess(id, otherToken).expect(404))).toBe(
        'VIDEO_NOT_FOUND',
      );
      await reprocess('doesnotexist').expect(404);

      expect(await statusOf(videoId)).toBe(VideoStatus.ERROR);
    });

    it('should return 401 without a token', async () => {
      await reprocess('doesnotexist', null).expect(401);
    });

    it.each([VideoStatus.DRAFT, VideoStatus.PROCESSING, VideoStatus.READY])(
      'should return 409 INVALID_VIDEO_STATUS when the video status is %s',
      async (status) => {
        const { id, videoId } = await failedVideo();
        await videoRepository.update({ id: videoId }, { status });

        const res = await reprocess(id).expect(409);

        expect(errorOf(res)).toBe('INVALID_VIDEO_STATUS');
        expect(await statusOf(videoId)).toBe(status);
      },
    );

    it.each([
      'UPLOAD_SIZE_MISMATCH',
      'UNSUPPORTED_MEDIA_FORMAT',
      'INVALID_MEDIA',
    ])(
      'should return 422 for the permanent failure %s',
      async (failureCode) => {
        const { id, videoId } = await failedVideo(failureCode);

        const res = await reprocess(id).expect(422);

        expect(errorOf(res)).toBe('VIDEO_NOT_REPROCESSABLE');
        expect(await statusOf(videoId)).toBe(VideoStatus.ERROR);
      },
    );

    it('should return 422 when the object is gone from storage', async () => {
      const { id, videoId, location } = await failedVideo();
      await storage.deleteObject(location);
      await queue.obliterate({ force: true });

      const res = await reprocess(id).expect(422);

      expect(errorOf(res)).toBe('VIDEO_NOT_REPROCESSABLE');
      expect(await statusOf(videoId)).toBe(VideoStatus.ERROR);
      expect(await queue.getJob(videoId)).toBeUndefined();
    });

    it('should return 409 VIDEO_JOB_LOCKED and keep the video in error', async () => {
      const { id, videoId } = await failedVideo();
      // Fetching the job by hand leaves it locked, as if a worker held it.
      worker = new Worker(queue.name, null, workerOptions());
      expect((await worker.getNextJob('lock-token'))?.id).toBe(videoId);

      const res = await reprocess(id).expect(409);

      expect(errorOf(res)).toBe('VIDEO_JOB_LOCKED');
      expect(await statusOf(videoId)).toBe(VideoStatus.ERROR);
      expect(await queue.getJobCounts('active', 'waiting')).toEqual({
        active: 1,
        waiting: 0,
      });
    });
  });

  // PostgreSQL rejects a NUL byte in a text parameter.
  describe('id with a NUL byte', () => {
    it.each([
      ['post', 'upload/part-urls', { partNumbers: [1] }],
      ['get', 'upload/parts', undefined],
      ['post', 'upload/complete', { parts: [{ partNumber: 1, etag: 'x' }] }],
      ['delete', 'upload', undefined],
      ['post', 'reprocess', undefined],
    ] as const)(
      'should answer 404 on %s /videos/:id/%s',
      async (method, path, body) => {
        const res = await request(app.getHttpServer())
          [method](`/videos/abc%00def/${path}`)
          .set('Authorization', `Bearer ${accessToken}`)
          .send(body)
          .expect(404);

        expect(res.body).toEqual({
          statusCode: 404,
          error: 'VIDEO_NOT_FOUND',
          message: 'Video not found',
        });
      },
    );
  });
});
