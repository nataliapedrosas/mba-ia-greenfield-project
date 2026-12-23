import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { promisify } from 'node:util';
import request from 'supertest';
import { App } from 'supertest/types';
import { DataSource } from 'typeorm';
import { AppModule } from '../src/app.module';
import { AuthService } from '../src/auth/auth.service';
import { DomainExceptionFilter } from '../src/common/filters/domain-exception.filter';
import { ValidationExceptionFilter } from '../src/common/filters/validation-exception.filter';
import { MailService } from '../src/mail/mail.service';
import { StorageService } from '../src/storage/storage.service';
import { cleanAllTables } from '../src/test/create-test-data-source';
import { putPresignedPart } from '../src/test/put-presigned-part';
import { Video } from '../src/videos/entities/video.entity';
import {
  videoSourceKey,
  videoThumbnailKey,
} from '../src/videos/videos.constants';
import { WorkerModule } from '../src/worker.module';

interface PartUrlsBody {
  parts: { partNumber: number; url: string }[];
}

interface UploadedPartsBody {
  parts: { partNumber: number; etag: string; size: number }[];
}

interface VideoBody {
  status: string;
  thumbnailUrl: string;
}

// Each poll counts against the limit of the route (100 req/60s).
const POLL_INTERVAL_MS = 1000;
const PROCESSING_TIMEOUT_MS = 45_000;

describe('Video flow, from upload to playback (e2e)', () => {
  let app: INestApplication<App>;
  let worker: TestingModule;
  let dataSource: DataSource;
  let storage: StorageService;
  let fixtures: string;
  let source: Buffer;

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

  async function waitUntilProcessed(
    id: string,
    token: string,
  ): Promise<VideoBody> {
    const deadline = Date.now() + PROCESSING_TIMEOUT_MS;
    while (Date.now() < deadline) {
      const res = await request(app.getHttpServer())
        .get(`/videos/${id}`)
        .set('Authorization', `Bearer ${token}`)
        .expect(200);
      const video = res.body as VideoBody;
      if (video.status !== 'processing') return video;
      await sleep(POLL_INTERVAL_MS);
    }
    throw new Error('The video was not processed in time');
  }

  beforeAll(async () => {
    fixtures = await mkdtemp(join(tmpdir(), 'flow-e2e-'));
    const path = join(fixtures, 'video.mp4');
    await promisify(execFile)('ffmpeg', [
      ...['-hide_banner', '-loglevel', 'error'],
      ...['-f', 'lavfi', '-i', 'testsrc=size=160x90:rate=10:d=2'],
      ...['-f', 'lavfi', '-i', 'sine=duration=2'],
      ...['-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac'],
      path,
    ]);
    source = await readFile(path);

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
    storage = moduleFixture.get(StorageService);
    await cleanAllTables(dataSource);

    worker = await Test.createTestingModule({
      imports: [WorkerModule],
    }).compile();
    await worker.init();
  });

  afterAll(async () => {
    // The worker goes first, so it is not processing while the data is removed.
    await worker?.close();
    for (const video of await dataSource.getRepository(Video).find()) {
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
    await cleanAllTables(dataSource);
    await app.close();
    await rm(fixtures, { recursive: true, force: true });
  });

  it('should upload, process, play and download a real video', async () => {
    const token = await registerAndLogin('flow@example.com');
    const authorization = `Bearer ${token}`;
    const server = app.getHttpServer();

    const started = await request(server)
      .post('/videos')
      .set('Authorization', authorization)
      .send({
        title: 'My flow video',
        mimeType: 'video/mp4',
        sizeBytes: source.length,
      })
      .expect(201);
    expect(started.body).toMatchObject({ status: 'draft', partCount: 1 });
    const { id } = started.body as { id: string };

    const signed = await request(server)
      .post(`/videos/${id}/upload/part-urls`)
      .set('Authorization', authorization)
      .send({ partNumbers: [1] })
      .expect(200);
    const [{ url }] = (signed.body as PartUrlsBody).parts;
    expect((await putPresignedPart(url, source)).status).toBe(200);

    const listed = await request(server)
      .get(`/videos/${id}/upload/parts`)
      .set('Authorization', authorization)
      .expect(200);
    const { parts } = listed.body as UploadedPartsBody;
    expect(parts).toHaveLength(1);
    expect(parts[0]).toMatchObject({ partNumber: 1, size: source.length });

    const completed = await request(server)
      .post(`/videos/${id}/upload/complete`)
      .set('Authorization', authorization)
      .send({ parts: [{ partNumber: 1, etag: parts[0].etag }] })
      .expect(202);
    expect(completed.body).toMatchObject({ status: 'processing' });

    expect((await waitUntilProcessed(id, token)).status).toBe('ready');

    // From here on, anonymous: a ready video needs no token.
    const resource = await request(server).get(`/videos/${id}`).expect(200);
    expect(resource.body).toMatchObject({
      id,
      title: 'My flow video',
      status: 'ready',
      width: 160,
      height: 90,
      videoCodec: 'h264',
      audioCodec: 'aac',
      sizeBytes: source.length,
    });
    const thumbnail = await fetch((resource.body as VideoBody).thumbnailUrl);
    expect(thumbnail.status).toBe(200);
    expect(thumbnail.headers.get('content-type')).toBe('image/jpeg');

    const stream = await request(server)
      .get(`/videos/${id}/stream`)
      .expect(200);
    const range = await fetch((stream.body as { url: string }).url, {
      headers: { Range: 'bytes=0-99' },
    });
    expect(range.status).toBe(206);
    expect(Buffer.from(await range.arrayBuffer())).toEqual(
      source.subarray(0, 100),
    );

    const download = await request(server)
      .get(`/videos/${id}/download`)
      .expect(200);
    const file = await fetch((download.body as { url: string }).url);
    expect(file.status).toBe(200);
    expect(file.headers.get('content-disposition')).toBe(
      `attachment; filename="My flow video.mp4"; filename*=UTF-8''My%20flow%20video.mp4`,
    );
    expect(Buffer.from(await file.arrayBuffer())).toEqual(source);
  });
});
