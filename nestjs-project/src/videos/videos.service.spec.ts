import { Test } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import { QueryFailedError } from 'typeorm';
import { ChannelsService } from '../channels/channels.service';
import storageConfig from '../config/storage.config';
import { StorageService } from '../storage/storage.service';
import type { CreateVideoDto } from './dto/create-video.dto';
import { Video, VideoStatus } from './entities/video.entity';
import {
  PUBLIC_ID_MAX_ATTEMPTS,
  UPLOAD_PART_SIZE_BYTES,
} from './videos.constants';
import { VideosService } from './videos.service';

const CHANNEL_ID = 'channel-1';
const UPLOAD_ID = 'upload-1';

function publicIdCollision(): QueryFailedError {
  const driverError = Object.assign(new Error('duplicate key'), {
    code: '23505',
    detail: 'Key (public_id)=(abc) already exists.',
  });
  return new QueryFailedError('INSERT', [], driverError);
}

describe('VideosService', () => {
  let service: VideosService;
  const repository = {
    create: jest.fn((data: Partial<Video>) => data as Video),
    save: jest.fn((video: Video) => Promise.resolve(video)),
  };
  const channelsService = { findByUserId: jest.fn() };
  const storageService = {
    createMultipartUpload: jest.fn(),
    abortMultipartUpload: jest.fn(),
  };

  const dto = (sizeBytes: number): CreateVideoDto => ({
    title: 'My video',
    mimeType: 'video/mp4',
    sizeBytes,
  });

  beforeEach(async () => {
    jest.clearAllMocks();
    channelsService.findByUserId.mockResolvedValue({ id: CHANNEL_ID });
    storageService.createMultipartUpload.mockResolvedValue(UPLOAD_ID);
    storageService.abortMultipartUpload.mockResolvedValue(undefined);

    const module = await Test.createTestingModule({
      providers: [
        VideosService,
        { provide: getRepositoryToken(Video), useValue: repository },
        { provide: ChannelsService, useValue: channelsService },
        { provide: StorageService, useValue: storageService },
        {
          provide: storageConfig.KEY,
          useValue: { bucketOriginals: 'video-originals' },
        },
      ],
    }).compile();
    service = module.get(VideosService);
  });

  describe('startUpload', () => {
    it.each([
      [1, 1],
      [UPLOAD_PART_SIZE_BYTES, 1],
      [UPLOAD_PART_SIZE_BYTES + 1, 2],
      [10_000_000_000, 96],
    ])('should compute partCount for %d bytes as %d', async (size, count) => {
      const result = await service.startUpload('user-1', dto(size));

      expect(result.partCount).toBe(count);
      expect(result.partSize).toBe(UPLOAD_PART_SIZE_BYTES);
    });

    it('should return only public fields of the draft', async () => {
      const result = await service.startUpload('user-1', dto(1000));

      expect(Object.keys(result).sort()).toEqual(
        ['id', 'partCount', 'partSize', 'status', 'title'].sort(),
      );
      expect(result.status).toBe(VideoStatus.DRAFT);
      expect(result.id).toMatch(/^[A-Za-z0-9_-]{11}$/);
    });

    it('should open the multipart at videos/{id}/source and store its upload id', async () => {
      await service.startUpload('user-1', dto(1000));

      const created = repository.create.mock.calls[0][0];
      expect(storageService.createMultipartUpload).toHaveBeenCalledWith(
        {
          bucket: 'video-originals',
          key: `videos/${created.id}/source`,
        },
        'video/mp4',
      );
      expect(created).toMatchObject({
        channel_id: CHANNEL_ID,
        upload_id: UPLOAD_ID,
        declared_size_bytes: 1000,
        status: VideoStatus.DRAFT,
      });
    });

    it('should retry with a new public id when it collides', async () => {
      repository.save
        .mockRejectedValueOnce(publicIdCollision())
        .mockRejectedValueOnce(publicIdCollision());

      await service.startUpload('user-1', dto(1000));

      expect(repository.save).toHaveBeenCalledTimes(3);
      const ids = repository.create.mock.calls.map((c) => c[0].public_id);
      expect(new Set(ids).size).toBe(3);
      expect(storageService.abortMultipartUpload).not.toHaveBeenCalled();
    });

    it('should give up after the attempt limit and abort the multipart', async () => {
      repository.save.mockRejectedValue(publicIdCollision());

      await expect(service.startUpload('user-1', dto(1000))).rejects.toThrow(
        QueryFailedError,
      );

      expect(repository.save).toHaveBeenCalledTimes(PUBLIC_ID_MAX_ATTEMPTS);
      expect(storageService.abortMultipartUpload).toHaveBeenCalledTimes(1);
    });

    it('should abort the multipart and rethrow when the insert fails', async () => {
      const failure = new Error('db down');
      repository.save.mockRejectedValueOnce(failure);

      await expect(service.startUpload('user-1', dto(1000))).rejects.toBe(
        failure,
      );

      expect(repository.save).toHaveBeenCalledTimes(1);
      expect(storageService.abortMultipartUpload).toHaveBeenCalledWith(
        expect.objectContaining({ bucket: 'video-originals' }),
        UPLOAD_ID,
      );
    });

    it('should rethrow the insert error even when the abort fails', async () => {
      const failure = new Error('db down');
      repository.save.mockRejectedValueOnce(failure);
      storageService.abortMultipartUpload.mockRejectedValueOnce(
        new Error('minio down'),
      );

      await expect(service.startUpload('user-1', dto(1000))).rejects.toBe(
        failure,
      );
    });

    it('should not open a multipart when the user has no channel', async () => {
      channelsService.findByUserId.mockResolvedValueOnce(null);

      await expect(service.startUpload('user-1', dto(1000))).rejects.toThrow(
        'Channel not found',
      );

      expect(storageService.createMultipartUpload).not.toHaveBeenCalled();
    });
  });
});
