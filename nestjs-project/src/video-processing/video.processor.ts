import { OnWorkerEvent, Processor, WorkerHost } from '@nestjs/bullmq';
import { Inject, Logger } from '@nestjs/common';
import type { ConfigType } from '@nestjs/config';
import { InjectRepository } from '@nestjs/typeorm';
import { Job, UnrecoverableError } from 'bullmq';
import { mkdtemp, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Repository } from 'typeorm';
import storageConfig from '../config/storage.config';
import { StorageService } from '../storage/storage.service';
import { Video, VideoStatus } from '../videos/entities/video.entity';
import { VIDEO_PROCESSING_QUEUE } from '../videos/video-queue.constants';
import type { ProcessVideoJobData } from '../videos/video-queue.types';
import { videoSourceKey, videoThumbnailKey } from '../videos/videos.constants';
import { InvalidMediaError, UnsupportedMediaFormatError } from './media.errors';
import { MediaService } from './media.service';
import {
  FAILURE_MESSAGES,
  type ProcessingFailureCode,
  TEMP_DIR_PREFIX,
  THUMBNAIL_CONTENT_TYPE,
} from './video-processing.constants';

/**
 * Takes a video from `processing` to `ready` or `error`. Jobs are delivered at
 * least once: every write is conditional to `processing`, so a repeated job
 * never changes a video that already left that status.
 */
@Processor(VIDEO_PROCESSING_QUEUE)
export class VideoProcessor extends WorkerHost {
  private readonly logger = new Logger(VideoProcessor.name);

  constructor(
    @InjectRepository(Video)
    private readonly videoRepository: Repository<Video>,
    private readonly storageService: StorageService,
    private readonly mediaService: MediaService,
    @Inject(storageConfig.KEY)
    private readonly storage: ConfigType<typeof storageConfig>,
  ) {
    super();
  }

  async process(job: Job<ProcessVideoJobData>): Promise<void> {
    const { videoId } = job.data;
    const video = await this.readLocked(videoId);
    if (video?.status !== VideoStatus.PROCESSING) {
      this.logger.warn(
        `Job of video ${videoId} ignored: ${video ? `status is ${video.status}` : 'video not found'}`,
      );
      return;
    }

    const directory = await mkdtemp(join(tmpdir(), TEMP_DIR_PREFIX));
    try {
      await this.processInDirectory(videoId, directory);
    } catch (error) {
      if (
        error instanceof InvalidMediaError ||
        error instanceof UnsupportedMediaFormatError
      ) {
        this.logger.error(`Video ${videoId} rejected: ${error.message}`);
        await this.markAsFailed(videoId, error.failureCode);
        throw new UnrecoverableError(error.failureCode);
      }
      throw error;
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  }

  /**
   * Emitted for every failed attempt, and for a job that stalled too often
   * without running again. Only a job that will not be retried fails the video.
   */
  @OnWorkerEvent('failed')
  async onFailed(
    job: Job<ProcessVideoJobData> | undefined,
    error: Error,
  ): Promise<void> {
    if (!job) return;
    const { videoId } = job.data;
    this.logger.error(
      `Job of video ${videoId} failed: ${error.message}`,
      error.stack,
    );
    // Nothing awaits this listener: a rejection would take the process down.
    try {
      if ((await job.getState()) !== 'failed') return;
      // No effect when process() already stored a permanent failure.
      await this.markAsFailed(videoId, 'PROCESSING_RETRIES_EXHAUSTED');
    } catch (updateError) {
      this.logger.error(
        `Could not mark video ${videoId} as failed`,
        updateError instanceof Error ? updateError.stack : String(updateError),
      );
    }
  }

  /**
   * The job is enqueued before the API commits the change to `processing`. The
   * row lock makes this read wait for that commit instead of seeing `draft`.
   */
  private readLocked(videoId: string): Promise<Video | null> {
    return this.videoRepository.manager.transaction((manager) =>
      manager.findOne(Video, {
        where: { id: videoId },
        lock: { mode: 'pessimistic_write' },
      }),
    );
  }

  private async processInDirectory(
    videoId: string,
    directory: string,
  ): Promise<void> {
    const source = join(directory, 'source');
    const thumbnail = join(directory, 'thumbnail.jpg');

    await this.storageService.downloadToFile(
      {
        bucket: this.storage.bucketOriginals,
        key: videoSourceKey(videoId),
      },
      source,
    );
    const metadata = await this.mediaService.probe(source);
    this.mediaService.assertSupportedFormat(metadata);
    await this.mediaService.generateThumbnail(
      source,
      thumbnail,
      metadata.duration,
    );
    await this.storageService.uploadFile(
      {
        bucket: this.storage.bucketThumbnails,
        key: videoThumbnailKey(videoId),
      },
      thumbnail,
      THUMBNAIL_CONTENT_TYPE,
    );

    const { size } = await stat(source);
    await this.videoRepository.update(
      { id: videoId, status: VideoStatus.PROCESSING },
      {
        status: VideoStatus.READY,
        size_bytes: size,
        duration: metadata.duration,
        width: metadata.width,
        height: metadata.height,
        video_codec: metadata.videoCodec,
        audio_codec: metadata.audioCodec,
        container: metadata.container,
        failure_code: null,
        failure_message: null,
      },
    );
  }

  private async markAsFailed(
    videoId: string,
    failureCode: ProcessingFailureCode,
  ): Promise<void> {
    await this.videoRepository.update(
      { id: videoId, status: VideoStatus.PROCESSING },
      {
        status: VideoStatus.ERROR,
        failure_code: failureCode,
        failure_message: FAILURE_MESSAGES[failureCode],
      },
    );
  }
}
