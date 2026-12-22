import { Test } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import { Job, UnrecoverableError } from 'bullmq';
import { existsSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import storageConfig from '../config/storage.config';
import { StorageService } from '../storage/storage.service';
import { Video, VideoStatus } from '../videos/entities/video.entity';
import type { ProcessVideoJobData } from '../videos/video-queue.types';
import {
  InvalidMediaError,
  TransientMediaError,
  UnsupportedMediaFormatError,
} from './media.errors';
import { MediaService } from './media.service';
import { VideoProcessor } from './video.processor';

describe('VideoProcessor', () => {
  const videoId = 'video-id';
  const metadata = {
    duration: 2,
    width: 160,
    height: 90,
    videoCodec: 'h264',
    audioCodec: null,
    container: 'mov,mp4,m4a,3gp,3g2,mj2',
  };

  let processor: VideoProcessor;
  let directory: string | undefined;

  const manager = { findOne: jest.fn() };
  const repository = {
    manager: {
      transaction: jest.fn((work: (m: typeof manager) => unknown) =>
        work(manager),
      ),
    },
    update: jest.fn(),
  };
  const storage = { downloadToFile: jest.fn(), uploadFile: jest.fn() };
  const media = {
    probe: jest.fn(),
    assertSupportedFormat: jest.fn(),
    generateThumbnail: jest.fn(),
  };

  const job = (state = 'failed') =>
    ({
      data: { videoId },
      getState: jest.fn().mockResolvedValue(state),
    }) as unknown as Job<ProcessVideoJobData>;

  const givenVideo = (status: VideoStatus) =>
    manager.findOne.mockResolvedValue({ id: videoId, status });

  const onlyIfProcessing = { id: videoId, status: VideoStatus.PROCESSING };

  beforeAll(async () => {
    const module = await Test.createTestingModule({
      providers: [
        VideoProcessor,
        { provide: getRepositoryToken(Video), useValue: repository },
        { provide: StorageService, useValue: storage },
        { provide: MediaService, useValue: media },
        {
          provide: storageConfig.KEY,
          useValue: {
            bucketOriginals: 'originals',
            bucketThumbnails: 'thumbnails',
          },
        },
      ],
    }).compile();
    processor = module.get(VideoProcessor);
  });

  beforeEach(() => {
    jest.resetAllMocks();
    repository.manager.transaction.mockImplementation((work) => work(manager));
    directory = undefined;
    storage.downloadToFile.mockImplementation(
      async (_location: unknown, path: string) => {
        directory = dirname(path);
        await writeFile(path, 'source');
      },
    );
    media.probe.mockResolvedValue(metadata);
    givenVideo(VideoStatus.PROCESSING);
  });

  describe('process', () => {
    it('should read the video with a row lock', async () => {
      await processor.process(job());

      expect(manager.findOne).toHaveBeenCalledWith(Video, {
        where: { id: videoId },
        lock: { mode: 'pessimistic_write' },
      });
    });

    it.each([VideoStatus.DRAFT, VideoStatus.READY, VideoStatus.ERROR])(
      'should ignore a video in %s',
      async (status) => {
        givenVideo(status);

        await processor.process(job());

        expect(storage.downloadToFile).not.toHaveBeenCalled();
        expect(repository.update).not.toHaveBeenCalled();
      },
    );

    it('should ignore a video that does not exist', async () => {
      manager.findOne.mockResolvedValue(null);

      await processor.process(job());

      expect(storage.downloadToFile).not.toHaveBeenCalled();
      expect(repository.update).not.toHaveBeenCalled();
    });

    it('should store the thumbnail and the metadata, only while processing', async () => {
      await processor.process(job());

      expect(storage.uploadFile).toHaveBeenCalledWith(
        { bucket: 'thumbnails', key: `videos/${videoId}/thumbnail.jpg` },
        expect.stringContaining('thumbnail.jpg'),
        'image/jpeg',
      );
      expect(repository.update).toHaveBeenCalledWith(onlyIfProcessing, {
        status: VideoStatus.READY,
        size_bytes: 'source'.length,
        duration: 2,
        width: 160,
        height: 90,
        video_codec: 'h264',
        audio_codec: null,
        container: metadata.container,
        failure_code: null,
        failure_message: null,
      });
      expect(existsSync(directory!)).toBe(false);
    });

    it.each([
      [new InvalidMediaError('stderr detail'), 'INVALID_MEDIA'],
      [
        new UnsupportedMediaFormatError('codec detail'),
        'UNSUPPORTED_MEDIA_FORMAT',
      ],
    ])(
      'should fail the video without retry on %p',
      async (error, failureCode) => {
        media.probe.mockRejectedValue(error);

        await expect(processor.process(job())).rejects.toThrow(
          UnrecoverableError,
        );

        expect(repository.update).toHaveBeenCalledWith(onlyIfProcessing, {
          status: VideoStatus.ERROR,
          failure_code: failureCode,
          failure_message: expect.not.stringContaining('detail') as string,
        });
        expect(existsSync(directory!)).toBe(false);
      },
    );

    it('should leave a transient failure to be retried', async () => {
      const error = new TransientMediaError('killed');
      media.generateThumbnail.mockRejectedValue(error);

      await expect(processor.process(job())).rejects.toBe(error);

      expect(repository.update).not.toHaveBeenCalled();
      expect(existsSync(directory!)).toBe(false);
    });

    it('should remove the temporary files when the download fails', async () => {
      storage.downloadToFile.mockImplementation(
        async (_location: unknown, path: string) => {
          directory = dirname(path);
          await writeFile(path, 'partial');
          throw new Error('connection reset');
        },
      );

      await expect(processor.process(job())).rejects.toThrow(
        'connection reset',
      );

      expect(existsSync(directory!)).toBe(false);
    });
  });

  describe('onFailed', () => {
    it('should fail the video when the job will not be retried', async () => {
      await processor.onFailed(job('failed'), new Error('stalled'));

      expect(repository.update).toHaveBeenCalledWith(onlyIfProcessing, {
        status: VideoStatus.ERROR,
        failure_code: 'PROCESSING_RETRIES_EXHAUSTED',
        failure_message: 'Processing failed after all attempts',
      });
    });

    it.each(['delayed', 'waiting'])(
      'should keep the video when the job is %s for another attempt',
      async (state) => {
        await processor.onFailed(job(state), new Error('boom'));

        expect(repository.update).not.toHaveBeenCalled();
      },
    );

    it('should do nothing without a job', async () => {
      await processor.onFailed(undefined, new Error('boom'));

      expect(repository.update).not.toHaveBeenCalled();
    });

    it('should not reject when the video cannot be updated', async () => {
      repository.update.mockRejectedValue(new Error('database down'));

      await expect(
        processor.onFailed(job(), new Error('boom')),
      ).resolves.toBeUndefined();
    });
  });
});
