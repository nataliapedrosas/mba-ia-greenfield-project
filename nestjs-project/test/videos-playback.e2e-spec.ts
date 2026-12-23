import { INestApplication, ValidationPipe } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { Test } from '@nestjs/testing';
import { ThrottlerStorage, ThrottlerStorageService } from '@nestjs/throttler';
import { execFile } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import request from 'supertest';
import { App } from 'supertest/types';
import { DataSource, Repository } from 'typeorm';
import { AppModule } from '../src/app.module';
import { AuthService } from '../src/auth/auth.service';
import { DomainExceptionFilter } from '../src/common/filters/domain-exception.filter';
import { ValidationExceptionFilter } from '../src/common/filters/validation-exception.filter';
import { MailService } from '../src/mail/mail.service';
import { StorageService } from '../src/storage/storage.service';
import { buildSwaggerDocument } from '../src/swagger/swagger-document';
import { cleanAllTables } from '../src/test/create-test-data-source';
import { Video, VideoStatus } from '../src/videos/entities/video.entity';
import {
  videoSourceKey,
  videoThumbnailKey,
} from '../src/videos/videos.constants';

interface VideoBody {
  id: string;
  title: string;
  status: string;
  failureCode?: string;
  thumbnailUrl: string | null;
  thumbnailUrlExpiresAt: string | null;
  createdAt: string;
  updatedAt: string;
}

interface MediaUrlBody {
  url: string;
  expiresAt: string;
}

const NOT_FOUND = {
  statusCode: 404,
  error: 'VIDEO_NOT_FOUND',
  message: 'Video not found',
};

const NO_MEDIA = {
  duration: null,
  width: null,
  height: null,
  videoCodec: null,
  audioCodec: null,
  container: null,
  sizeBytes: null,
  thumbnailUrl: null,
  thumbnailUrlExpiresAt: null,
};

const MEDIA = {
  duration: 12.5,
  width: 1920,
  height: 1080,
  video_codec: 'h264',
  audio_codec: 'aac',
  container: 'mov,mp4,m4a,3gp,3g2,mj2',
  size_bytes: 1000,
};

const NOT_READY = [
  VideoStatus.DRAFT,
  VideoStatus.PROCESSING,
  VideoStatus.ERROR,
];

