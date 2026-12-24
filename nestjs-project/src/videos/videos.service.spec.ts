import { Logger } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import { QueryFailedError } from 'typeorm';
import { ChannelsService } from '../channels/channels.service';
import {
  InvalidUploadPartsException,
  InvalidVideoStatusException,
  StorageUnavailableException,
  UploadExpiredException,
  UploadSizeMismatchException,
  VideoJobLockedException,
  VideoQueueUnavailableException,
  VideoNotFoundException,
  VideoNotReprocessableException,
} from '../common/exceptions/domain.exception';
import storageConfig from '../config/storage.config';
import {
  InvalidPartListError,
  MultipartUploadNotFoundError,
  StorageUnavailableError,
} from '../storage/storage.errors';
import { StorageService } from '../storage/storage.service';
import type { CreateVideoDto } from './dto/create-video.dto';
import { Video, VideoStatus } from './entities/video.entity';
import {
  PUBLIC_ID_MAX_ATTEMPTS,
  UPLOAD_PART_SIZE_BYTES,
} from './videos.constants';
import {
  VideoJobLockedError,
  VideoQueueUnavailableError,
} from './video-queue.errors';
import { VideoQueueService } from './video-queue.service';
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
  const manager = { findOne: jest.fn(), update: jest.fn(), delete: jest.fn() };
  let committed: boolean;
  const repository = {
    manager: {
      transaction: jest.fn(
        async (work: (m: typeof manager) => Promise<unknown>) => {
          const result = await work(manager);
          committed = true;
          return result;
        },
      ),
    },
    create: jest.fn((data: Partial<Video>) => data as Video),
    save: jest.fn((video: Video) => Promise.resolve(video)),
    findOne: jest.fn(),
  };
  const channelsService = { findByUserId: jest.fn() };
  const storageService = {
    createMultipartUpload: jest.fn(),
    abortMultipartUpload: jest.fn(),
    listParts: jest.fn(),
    createPartUploadUrl: jest.fn(),
    completeMultipartUpload: jest.fn(),
    createDownloadUrl: jest.fn(),
    headObject: jest.fn(),
    deleteObject: jest.fn(),
  };
  const videoQueueService = { enqueue: jest.fn(), requeue: jest.fn() };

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
        { provide: VideoQueueService, useValue: videoQueueService },
        {
          provide: storageConfig.KEY,
          useValue: {
            bucketOriginals: 'video-originals',
            bucketThumbnails: 'video-thumbnails',
          },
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

  describe('upload resumption', () => {
    const draft = {
      id: 'internal-uuid',
      public_id: 'abcdefghijk',
      status: VideoStatus.DRAFT,
      upload_id: UPLOAD_ID,
    } as Video;

    beforeEach(() => {
      repository.findOne.mockResolvedValue(draft);
      storageService.listParts.mockResolvedValue([]);
      storageService.createPartUploadUrl.mockImplementation(
        (_location: unknown, _uploadId: string, partNumber: number) =>
          Promise.resolve({
            url: `https://signed/${partNumber}`,
            expiresAt: new Date('2030-01-01T01:00:00.000Z'),
          }),
      );
    });

    describe('findOwnedByPublicId', () => {
      it('should look the video up by public id restricted to the owner', async () => {
        await service.findOwnedByPublicId('user-1', 'abcdefghijk');

        expect(repository.findOne).toHaveBeenCalledWith({
          where: { public_id: 'abcdefghijk', channel: { user_id: 'user-1' } },
        });
      });

      it('should throw VIDEO_NOT_FOUND when there is no video for the owner', async () => {
        repository.findOne.mockResolvedValueOnce(null);

        await expect(
          service.findOwnedByPublicId('user-1', 'abcdefghijk'),
        ).rejects.toBeInstanceOf(VideoNotFoundException);
      });
    });

    describe.each([
      [
        'createPartUrls',
        () =>
          service.createPartUrls('user-1', 'abcdefghijk', { partNumbers: [1] }),
      ],
      [
        'listUploadedParts',
        () => service.listUploadedParts('user-1', 'abcdefghijk'),
      ],
    ])('%s checks', (_name, call) => {
      it('should answer 404 before touching the storage when the video is not the owner’s', async () => {
        repository.findOne.mockResolvedValueOnce(null);

        await expect(call()).rejects.toBeInstanceOf(VideoNotFoundException);

        expect(storageService.listParts).not.toHaveBeenCalled();
      });

      it.each([VideoStatus.PROCESSING, VideoStatus.READY, VideoStatus.ERROR])(
        'should answer 409 without listParts when status is %s',
        async (status) => {
          repository.findOne.mockResolvedValueOnce({ ...draft, status });

          await expect(call()).rejects.toBeInstanceOf(
            InvalidVideoStatusException,
          );

          expect(storageService.listParts).not.toHaveBeenCalled();
          expect(storageService.createPartUploadUrl).not.toHaveBeenCalled();
        },
      );

      it('should answer 410 when the multipart no longer exists', async () => {
        storageService.listParts.mockRejectedValueOnce(
          new MultipartUploadNotFoundError(new Error('NoSuchUpload')),
        );

        await expect(call()).rejects.toBeInstanceOf(UploadExpiredException);
      });

      it('should propagate other storage errors', async () => {
        const failure = new Error('minio down');
        storageService.listParts.mockRejectedValueOnce(failure);

        await expect(call()).rejects.toBe(failure);
      });
    });

    describe('createPartUrls', () => {
      it('should sign each requested part for 1 hour at the video source key', async () => {
        const result = await service.createPartUrls('user-1', 'abcdefghijk', {
          partNumbers: [3, 1],
        });

        const location = {
          bucket: 'video-originals',
          key: 'videos/internal-uuid/source',
        };
        expect(storageService.listParts).toHaveBeenCalledWith(
          location,
          UPLOAD_ID,
        );
        expect(storageService.createPartUploadUrl).toHaveBeenCalledWith(
          location,
          UPLOAD_ID,
          3,
          3600,
        );
        expect(result.parts.map((p) => p.partNumber)).toEqual([3, 1]);
        expect(result.parts[0]).toEqual({
          partNumber: 3,
          url: 'https://signed/3',
          expiresAt: new Date('2030-01-01T01:00:00.000Z'),
        });
      });
    });

    describe('listUploadedParts', () => {
      it('should return the parts in ascending order of partNumber', async () => {
        storageService.listParts.mockResolvedValueOnce([
          { partNumber: 3, etag: '"c"', size: 30 },
          { partNumber: 1, etag: '"a"', size: 10 },
          { partNumber: 2, etag: '"b"', size: 20 },
        ]);

        const result = await service.listUploadedParts('user-1', 'abcdefghijk');

        expect(result.parts.map((p) => p.partNumber)).toEqual([1, 2, 3]);
        expect(result.parts[0]).toEqual({
          partNumber: 1,
          etag: '"a"',
          size: 10,
        });
      });
    });
  });

  describe('completeUpload', () => {
    const draft = {
      id: 'internal-uuid',
      public_id: 'abcdefghijk',
      title: 'My video',
      status: VideoStatus.DRAFT,
      upload_id: UPLOAD_ID,
      declared_size_bytes: 1000,
    } as Video;
    const location = {
      bucket: 'video-originals',
      key: 'videos/internal-uuid/source',
    };
    const body = {
      parts: [
        { partNumber: 2, etag: '"b"' },
        { partNumber: 1, etag: '"a"' },
      ],
    };
    const complete = () =>
      service.completeUpload('user-1', 'abcdefghijk', body);
    const gone = () =>
      new MultipartUploadNotFoundError(new Error('NoSuchUpload'));

    beforeEach(() => {
      committed = false;
      repository.findOne.mockResolvedValue({ ...draft });
      manager.findOne.mockResolvedValue({ ...draft });
      manager.update.mockResolvedValue(undefined);
      storageService.completeMultipartUpload.mockResolvedValue(undefined);
      storageService.headObject.mockResolvedValue({ size: 1000 });
      storageService.deleteObject.mockResolvedValue(undefined);
      videoQueueService.enqueue.mockResolvedValue(undefined);
    });

    it('should answer 404 without a transaction when the video is not the owner’s', async () => {
      repository.findOne.mockResolvedValueOnce(null);

      await expect(complete()).rejects.toBeInstanceOf(VideoNotFoundException);

      expect(repository.manager.transaction).not.toHaveBeenCalled();
    });

    it('should lock the video row and answer 404 when it is gone by then', async () => {
      manager.findOne.mockResolvedValueOnce(null);

      await expect(complete()).rejects.toBeInstanceOf(VideoNotFoundException);

      expect(manager.findOne).toHaveBeenCalledWith(Video, {
        where: { id: 'internal-uuid' },
        lock: { mode: 'pessimistic_write' },
      });
      expect(storageService.completeMultipartUpload).not.toHaveBeenCalled();
    });

    it.each([VideoStatus.PROCESSING, VideoStatus.READY, VideoStatus.ERROR])(
      'should return the current state without touching storage or queue when status is %s',
      async (status) => {
        manager.findOne.mockResolvedValueOnce({ ...draft, status });

        await expect(complete()).resolves.toEqual({
          id: 'abcdefghijk',
          title: 'My video',
          status,
        });

        expect(storageService.completeMultipartUpload).not.toHaveBeenCalled();
        expect(storageService.headObject).not.toHaveBeenCalled();
        expect(videoQueueService.enqueue).not.toHaveBeenCalled();
        expect(manager.update).not.toHaveBeenCalled();
      },
    );

    it('should complete with the parts as received and enqueue before the commit', async () => {
      videoQueueService.enqueue.mockImplementationOnce(() => {
        expect(committed).toBe(false);
        return Promise.resolve();
      });

      await expect(complete()).resolves.toEqual({
        id: 'abcdefghijk',
        title: 'My video',
        status: VideoStatus.PROCESSING,
      });

      expect(storageService.completeMultipartUpload).toHaveBeenCalledWith(
        location,
        UPLOAD_ID,
        body.parts,
      );
      expect(storageService.listParts).not.toHaveBeenCalled();
      expect(manager.update).toHaveBeenCalledWith(Video, 'internal-uuid', {
        status: VideoStatus.PROCESSING,
      });
      expect(videoQueueService.enqueue).toHaveBeenCalledWith('internal-uuid');
      expect(committed).toBe(true);
    });

    it('should go on to enqueue when the multipart is gone but the object exists', async () => {
      storageService.completeMultipartUpload.mockRejectedValueOnce(gone());

      await expect(complete()).resolves.toMatchObject({
        status: VideoStatus.PROCESSING,
      });

      expect(videoQueueService.enqueue).toHaveBeenCalledTimes(1);
    });

    it('should answer 410 when neither multipart nor object exists', async () => {
      storageService.completeMultipartUpload.mockRejectedValueOnce(gone());
      storageService.headObject.mockResolvedValueOnce(null);

      await expect(complete()).rejects.toBeInstanceOf(UploadExpiredException);

      expect(manager.update).not.toHaveBeenCalled();
      expect(videoQueueService.enqueue).not.toHaveBeenCalled();
    });

    it('should answer 422 and change nothing when the part list is refused', async () => {
      storageService.completeMultipartUpload.mockRejectedValueOnce(
        new InvalidPartListError('InvalidPart', new Error('InvalidPart')),
      );

      await expect(complete()).rejects.toBeInstanceOf(
        InvalidUploadPartsException,
      );

      expect(storageService.headObject).not.toHaveBeenCalled();
      expect(storageService.abortMultipartUpload).not.toHaveBeenCalled();
      expect(manager.update).not.toHaveBeenCalled();
    });

    it('should propagate other storage errors', async () => {
      const failure = new Error('minio down');
      storageService.completeMultipartUpload.mockRejectedValueOnce(failure);

      await expect(complete()).rejects.toBe(failure);

      expect(committed).toBe(false);
    });

    it('should fail when the object is missing right after completion', async () => {
      storageService.headObject.mockResolvedValueOnce(null);

      await expect(complete()).rejects.toThrow('missing after completion');

      expect(committed).toBe(false);
    });

    it.each([999, 1001, 10_000_000_001])(
      'should delete the object, commit the error and only then answer 422 for %d bytes',
      async (size) => {
        storageService.headObject.mockResolvedValueOnce({ size });

        await expect(complete()).rejects.toBeInstanceOf(
          UploadSizeMismatchException,
        );

        expect(committed).toBe(true);
        expect(storageService.deleteObject).toHaveBeenCalledWith(location);
        expect(manager.update).toHaveBeenCalledWith(Video, 'internal-uuid', {
          status: VideoStatus.ERROR,
          failure_code: 'UPLOAD_SIZE_MISMATCH',
        });
        expect(videoQueueService.enqueue).not.toHaveBeenCalled();
      },
    );

    it('should refuse an object above the limit even when it matches the declared size', async () => {
      manager.findOne.mockResolvedValueOnce({
        ...draft,
        declared_size_bytes: 10_000_000_001,
      });
      storageService.headObject.mockResolvedValueOnce({
        size: 10_000_000_001,
      });

      await expect(complete()).rejects.toBeInstanceOf(
        UploadSizeMismatchException,
      );
    });

    it('should not commit when the enqueue fails', async () => {
      const failure = new Error('redis down');
      videoQueueService.enqueue.mockRejectedValueOnce(failure);

      await expect(complete()).rejects.toBe(failure);

      expect(committed).toBe(false);
    });

    it('should roll back, log the cause and answer VIDEO_QUEUE_UNAVAILABLE', async () => {
      const log = jest.spyOn(Logger.prototype, 'error').mockImplementation();
      videoQueueService.enqueue.mockRejectedValueOnce(
        new VideoQueueUnavailableError(
          'internal-uuid',
          new Error('Connection is closed.'),
        ),
      );

      await expect(complete()).rejects.toBeInstanceOf(
        VideoQueueUnavailableException,
      );

      expect(committed).toBe(false);
      expect(log).toHaveBeenCalledWith(
        expect.stringContaining('internal-uuid'),
        expect.stringContaining('Connection is closed.'),
      );
      log.mockRestore();
    });
  });

  describe('cancelUpload', () => {
    const draft = {
      id: 'internal-uuid',
      public_id: 'abcdefghijk',
      status: VideoStatus.DRAFT,
      upload_id: UPLOAD_ID,
    } as Video;
    const location = {
      bucket: 'video-originals',
      key: 'videos/internal-uuid/source',
    };
    const cancel = () => service.cancelUpload('user-1', 'abcdefghijk');

    beforeEach(() => {
      committed = false;
      repository.findOne.mockResolvedValue({ ...draft });
      manager.findOne.mockResolvedValue({ ...draft });
      manager.delete.mockResolvedValue(undefined);
      storageService.deleteObject.mockResolvedValue(undefined);
    });

    const expectNothingRemoved = () => {
      expect(storageService.abortMultipartUpload).not.toHaveBeenCalled();
      expect(storageService.deleteObject).not.toHaveBeenCalled();
      expect(manager.delete).not.toHaveBeenCalled();
    };

    it('should answer 404 without a transaction when the video is not the owner’s', async () => {
      repository.findOne.mockResolvedValueOnce(null);

      await expect(cancel()).rejects.toBeInstanceOf(VideoNotFoundException);

      expect(repository.manager.transaction).not.toHaveBeenCalled();
      expectNothingRemoved();
    });

    it('should lock the video row and answer 404 when it is gone by then', async () => {
      manager.findOne.mockResolvedValueOnce(null);

      await expect(cancel()).rejects.toBeInstanceOf(VideoNotFoundException);

      expect(manager.findOne).toHaveBeenCalledWith(Video, {
        where: { id: 'internal-uuid' },
        lock: { mode: 'pessimistic_write' },
      });
      expectNothingRemoved();
    });

    it.each([VideoStatus.PROCESSING, VideoStatus.READY, VideoStatus.ERROR])(
      'should answer 409 without touching the storage when status is %s',
      async (status) => {
        manager.findOne.mockResolvedValueOnce({ ...draft, status });

        await expect(cancel()).rejects.toBeInstanceOf(
          InvalidVideoStatusException,
        );

        expectNothingRemoved();
      },
    );

    it('should abort the multipart, delete the object and then remove the record', async () => {
      await expect(cancel()).resolves.toBeUndefined();

      expect(storageService.abortMultipartUpload).toHaveBeenCalledWith(
        location,
        UPLOAD_ID,
      );
      expect(storageService.deleteObject).toHaveBeenCalledWith(location);
      expect(manager.delete).toHaveBeenCalledWith(Video, 'internal-uuid');
      const order = [
        storageService.abortMultipartUpload,
        storageService.deleteObject,
        manager.delete,
      ].map((mock) => mock.mock.invocationCallOrder[0]);
      expect(order).toEqual([...order].sort((a, b) => a - b));
      expect(committed).toBe(true);
    });

    it('should treat a multipart that no longer exists as success', async () => {
      storageService.abortMultipartUpload.mockRejectedValueOnce(
        new MultipartUploadNotFoundError(new Error('NoSuchUpload')),
      );

      await expect(cancel()).resolves.toBeUndefined();

      expect(storageService.deleteObject).toHaveBeenCalledWith(location);
      expect(manager.delete).toHaveBeenCalledWith(Video, 'internal-uuid');
    });

    it('should keep the record when the abort fails for another reason', async () => {
      const failure = new Error('minio down');
      storageService.abortMultipartUpload.mockRejectedValueOnce(failure);

      await expect(cancel()).rejects.toBe(failure);

      expect(storageService.deleteObject).not.toHaveBeenCalled();
      expect(manager.delete).not.toHaveBeenCalled();
      expect(committed).toBe(false);
    });

    it('should keep the record when deleting the object fails', async () => {
      const failure = new Error('minio down');
      storageService.deleteObject.mockRejectedValueOnce(failure);

      await expect(cancel()).rejects.toBe(failure);

      expect(manager.delete).not.toHaveBeenCalled();
      expect(committed).toBe(false);
    });
  });

  describe('reprocess', () => {
    const failed = {
      id: 'internal-uuid',
      public_id: 'abcdefghijk',
      title: 'My video',
      status: VideoStatus.ERROR,
      failure_code: 'PROCESSING_RETRIES_EXHAUSTED',
    } as Video;
    const reprocess = () => service.reprocess('user-1', 'abcdefghijk');

    beforeEach(() => {
      committed = false;
      repository.findOne.mockResolvedValue({ ...failed });
      manager.findOne.mockResolvedValue({ ...failed });
      manager.update.mockResolvedValue(undefined);
      storageService.headObject.mockResolvedValue({ size: 1000 });
      videoQueueService.requeue.mockResolvedValue(undefined);
    });

    const expectNothingQueued = () => {
      expect(manager.update).not.toHaveBeenCalled();
      expect(videoQueueService.requeue).not.toHaveBeenCalled();
      expect(committed).toBe(false);
    };

    it('should answer 404 without a transaction when the video is not the owner’s', async () => {
      repository.findOne.mockResolvedValueOnce(null);

      await expect(reprocess()).rejects.toBeInstanceOf(VideoNotFoundException);

      expect(repository.manager.transaction).not.toHaveBeenCalled();
      expect(storageService.headObject).not.toHaveBeenCalled();
      expectNothingQueued();
    });

    it.each([VideoStatus.DRAFT, VideoStatus.PROCESSING, VideoStatus.READY])(
      'should answer 409 before looking at the failure when status is %s',
      async (status) => {
        manager.findOne.mockResolvedValueOnce({
          ...failed,
          status,
          failure_code: 'INVALID_MEDIA',
        });

        await expect(reprocess()).rejects.toBeInstanceOf(
          InvalidVideoStatusException,
        );

        expect(storageService.headObject).not.toHaveBeenCalled();
        expectNothingQueued();
      },
    );

    it.each([
      'UPLOAD_SIZE_MISMATCH',
      'UNSUPPORTED_MEDIA_FORMAT',
      'INVALID_MEDIA',
    ])(
      'should refuse the permanent failure %s without any I/O',
      async (failureCode) => {
        manager.findOne.mockResolvedValueOnce({
          ...failed,
          failure_code: failureCode,
        });

        await expect(reprocess()).rejects.toBeInstanceOf(
          VideoNotReprocessableException,
        );

        expect(storageService.headObject).not.toHaveBeenCalled();
        expectNothingQueued();
      },
    );

    it('should refuse when the object is gone from storage', async () => {
      storageService.headObject.mockResolvedValueOnce(null);

      await expect(reprocess()).rejects.toBeInstanceOf(
        VideoNotReprocessableException,
      );

      expectNothingQueued();
    });

    it('should lock the row, mark as processing and then requeue', async () => {
      await expect(reprocess()).resolves.toEqual({
        id: 'abcdefghijk',
        title: 'My video',
        status: VideoStatus.PROCESSING,
      });

      expect(manager.findOne).toHaveBeenCalledWith(Video, {
        where: { id: 'internal-uuid' },
        lock: { mode: 'pessimistic_write' },
      });
      expect(storageService.headObject).toHaveBeenCalledWith({
        bucket: 'video-originals',
        key: 'videos/internal-uuid/source',
      });
      expect(manager.update).toHaveBeenCalledWith(Video, 'internal-uuid', {
        status: VideoStatus.PROCESSING,
      });
      expect(videoQueueService.requeue).toHaveBeenCalledWith('internal-uuid');
      expect(manager.update.mock.invocationCallOrder[0]).toBeLessThan(
        videoQueueService.requeue.mock.invocationCallOrder[0],
      );
      expect(committed).toBe(true);
    });

    it('should roll back and answer VIDEO_JOB_LOCKED when the job is locked', async () => {
      videoQueueService.requeue.mockRejectedValueOnce(
        new VideoJobLockedError('internal-uuid', new Error('locked')),
      );

      await expect(reprocess()).rejects.toBeInstanceOf(VideoJobLockedException);

      expect(committed).toBe(false);
    });

    it('should roll back and answer VIDEO_QUEUE_UNAVAILABLE', async () => {
      const log = jest.spyOn(Logger.prototype, 'error').mockImplementation();
      videoQueueService.requeue.mockRejectedValueOnce(
        new VideoQueueUnavailableError('internal-uuid', new Error('timeout')),
      );

      await expect(reprocess()).rejects.toBeInstanceOf(
        VideoQueueUnavailableException,
      );

      expect(committed).toBe(false);
      expect(log).toHaveBeenCalledWith(
        expect.stringContaining('internal-uuid'),
        expect.stringContaining('timeout'),
      );
      log.mockRestore();
    });

    it('should roll back and keep any other queue error', async () => {
      const failure = new Error('redis down');
      videoQueueService.requeue.mockRejectedValueOnce(failure);

      await expect(reprocess()).rejects.toBe(failure);

      expect(committed).toBe(false);
    });
  });

  describe('unavailable storage', () => {
    const video = {
      id: 'internal-uuid',
      public_id: 'abcdefghijk',
      upload_id: UPLOAD_ID,
      declared_size_bytes: 1000,
      failure_code: 'PROCESSING_RETRIES_EXHAUSTED',
    } as Video;
    let log: jest.SpyInstance;

    const found = (status: VideoStatus) => {
      repository.findOne.mockResolvedValue({ ...video, status });
      manager.findOne.mockResolvedValue({ ...video, status });
    };
    const down = () =>
      new StorageUnavailableError('HeadObject', new Error('ECONNREFUSED'));

    beforeEach(() => {
      committed = false;
      log = jest.spyOn(Logger.prototype, 'error').mockImplementation();
    });

    afterEach(() => log.mockRestore());

    it.each([
      [
        'startUpload',
        'createMultipartUpload',
        VideoStatus.DRAFT,
        () => service.startUpload('user-1', dto(1000)),
      ],
      [
        'listUploadedParts',
        'listParts',
        VideoStatus.DRAFT,
        () => service.listUploadedParts('user-1', 'abcdefghijk'),
      ],
      [
        'completeUpload',
        'completeMultipartUpload',
        VideoStatus.DRAFT,
        () =>
          service.completeUpload('user-1', 'abcdefghijk', {
            parts: [{ partNumber: 1, etag: 'etag' }],
          }),
      ],
      [
        'cancelUpload',
        'abortMultipartUpload',
        VideoStatus.DRAFT,
        () => service.cancelUpload('user-1', 'abcdefghijk'),
      ],
      [
        'reprocess',
        'headObject',
        VideoStatus.ERROR,
        () => service.reprocess('user-1', 'abcdefghijk'),
      ],
    ] as const)(
      'should answer STORAGE_UNAVAILABLE on %s, logging the cause',
      async (_name, method, status, call) => {
        found(status);
        storageService[method].mockRejectedValueOnce(down());

        await expect(call()).rejects.toBeInstanceOf(
          StorageUnavailableException,
        );

        expect(committed).toBe(false);
        expect(repository.save).not.toHaveBeenCalled();
        expect(log).toHaveBeenCalledWith(
          expect.stringContaining('ECONNREFUSED'),
        );
      },
    );
  });

  describe('getVideo', () => {
    const createdAt = new Date('2026-01-01T10:00:00.000Z');
    const updatedAt = new Date('2026-01-01T11:00:00.000Z');
    const expiresAt = new Date('2026-01-01T12:00:00.000Z');
    const row = {
      id: 'internal-uuid',
      public_id: 'abcdefghijk',
      channel_id: CHANNEL_ID,
      title: 'My video',
      status: VideoStatus.READY,
      failure_code: null,
      failure_message: null,
      upload_id: UPLOAD_ID,
      duration: 12.5,
      width: 1920,
      height: 1080,
      video_codec: 'h264',
      audio_codec: 'aac',
      container: 'mov,mp4,m4a,3gp,3g2,mj2',
      size_bytes: 1000,
      created_at: createdAt,
      updated_at: updatedAt,
    } as Video;
    const noMedia = {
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
    const notReady = [
      VideoStatus.DRAFT,
      VideoStatus.PROCESSING,
      VideoStatus.ERROR,
    ];
    const OWNER = 'owner';
    const OTHER = 'other';

    const stored = (status: VideoStatus, change: Partial<Video> = {}) =>
      repository.findOne.mockResolvedValue({
        ...row,
        status,
        failure_code:
          status === VideoStatus.ERROR ? 'PROCESSING_RETRIES_EXHAUSTED' : null,
        ...change,
      });
    const get = (userId: string | undefined) =>
      service.getVideo('abcdefghijk', userId);

    beforeEach(() => {
      channelsService.findByUserId.mockImplementation((userId: string) =>
        Promise.resolve({
          id: userId === OWNER ? CHANNEL_ID : 'another-channel',
        }),
      );
      storageService.createDownloadUrl.mockResolvedValue({
        url: 'http://storage/thumbnail',
        expiresAt,
      });
    });

    it.each([
      ['anonymous', undefined],
      ['another user', OTHER],
      ['the owner', OWNER],
    ])(
      'should return the whole resource of a ready video to %s',
      async (_who, userId) => {
        stored(VideoStatus.READY);

        await expect(get(userId)).resolves.toStrictEqual({
          id: 'abcdefghijk',
          title: 'My video',
          status: VideoStatus.READY,
          duration: 12.5,
          width: 1920,
          height: 1080,
          videoCodec: 'h264',
          audioCodec: 'aac',
          container: 'mov,mp4,m4a,3gp,3g2,mj2',
          sizeBytes: 1000,
          createdAt,
          updatedAt,
          thumbnailUrl: 'http://storage/thumbnail',
          thumbnailUrlExpiresAt: expiresAt,
        });
      },
    );

    it('should sign the thumbnail of a ready video for 1 hour', async () => {
      stored(VideoStatus.READY);

      await get(undefined);

      expect(storageService.createDownloadUrl).toHaveBeenCalledWith(
        {
          bucket: 'video-thumbnails',
          key: 'videos/internal-uuid/thumbnail.jpg',
        },
        3600,
      );
    });

    it.each(notReady)(
      'should return a %s video to the owner without media data',
      async (status) => {
        // The row still holds metadata: only the status decides what is sent.
        stored(status);

        const result = await get(OWNER);

        expect(result).toMatchObject({ status, ...noMedia });
        expect(storageService.createDownloadUrl).not.toHaveBeenCalled();
      },
    );

    it.each(notReady)(
      'should answer 404 for a %s video to another user',
      async (status) => {
        stored(status);

        await expect(get(OTHER)).rejects.toBeInstanceOf(VideoNotFoundException);
      },
    );

    it.each(notReady)(
      'should answer 404 for a %s video to an anonymous caller, without looking up any channel',
      async (status) => {
        stored(status);

        await expect(get(undefined)).rejects.toBeInstanceOf(
          VideoNotFoundException,
        );
        expect(channelsService.findByUserId).not.toHaveBeenCalled();
      },
    );

    it('should answer 404 to a user without a channel', async () => {
      stored(VideoStatus.DRAFT);
      channelsService.findByUserId.mockResolvedValueOnce(null);

      await expect(get(OTHER)).rejects.toBeInstanceOf(VideoNotFoundException);
    });

    it('should answer 404 for an unknown id', async () => {
      repository.findOne.mockResolvedValue(null);

      await expect(get(OWNER)).rejects.toBeInstanceOf(VideoNotFoundException);
    });

    it('should send failureCode to the owner of a video in error', async () => {
      stored(VideoStatus.ERROR);

      await expect(get(OWNER)).resolves.toMatchObject({
        failureCode: 'PROCESSING_RETRIES_EXHAUSTED',
      });
    });

    it.each([VideoStatus.DRAFT, VideoStatus.PROCESSING, VideoStatus.READY])(
      'should leave failureCode out of a %s video even if the row has one',
      async (status) => {
        stored(status, { failure_code: 'PROCESSING_RETRIES_EXHAUSTED' });

        await expect(get(OWNER)).resolves.not.toHaveProperty('failureCode');
      },
    );
  });

  describe('media URLs', () => {
    const OWNER = 'owner';
    const OTHER = 'other';
    const expiresAt = new Date('2026-12-21T12:00:00.000Z');
    const signed = { url: 'http://storage/source', expiresAt };
    const source = {
      bucket: 'video-originals',
      key: 'videos/internal-uuid/source',
    };

    const stored = (status: VideoStatus) =>
      repository.findOne.mockResolvedValue({
        id: 'internal-uuid',
        public_id: 'abcdefghijk',
        channel_id: CHANNEL_ID,
        title: 'My video',
        container: 'matroska,webm',
        status,
      });
    const operations = [
      [
        'createStreamUrl',
        (userId?: string) => service.createStreamUrl('abcdefghijk', userId),
      ],
      [
        'createOriginalDownloadUrl',
        (userId?: string) =>
          service.createOriginalDownloadUrl('abcdefghijk', userId),
      ],
    ] as const;

    beforeEach(() => {
      channelsService.findByUserId.mockImplementation((userId: string) =>
        Promise.resolve({
          id: userId === OWNER ? CHANNEL_ID : 'another-channel',
        }),
      );
      storageService.createDownloadUrl.mockResolvedValue(signed);
    });

    it('should sign the original for 6 hours to stream it', async () => {
      stored(VideoStatus.READY);

      await expect(
        service.createStreamUrl('abcdefghijk', undefined),
      ).resolves.toEqual(signed);
      expect(storageService.createDownloadUrl).toHaveBeenCalledWith(
        source,
        6 * 3600,
      );
    });

    it('should sign the original for 1 hour as an attachment to download it', async () => {
      stored(VideoStatus.READY);

      await expect(
        service.createOriginalDownloadUrl('abcdefghijk', undefined),
      ).resolves.toEqual(signed);
      expect(storageService.createDownloadUrl).toHaveBeenCalledWith(
        source,
        3600,
        `attachment; filename="My video.webm"; filename*=UTF-8''My%20video.webm`,
      );
    });

    describe.each(operations)('%s', (_name, run) => {
      it.each([undefined, OWNER, OTHER])(
        'should sign a ready video for the caller %s',
        async (userId) => {
          stored(VideoStatus.READY);

          await expect(run(userId)).resolves.toEqual(signed);
        },
      );

      it.each([VideoStatus.DRAFT, VideoStatus.PROCESSING, VideoStatus.ERROR])(
        'should answer 404 for a %s video, to its owner too',
        async (status) => {
          stored(status);

          for (const userId of [undefined, OWNER, OTHER]) {
            await expect(run(userId)).rejects.toBeInstanceOf(
              VideoNotFoundException,
            );
          }
          expect(storageService.createDownloadUrl).not.toHaveBeenCalled();
        },
      );

      it('should answer 404 for an unknown id', async () => {
        repository.findOne.mockResolvedValue(null);

        await expect(run(OWNER)).rejects.toBeInstanceOf(VideoNotFoundException);
        expect(storageService.createDownloadUrl).not.toHaveBeenCalled();
      });
    });
  });
});
