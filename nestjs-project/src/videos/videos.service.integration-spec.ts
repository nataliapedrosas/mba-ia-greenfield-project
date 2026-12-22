import { BullModule, getQueueToken } from '@nestjs/bullmq';
import { ConfigModule, ConfigType } from '@nestjs/config';
import { Test, TestingModule } from '@nestjs/testing';
import { TypeOrmModule } from '@nestjs/typeorm';
import { Queue } from 'bullmq';
import { DataSource, Repository } from 'typeorm';
import { RefreshToken } from '../auth/entities/refresh-token.entity';
import { VerificationToken } from '../auth/entities/verification-token.entity';
import {
  InvalidVideoStatusException,
  UploadExpiredException,
  UploadSizeMismatchException,
  VideoNotFoundException,
} from '../common/exceptions/domain.exception';
import { ChannelsModule } from '../channels/channels.module';
import { Channel } from '../channels/entities/channel.entity';
import { bullRootOptions } from '../config/bull.config';
import queueConfig from '../config/queue.config';
import storageConfig from '../config/storage.config';
import { MultipartUploadNotFoundError } from '../storage/storage.errors';
import { StorageModule } from '../storage/storage.module';
import { StorageService } from '../storage/storage.service';
import {
  cleanAllTables,
  createTestDataSource,
} from '../test/create-test-data-source';
import { putPresignedPart } from '../test/put-presigned-part';
import { User } from '../users/entities/user.entity';
import { Video, VideoStatus } from './entities/video.entity';
import { VIDEO_PROCESSING_QUEUE } from './video-queue.constants';
import { VideoQueueModule } from './video-queue.module';
import { VideoQueueService } from './video-queue.service';
import { VideosService } from './videos.service';
import { videoSourceKey } from './videos.constants';

const ALL_ENTITIES = [User, Channel, RefreshToken, VerificationToken, Video];

