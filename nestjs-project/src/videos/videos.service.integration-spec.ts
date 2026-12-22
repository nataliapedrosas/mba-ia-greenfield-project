import { ConfigModule, ConfigType } from '@nestjs/config';
import { Test, TestingModule } from '@nestjs/testing';
import { TypeOrmModule } from '@nestjs/typeorm';
import { DataSource, Repository } from 'typeorm';
import { RefreshToken } from '../auth/entities/refresh-token.entity';
import { VerificationToken } from '../auth/entities/verification-token.entity';
import {
  InvalidVideoStatusException,
  UploadExpiredException,
  VideoNotFoundException,
} from '../common/exceptions/domain.exception';
import { ChannelsModule } from '../channels/channels.module';
import { Channel } from '../channels/entities/channel.entity';
import storageConfig from '../config/storage.config';
import { StorageModule } from '../storage/storage.module';
import { StorageService } from '../storage/storage.service';
import {
  cleanAllTables,
  createTestDataSource,
} from '../test/create-test-data-source';
import { putPresignedPart } from '../test/put-presigned-part';
import { User } from '../users/entities/user.entity';
import { Video, VideoStatus } from './entities/video.entity';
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
  let user: User;
  let channel: Channel;

  beforeAll(async () => {
    module = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({ isGlobal: true, load: [storageConfig] }),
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
  }, 30000);

  afterAll(async () => {
    await module.close();
  });

  beforeEach(async () => {
    await cleanAllTables(dataSource);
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
});
