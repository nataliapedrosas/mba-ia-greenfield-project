import { INestApplication, ValidationPipe } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { ThrottlerStorage, ThrottlerStorageService } from '@nestjs/throttler';
import request from 'supertest';
import { App } from 'supertest/types';
import { DataSource, Repository } from 'typeorm';
import { AppModule } from '../src/app.module';
import { AuthService } from '../src/auth/auth.service';
import { DomainExceptionFilter } from '../src/common/filters/domain-exception.filter';
import { ValidationExceptionFilter } from '../src/common/filters/validation-exception.filter';
import { MailService } from '../src/mail/mail.service';
import { StorageService } from '../src/storage/storage.service';
import { cleanAllTables } from '../src/test/create-test-data-source';
import { Video } from '../src/videos/entities/video.entity';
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

describe('POST /videos (e2e)', () => {
  let app: INestApplication<App>;
  let dataSource: DataSource;
  let videoRepository: Repository<Video>;
  let storage: StorageService;
  let throttlerStorage: ThrottlerStorageService;
  let accessToken: string;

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
    throttlerStorage =
      moduleFixture.get<ThrottlerStorageService>(ThrottlerStorage);
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(async () => {
    await cleanAllTables(dataSource);
    throttlerStorage.storage.clear();
    accessToken = await registerAndLogin('uploader@example.com');
    throttlerStorage.storage.clear();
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
});