describe('VideosService (integration, Postgres + MinIO)', () => {
  let module: TestingModule;
  let service: VideosService;
  let storage: StorageService;
  let dataSource: DataSource;
  let videoRepository: Repository<Video>;
  let config: ConfigType<typeof storageConfig>;
  let queue: Queue;
  let user: User;
  let channel: Channel;

  beforeAll(async () => {
    module = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({
          isGlobal: true,
          load: [storageConfig, queueConfig],
        }),
        BullModule.forRootAsync(bullRootOptions),
        VideoQueueModule,
        TypeOrmModule.forRoot(createTestDataSource(ALL_ENTITIES).options),
        TypeOrmModule.forFeature([Video]),
        ChannelsModule,
        StorageModule,
      ],
      providers: [VideosService],
    }).compile();
    service = module.get(VideosService);
    storage = module.get(StorageService);
    dataSource = module.get(DataSource);
    videoRepository = dataSource.getRepository(Video);
    config = module.get(storageConfig.KEY);
    queue = module.get(getQueueToken(VIDEO_PROCESSING_QUEUE));
    // obliterate() below must never reach the prefix of the Compose worker.
    expect(queue.opts.prefix).toBe('bull-test');
  }, 30000);

  afterAll(async () => {
    await queue.obliterate({ force: true });
    await module.close();
  });

  beforeEach(async () => {
    await cleanAllTables(dataSource);
    await queue.obliterate({ force: true });
    user = await dataSource
      .getRepository(User)
      .save({ email: 'uploader@example.com', password: 'hashed' });
    channel = await dataSource
      .getRepository(Channel)
      .save({ name: 'Uploader', nickname: 'uploader', user_id: user.id });
  });

  afterEach(async () => {
    // Aborting is idempotent on MinIO, so already aborted uploads are fine.
    const videos = await videoRepository.find();
    for (const video of videos) {
      await storage.abortMultipartUpload(
        { bucket: config.bucketOriginals, key: videoSourceKey(video.id) },
        video.upload_id,
      );
    }
  });

  it('should persist the draft in the user channel with the upload id', async () => {
    const result = await service.startUpload(user.id, {
      title: 'First video',
      mimeType: 'video/mp4',
      sizeBytes: 250_000_000,
    });

    const video = await videoRepository.findOneByOrFail({
      public_id: result.id,
    });
    expect(video).toMatchObject({
      channel_id: channel.id,
      title: 'First video',
      status: VideoStatus.DRAFT,
      declared_size_bytes: 250_000_000,
    });
    expect(video.upload_id).toBeTruthy();
    expect(result).toEqual({
      id: video.public_id,
      title: 'First video',
      status: 'draft',
      partSize: 104_857_600,
      partCount: 3,
    });
  });

  it('should leave the multipart open in MinIO under videos/{id}/source', async () => {
    const result = await service.startUpload(user.id, {
      title: 'Multipart',
      mimeType: 'video/webm',
      sizeBytes: 1000,
    });

    const video = await videoRepository.findOneByOrFail({
      public_id: result.id,
    });
    await expect(
      storage.listParts(
        { bucket: config.bucketOriginals, key: videoSourceKey(video.id) },
        video.upload_id,
      ),
    ).resolves.toEqual([]);
  });

  it('should abort the multipart and persist nothing when the insert fails', async () => {
    const abort = jest.spyOn(storage, 'abortMultipartUpload');
    const create = jest.spyOn(storage, 'createMultipartUpload');
    jest
      .spyOn(videoRepository.manager, 'save')
      .mockRejectedValueOnce(new Error('insert failed'));

    await expect(
      service.startUpload(user.id, {
        title: 'Doomed',
        mimeType: 'video/mp4',
        sizeBytes: 1000,
      }),
    ).rejects.toThrow('insert failed');

    expect(await videoRepository.count()).toBe(0);
    expect(abort).toHaveBeenCalledTimes(1);
    const [location, uploadId] = abort.mock.calls[0];
    expect(location).toEqual(create.mock.calls[0][0]);
    // The multipart is gone: listing its parts fails.
    await expect(storage.listParts(location, uploadId)).rejects.toThrow();
    jest.restoreAllMocks();
  });

  describe('upload resumption', () => {
    const startDraft = (sizeBytes = 1000) =>
      service.startUpload(user.id, {
        title: 'Resumable',
        mimeType: 'video/mp4',
        sizeBytes,
      });

    it('should find the video by public id only for its owner', async () => {
      const { id } = await startDraft();
      const stranger = await dataSource
        .getRepository(User)
        .save({ email: 'stranger@example.com', password: 'hashed' });
      await dataSource.getRepository(Channel).save({
        name: 'Stranger',
        nickname: 'stranger',
        user_id: stranger.id,
      });

      const found = await service.findOwnedByPublicId(user.id, id);

      expect(found.public_id).toBe(id);
      await expect(
        service.findOwnedByPublicId(stranger.id, id),
      ).rejects.toBeInstanceOf(VideoNotFoundException);
      await expect(
        service.findOwnedByPublicId(user.id, 'doesnotexist'),
      ).rejects.toBeInstanceOf(VideoNotFoundException);
    });

    it('should issue a URL that uploads a real part, then list it', async () => {
      const { id } = await startDraft();

      const { parts } = await service.createPartUrls(user.id, id, {
        partNumbers: [1],
      });
      const sent = await putPresignedPart(parts[0].url, Buffer.from('abc'));

      expect(sent.status).toBe(200);
      const listed = await service.listUploadedParts(user.id, id);
      expect(listed.parts).toEqual([
        { partNumber: 1, etag: sent.etag, size: 3 },
      ]);
      expect(parts[0].expiresAt.getTime() - Date.now()).toBeGreaterThan(
        55 * 60 * 1000,
      );
    });

    it('should reject a non-draft video before asking the storage', async () => {
      const { id } = await startDraft();
      await videoRepository.update(
        { public_id: id },
        { status: VideoStatus.PROCESSING },
      );
      const listParts = jest.spyOn(storage, 'listParts');

      await expect(
        service.listUploadedParts(user.id, id),
      ).rejects.toBeInstanceOf(InvalidVideoStatusException);
      await expect(
        service.createPartUrls(user.id, id, { partNumbers: [1] }),
      ).rejects.toBeInstanceOf(InvalidVideoStatusException);

      expect(listParts).not.toHaveBeenCalled();
      jest.restoreAllMocks();
    });

    it('should answer upload expired once the multipart is gone from MinIO', async () => {
      const { id } = await startDraft();
      const video = await videoRepository.findOneByOrFail({ public_id: id });
      await storage.abortMultipartUpload(
        { bucket: config.bucketOriginals, key: videoSourceKey(video.id) },
        video.upload_id,
      );

      await expect(
        service.listUploadedParts(user.id, id),
      ).rejects.toBeInstanceOf(UploadExpiredException);
      await expect(
        service.createPartUrls(user.id, id, { partNumbers: [1] }),
      ).rejects.toBeInstanceOf(UploadExpiredException);
    });
  });

  describe('upload completion', () => {
    const content = Buffer.from('video-bytes');

    afterEach(() => {
      jest.restoreAllMocks();
    });

    /** Draft with its single part already uploaded to MinIO. */
    const uploadDraft = async (declaredSize = content.length) => {
      const { id } = await service.startUpload(user.id, {
        title: 'Complete me',
        mimeType: 'video/mp4',
        sizeBytes: declaredSize,
      });
      const { parts } = await service.createPartUrls(user.id, id, {
        partNumbers: [1],
      });
      const sent = await putPresignedPart(parts[0].url, content);
      expect(sent.status).toBe(200);
      const video = await videoRepository.findOneByOrFail({ public_id: id });
      return {
        id,
        video,
        location: {
          bucket: config.bucketOriginals,
          key: videoSourceKey(video.id),
        },
        body: { parts: [{ partNumber: 1, etag: sent.etag }] },
      };
    };
    const statusOf = async (publicId: string) =>
      (await videoRepository.findOneByOrFail({ public_id: publicId })).status;
    const jobCount = async () => (await queue.getJobCounts('waiting')).waiting;

    it('should assemble the object, move to processing and add one job', async () => {
      const { id, video, location, body } = await uploadDraft();

      const result = await service.completeUpload(user.id, id, body);

      expect(result).toEqual({
        id,
        title: 'Complete me',
        status: VideoStatus.PROCESSING,
      });
      expect(await statusOf(id)).toBe(VideoStatus.PROCESSING);
      expect(await storage.headObject(location)).toMatchObject({
        size: content.length,
      });
      expect((await queue.getJob(video.id))?.data).toEqual({
        videoId: video.id,
      });
      expect(await jobCount()).toBe(1);
    });

    it('should process a draft whose multipart was already completed, once', async () => {
      const { id, video, location, body } = await uploadDraft();
      await storage.completeMultipartUpload(
        location,
        video.upload_id,
        body.parts,
      );
      const enqueue = jest.spyOn(module.get(VideoQueueService), 'enqueue');

      const first = await service.completeUpload(user.id, id, body);
      const second = await service.completeUpload(user.id, id, body);

      expect(first.status).toBe(VideoStatus.PROCESSING);
      expect(second).toEqual(first);
      expect(enqueue).toHaveBeenCalledTimes(1);
      expect(await jobCount()).toBe(1);
    });

    it('should serialize simultaneous calls into a single completion', async () => {
      const { id, body } = await uploadDraft();
      const complete = jest.spyOn(storage, 'completeMultipartUpload');
      const enqueue = jest.spyOn(module.get(VideoQueueService), 'enqueue');

      const results = await Promise.all(
        Array.from({ length: 5 }, () =>
          service.completeUpload(user.id, id, body),
        ),
      );

      expect(results.map((r) => r.status)).toEqual(
        Array(5).fill(VideoStatus.PROCESSING),
      );
      expect(complete).toHaveBeenCalledTimes(1);
      expect(enqueue).toHaveBeenCalledTimes(1);
      expect(await jobCount()).toBe(1);
    });

    it('should stay a draft when the enqueue fails, and recover on retry', async () => {
      const { id, body } = await uploadDraft();
      jest
        .spyOn(module.get(VideoQueueService), 'enqueue')
        .mockRejectedValueOnce(new Error('redis down'));

      await expect(service.completeUpload(user.id, id, body)).rejects.toThrow(
        'redis down',
      );
      expect(await statusOf(id)).toBe(VideoStatus.DRAFT);
      expect(await jobCount()).toBe(0);

      const retried = await service.completeUpload(user.id, id, body);

      expect(retried.status).toBe(VideoStatus.PROCESSING);
      expect(await statusOf(id)).toBe(VideoStatus.PROCESSING);
      expect(await jobCount()).toBe(1);
    });

    it('should commit the error state and delete the object on size mismatch', async () => {
      const { id, location, body } = await uploadDraft(content.length + 1);

      await expect(
        service.completeUpload(user.id, id, body),
      ).rejects.toBeInstanceOf(UploadSizeMismatchException);

      const stored = await videoRepository.findOneByOrFail({ public_id: id });
      expect(stored.status).toBe(VideoStatus.ERROR);
      expect(stored.failure_code).toBe('UPLOAD_SIZE_MISMATCH');
      expect(await storage.headObject(location)).toBeNull();
      expect(await jobCount()).toBe(0);
    });
  });

  describe('upload cancellation', () => {
    afterEach(() => {
      jest.restoreAllMocks();
    });

    /** Draft with its single part already uploaded to MinIO. */
    const uploadDraft = async () => {
      const content = Buffer.from('video-bytes');
      const { id } = await service.startUpload(user.id, {
        title: 'Cancel me',
        mimeType: 'video/mp4',
        sizeBytes: content.length,
      });
      const { parts } = await service.createPartUrls(user.id, id, {
        partNumbers: [1],
      });
      const sent = await putPresignedPart(parts[0].url, content);
      expect(sent.status).toBe(200);
      const video = await videoRepository.findOneByOrFail({ public_id: id });
      return {
        id,
        video,
        location: {
          bucket: config.bucketOriginals,
          key: videoSourceKey(video.id),
        },
        body: { parts: [{ partNumber: 1, etag: sent.etag }] },
      };
    };
    const exists = (publicId: string) =>
      videoRepository.existsBy({ public_id: publicId });
    const settledWithin = (promise: Promise<unknown>, ms: number) =>
      Promise.race([
        promise.then(
          () => true,
          () => true,
        ),
        new Promise<boolean>((resolve) => setTimeout(resolve, ms, false)),
      ]);

    it('should remove the record and the open multipart', async () => {
      const { id, video, location } = await uploadDraft();

      await service.cancelUpload(user.id, id);

      expect(await exists(id)).toBe(false);
      await expect(
        storage.listParts(location, video.upload_id),
      ).rejects.toBeInstanceOf(MultipartUploadNotFoundError);
      expect(await storage.headObject(location)).toBeNull();
    });

    it('should delete the object left by a completed multipart', async () => {
      const { id, video, location, body } = await uploadDraft();
      await storage.completeMultipartUpload(
        location,
        video.upload_id,
        body.parts,
      );

      await service.cancelUpload(user.id, id);

      expect(await exists(id)).toBe(false);
      expect(await storage.headObject(location)).toBeNull();
    });

    it('should keep the draft when the storage fails, and finish on retry', async () => {
      const { id } = await uploadDraft();
      jest
        .spyOn(storage, 'deleteObject')
        .mockRejectedValueOnce(new Error('minio down'));

      await expect(service.cancelUpload(user.id, id)).rejects.toThrow(
        'minio down',
      );
      expect(await exists(id)).toBe(true);

      await service.cancelUpload(user.id, id);

      expect(await exists(id)).toBe(false);
    });

    it('should make a completion wait, then answer not found', async () => {
      const { id, location, body } = await uploadDraft();
      let completion: Promise<unknown> | undefined;
      let ranDuringCancel: boolean | undefined;
      jest
        .spyOn(storage, 'deleteObject')
        .mockImplementationOnce(async (target) => {
          completion = service.completeUpload(user.id, id, body);
          ranDuringCancel = await settledWithin(completion, 500);
          // The one-off implementation is spent: this reaches the real method.
          await storage.deleteObject(target);
        });

      await service.cancelUpload(user.id, id);

      expect(ranDuringCancel).toBe(false);
      await expect(completion).rejects.toBeInstanceOf(VideoNotFoundException);
      expect(await storage.headObject(location)).toBeNull();
      expect((await queue.getJobCounts('waiting')).waiting).toBe(0);
    });

    it('should wait for a completion, then refuse to cancel', async () => {
      const { id, location, body } = await uploadDraft();
      const queueService = module.get(VideoQueueService);
      let cancellation: Promise<unknown> | undefined;
      let ranDuringCompletion: boolean | undefined;
      jest
        .spyOn(queueService, 'enqueue')
        .mockImplementationOnce(async (videoId) => {
          cancellation = service.cancelUpload(user.id, id);
          ranDuringCompletion = await settledWithin(cancellation, 500);
          await queueService.enqueue(videoId);
        });

      await service.completeUpload(user.id, id, body);

      expect(ranDuringCompletion).toBe(false);
      await expect(cancellation).rejects.toBeInstanceOf(
        InvalidVideoStatusException,
      );
      expect(await exists(id)).toBe(true);
      expect(await storage.headObject(location)).not.toBeNull();
    });
  });
});