describe('Video playback (e2e)', () => {
  let app: INestApplication<App>;
  let dataSource: DataSource;
  let videoRepository: Repository<Video>;
  let storage: StorageService;
  let throttlerStorage: ThrottlerStorageService;
  let ownerToken: string;
  let otherToken: string;
  let fixtures: string;
  let thumbnailPath: string;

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

  const get = (id: string, token?: string) => {
    const req = request(app.getHttpServer()).get(`/videos/${id}`);
    if (token) req.set('Authorization', `Bearer ${token}`);
    return req;
  };

  /** A draft created through the API, then moved to the wanted state. */
  async function createVideo(
    status: VideoStatus,
    change: Partial<Video> = {},
  ): Promise<Video> {
    const res = await request(app.getHttpServer())
      .post('/videos')
      .set('Authorization', `Bearer ${ownerToken}`)
      .send({ title: 'My video', mimeType: 'video/mp4', sizeBytes: 1000 })
      .expect(201);
    const { id } = res.body as VideoBody;
    const video = await videoRepository.findOneByOrFail({ public_id: id });
    await videoRepository.update(video.id, { status, ...change });
    return videoRepository.findOneByOrFail({ id: video.id });
  }

  async function createReadyVideo(): Promise<Video> {
    const video = await createVideo(VideoStatus.READY, MEDIA);
    await storage.uploadFile(
      { bucket: 'video-thumbnails', key: videoThumbnailKey(video.id) },
      thumbnailPath,
      'image/jpeg',
    );
    return video;
  }

  beforeAll(async () => {
    fixtures = await mkdtemp(join(tmpdir(), 'playback-e2e-'));
    thumbnailPath = join(fixtures, 'thumbnail.jpg');
    await promisify(execFile)('ffmpeg', [
      ...['-hide_banner', '-loglevel', 'error'],
      ...['-f', 'lavfi', '-i', 'testsrc=size=160x90', '-frames:v', '1'],
      thumbnailPath,
    ]);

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
    throttlerStorage =
      moduleFixture.get<ThrottlerStorageService>(ThrottlerStorage);
  });

  afterAll(async () => {
    await app.close();
    await rm(fixtures, { recursive: true, force: true });
  });

  beforeEach(async () => {
    await cleanAllTables(dataSource);
    resetThrottler();
    ownerToken = await registerAndLogin('owner@example.com');
    otherToken = await registerAndLogin('other@example.com');
    resetThrottler();
  });

  afterEach(async () => {
    // Do not leave multipart uploads or objects behind in MinIO.
    for (const video of await videoRepository.find()) {
      await storage.abortMultipartUpload(
        { bucket: 'video-originals', key: videoSourceKey(video.id) },
        video.upload_id,
      );
      await storage.deleteObject({
        bucket: 'video-originals',
        key: videoSourceKey(video.id),
      });
      await storage.deleteObject({
        bucket: 'video-thumbnails',
        key: videoThumbnailKey(video.id),
      });
    }
    jest.restoreAllMocks();
  });

  describe('GET /videos/:id', () => {
    it.each([
      ['without a token', () => undefined],
      ['with the token of another user', () => otherToken],
      ['with the token of the owner', () => ownerToken],
    ])('should return a ready video %s', async (_who, token) => {
      const video = await createReadyVideo();

      const res = await get(video.public_id, token()).expect(200);

      const body = res.body as VideoBody;
      expect(body).toEqual({
        id: video.public_id,
        title: 'My video',
        status: 'ready',
        duration: 12.5,
        width: 1920,
        height: 1080,
        videoCodec: 'h264',
        audioCodec: 'aac',
        container: 'mov,mp4,m4a,3gp,3g2,mj2',
        sizeBytes: 1000,
        createdAt: video.created_at.toISOString(),
        updatedAt: video.updated_at.toISOString(),
        thumbnailUrl: expect.stringContaining(
          `/video-thumbnails/videos/${video.id}/thumbnail.jpg`,
        ) as string,
        thumbnailUrlExpiresAt: expect.any(String) as string,
      });
      expect(JSON.stringify(body)).not.toContain(video.upload_id);
    });

    it('should return a thumbnail URL that downloads a JPEG and expires in 1h', async () => {
      const video = await createReadyVideo();

      const before = Date.now();
      const res = await get(video.public_id).expect(200);
      const body = res.body as VideoBody;

      const remaining = Date.parse(body.thumbnailUrlExpiresAt!) - before;
      expect(remaining).toBeGreaterThan(3590 * 1000);
      expect(remaining).toBeLessThanOrEqual(3600 * 1000);
      const download = await fetch(body.thumbnailUrl!);
      expect(download.status).toBe(200);
      expect(download.headers.get('content-type')).toBe('image/jpeg');
      expect(Buffer.from(await download.arrayBuffer())).toEqual(
        await readFile(thumbnailPath),
      );
    });

    it('should return a ready video without audio with a null audioCodec', async () => {
      const video = await createVideo(VideoStatus.READY, {
        ...MEDIA,
        audio_codec: null,
      });

      const res = await get(video.public_id).expect(200);

      expect(res.body).toMatchObject({ audioCodec: null, videoCodec: 'h264' });
    });

    it.each(NOT_READY)(
      'should return a %s video to the owner with null media fields',
      async (status) => {
        const video = await createVideo(status);

        const res = await get(video.public_id, ownerToken).expect(200);

        expect(res.body).toMatchObject({ status, ...NO_MEDIA });
      },
    );

    it.each(NOT_READY)(
      'should answer 404 for a %s video without a token or to another user',
      async (status) => {
        const video = await createVideo(status);

        const anonymous = await get(video.public_id).expect(404);
        const other = await get(video.public_id, otherToken).expect(404);

        expect(anonymous.body).toEqual(NOT_FOUND);
        expect(other.body).toEqual(NOT_FOUND);
      },
    );

    it('should answer an unknown id the same way, for every caller', async () => {
      for (const token of [undefined, ownerToken, otherToken]) {
        const res = await get('unknownid00', token).expect(404);

        expect(res.body).toEqual(NOT_FOUND);
      }
    });

    // PostgreSQL rejects a NUL byte in a text parameter.
    it.each(['%00', 'abc%00def'])(
      'should answer 404 for an id with a NUL byte (%s), for every caller',
      async (id) => {
        for (const token of [undefined, ownerToken]) {
          const res = await get(id, token).expect(404);

          expect(res.body).toEqual(NOT_FOUND);
        }
      },
    );

    it('should send failureCode only to the owner of a video in error', async () => {
      const video = await createVideo(VideoStatus.ERROR, {
        failure_code: 'PROCESSING_RETRIES_EXHAUSTED',
        failure_message: 'internal detail',
      });

      const res = await get(video.public_id, ownerToken).expect(200);

      expect((res.body as VideoBody).failureCode).toBe(
        'PROCESSING_RETRIES_EXHAUSTED',
      );
      expect(JSON.stringify(res.body)).not.toContain('internal detail');
    });

    it('should leave failureCode out of a ready video, for every caller', async () => {
      const video = await createVideo(VideoStatus.READY, {
        ...MEDIA,
        failure_code: 'PROCESSING_RETRIES_EXHAUSTED',
      });

      for (const token of [undefined, ownerToken, otherToken]) {
        const res = await get(video.public_id, token).expect(200);

        expect(res.body).not.toHaveProperty('failureCode');
      }
    });

    // A ready video is public, so a 401 here can only come from the token.
    it.each([
      ['a malformed token', () => Promise.resolve('Bearer not-a-jwt')],
      ['another scheme', () => Promise.resolve('Basic dXNlcjpwYXNz')],
      ['an empty header', () => Promise.resolve('')],
      [
        'an expired token',
        async () => {
          const token = await app
            .get(JwtService)
            .signAsync(
              { sub: 'user-1', email: 'owner@example.com' },
              { expiresIn: -10 },
            );
          return `Bearer ${token}`;
        },
      ],
    ])('should answer 401 for %s', async (_name, header) => {
      const video = await createReadyVideo();

      await get(video.public_id)
        .set('Authorization', await header())
        .expect(401);
    });

    it('should document the token as optional', () => {
      const operation = buildSwaggerDocument(app).paths['/videos/{id}'].get;

      expect(operation?.security).toEqual(
        expect.arrayContaining([{}, { 'access-token': [] }]),
      );
    });
  });

  describe.each([
    ['stream', 6 * 3600],
    ['download', 3600],
  ])('GET /videos/:id/%s', (route, lifetime) => {
    const media = (id: string, token?: string) => {
      const req = request(app.getHttpServer()).get(`/videos/${id}/${route}`);
      if (token) req.set('Authorization', `Bearer ${token}`);
      return req;
    };

    it.each([
      ['without a token', () => undefined],
      ['with the token of the owner', () => ownerToken],
      ['with the token of another user', () => otherToken],
    ])(
      'should return only a signed URL of the original %s',
      async (_who, token) => {
        const video = await createVideo(VideoStatus.READY, MEDIA);

        const before = Date.now();
        const res = await media(video.public_id, token()).expect(200);

        const body = res.body as MediaUrlBody;
        expect(Object.keys(body).sort()).toEqual(['expiresAt', 'url']);
        // The storage, not the API, serves the file.
        const url = new URL(body.url);
        expect(url.host).toBe('minio:9000');
        expect(url.pathname).toBe(
          `/video-originals/${videoSourceKey(video.id)}`,
        );
        expect(url.searchParams.get('X-Amz-Expires')).toBe(String(lifetime));
        const remaining = Date.parse(body.expiresAt) - before;
        expect(remaining).toBeGreaterThan((lifetime - 10) * 1000);
        expect(remaining).toBeLessThanOrEqual(lifetime * 1000);
      },
    );

    it.each(NOT_READY)(
      'should answer 404 for a %s video, to its owner too',
      async (status) => {
        const video = await createVideo(status);

        for (const token of [undefined, ownerToken, otherToken]) {
          const res = await media(video.public_id, token).expect(404);

          expect(res.body).toEqual(NOT_FOUND);
        }
      },
    );

    it.each(['unknownid00', '%00', 'abc%00def'])(
      'should answer 404 for the id %s, for every caller',
      async (id) => {
        for (const token of [undefined, ownerToken, otherToken]) {
          const res = await media(id, token).expect(404);

          expect(res.body).toEqual(NOT_FOUND);
        }
      },
    );

    // A ready video is public, so a 401 here can only come from the token.
    it.each([
      ['a malformed token', () => Promise.resolve('Bearer not-a-jwt')],
      ['an empty header', () => Promise.resolve('')],
      [
        'an expired token',
        async () => {
          const token = await app
            .get(JwtService)
            .signAsync(
              { sub: 'user-1', email: 'owner@example.com' },
              { expiresIn: -10 },
            );
          return `Bearer ${token}`;
        },
      ],
    ])('should answer 401 for %s', async (_name, header) => {
      const video = await createVideo(VideoStatus.READY, MEDIA);

      await media(video.public_id)
        .set('Authorization', await header())
        .expect(401);
    });

    it('should document the token as optional', () => {
      const path = buildSwaggerDocument(app).paths[`/videos/{id}/${route}`];

      expect(path?.get?.security).toEqual(
        expect.arrayContaining([{}, { 'access-token': [] }]),
      );
    });
  });

  describe('media served by the storage', () => {
    // The content is opaque to the API and the storage, so random bytes do.
    const content = randomBytes(256 * 1024);

    async function createStoredVideo(
      change: Partial<Video> = {},
    ): Promise<Video> {
      const video = await createVideo(VideoStatus.READY, {
        ...MEDIA,
        ...change,
      });
      const path = join(fixtures, 'source.bin');
      await writeFile(path, content);
      await storage.uploadFile(
        { bucket: 'video-originals', key: videoSourceKey(video.id) },
        path,
        'video/mp4',
      );
      return video;
    }

    async function mediaUrl(video: Video, route: string): Promise<string> {
      const res = await request(app.getHttpServer())
        .get(`/videos/${video.public_id}/${route}`)
        .expect(200);
      return (res.body as MediaUrlBody).url;
    }

    it.each([
      ['bytes=0-99', 0, 99],
      ['bytes=1000-4999', 1000, 4999],
      ['bytes=-500', content.length - 500, content.length - 1],
    ])(
      'should answer 206 with only the bytes asked by Range %s on the stream URL',
      async (range, first, last) => {
        const video = await createStoredVideo();

        const response = await fetch(await mediaUrl(video, 'stream'), {
          headers: { Range: range },
        });

        expect(response.status).toBe(206);
        expect(response.headers.get('content-range')).toBe(
          `bytes ${first}-${last}/${content.length}`,
        );
        const bytes = Buffer.from(await response.arrayBuffer());
        expect(bytes.equals(content.subarray(first, last + 1))).toBe(true);
      },
    );

    it('should deliver the whole file as an attachment named after the title', async () => {
      const video = await createStoredVideo({ title: "Ação: it's (1) 日" });

      const response = await fetch(await mediaUrl(video, 'download'));

      expect(response.status).toBe(200);
      expect(response.headers.get('content-disposition')).toBe(
        `attachment; filename="Acao it's (1) _.mp4"; ` +
          "filename*=UTF-8''A%C3%A7%C3%A3o%20it%27s%20%281%29%20%E6%97%A5.mp4",
      );
      const bytes = Buffer.from(await response.arrayBuffer());
      expect(bytes.equals(content)).toBe(true);
    });
  });
});
