import { Inject, Injectable, Logger } from '@nestjs/common';
import type { ConfigType } from '@nestjs/config';
import { InjectRepository } from '@nestjs/typeorm';
import { EntityManager, FindOptionsWhere, Repository } from 'typeorm';
import { ChannelsService } from '../channels/channels.service';
import { isPgUniqueViolationOnColumn } from '../common/database/pg-errors.util';
import storageConfig from '../config/storage.config';
import {
  InvalidUploadPartsException,
  InvalidVideoStatusException,
  StorageUnavailableException,
  UploadExpiredException,
  UploadSizeMismatchException,
  VideoJobLockedException,
  VideoNotFoundException,
  VideoNotReprocessableException,
  VideoQueueUnavailableException,
} from '../common/exceptions/domain.exception';
import {
  InvalidPartListError,
  MultipartUploadNotFoundError,
  StorageUnavailableError,
} from '../storage/storage.errors';
import { StorageService } from '../storage/storage.service';
import type { ObjectLocation, UploadedPart } from '../storage/storage.types';
import { CompleteUploadResponseDto } from './dto/complete-upload-response.dto';
import { CompleteUploadDto } from './dto/complete-upload.dto';
import { buildContentDisposition } from './content-disposition.util';
import { CreateVideoResponseDto } from './dto/create-video-response.dto';
import { CreateVideoDto } from './dto/create-video.dto';
import { MediaUrlResponseDto } from './dto/media-url-response.dto';
import { PartUrlsDto } from './dto/part-urls.dto';
import {
  PartUrlsResponseDto,
  UploadedPartsResponseDto,
} from './dto/upload-parts-response.dto';
import { toVideoResponse, VideoResponseDto } from './dto/video-response.dto';
import { Video, VideoStatus } from './entities/video.entity';
import { generatePublicId } from './public-id.util';
import {
  VideoJobLockedError,
  VideoQueueUnavailableError,
} from './video-queue.errors';
import { VideoQueueService } from './video-queue.service';
import {
  DOWNLOAD_URL_EXPIRES_IN_SECONDS,
  PERMANENT_FAILURE_CODES,
  PUBLIC_ID_COLUMN,
  PUBLIC_ID_MAX_ATTEMPTS,
  STREAM_URL_EXPIRES_IN_SECONDS,
  THUMBNAIL_URL_EXPIRES_IN_SECONDS,
  UPLOAD_PART_SIZE_BYTES,
  UPLOAD_PART_URL_EXPIRES_IN_SECONDS,
  VIDEO_MAX_SIZE_BYTES,
  videoSourceKey,
  videoThumbnailKey,
} from './videos.constants';
import { randomUUID } from 'node:crypto';

const describeCause = ({ cause }: Error): string =>
  cause instanceof Error ? (cause.stack ?? cause.message) : String(cause);

@Injectable()
export class VideosService {
  private readonly logger = new Logger(VideosService.name);

  constructor(
    @InjectRepository(Video)
    private readonly videoRepository: Repository<Video>,
    private readonly channelsService: ChannelsService,
    private readonly storageService: StorageService,
    private readonly videoQueueService: VideoQueueService,
    @Inject(storageConfig.KEY)
    private readonly storage: ConfigType<typeof storageConfig>,
  ) {}

  /**
   * Creates the draft in the user's channel and opens the multipart upload.
   * The multipart is opened first, because its UploadId is stored in the draft;
   * if the insert fails, the multipart is aborted so no orphan stays in storage.
   */
  async startUpload(
    userId: string,
    dto: CreateVideoDto,
  ): Promise<CreateVideoResponseDto> {
    const channel = await this.channelsService.findByUserId(userId);
    if (!channel) {
      // Every user gets a channel at registration: a missing one is a broken invariant.
      throw new Error(`Channel not found for user ${userId}`);
    }

    const videoId = randomUUID();
    const location: ObjectLocation = {
      bucket: this.storage.bucketOriginals,
      key: videoSourceKey(videoId),
    };
    const uploadId = await this.runStorageOperation(() =>
      this.storageService.createMultipartUpload(location, dto.mimeType),
    );

    let video: Video;
    try {
      video = await this.insertDraft({
        id: videoId,
        channel_id: channel.id,
        title: dto.title,
        upload_id: uploadId,
        declared_size_bytes: dto.sizeBytes,
      });
    } catch (error) {
      await this.abortUploadAfterFailure(location, uploadId);
      throw error;
    }

    return {
      id: video.public_id,
      title: video.title,
      status: video.status,
      partSize: UPLOAD_PART_SIZE_BYTES,
      partCount: Math.ceil(dto.sizeBytes / UPLOAD_PART_SIZE_BYTES),
    };
  }

  /** Finds a video by public ID; a video of another owner is reported as missing. */
  async findOwnedByPublicId(userId: string, publicId: string): Promise<Video> {
    return this.findByPublicId(publicId, { channel: { user_id: userId } });
  }

  /** Returns the video resource to whoever the access policy lets see it. */
  async getVideo(
    publicId: string,
    userId: string | undefined,
  ): Promise<VideoResponseDto> {
    const video = await this.findVisibleByPublicId(publicId, userId);

    if (video.status === VideoStatus.READY) {
      const thumbnail = await this.storageService.createDownloadUrl(
        {
          bucket: this.storage.bucketThumbnails,
          key: videoThumbnailKey(video.id),
        },
        THUMBNAIL_URL_EXPIRES_IN_SECONDS,
      );
      return toVideoResponse(video, { thumbnail });
    }

    return toVideoResponse(video, {
      failureCode:
        video.status === VideoStatus.ERROR ? video.failure_code : null,
    });
  }

  /** Signs the original for playback, valid for 6h. */
  async createStreamUrl(
    publicId: string,
    userId: string | undefined,
  ): Promise<MediaUrlResponseDto> {
    const video = await this.findPlayableByPublicId(publicId, userId);
    return this.storageService.createDownloadUrl(
      this.sourceLocation(video.id),
      STREAM_URL_EXPIRES_IN_SECONDS,
    );
  }

  /** Signs the original to be saved under the video title, valid for 1h. */
  async createOriginalDownloadUrl(
    publicId: string,
    userId: string | undefined,
  ): Promise<MediaUrlResponseDto> {
    const video = await this.findPlayableByPublicId(publicId, userId);
    return this.storageService.createDownloadUrl(
      this.sourceLocation(video.id),
      DOWNLOAD_URL_EXPIRES_IN_SECONDS,
      // A ready video always has the container reported by ffprobe.
      buildContentDisposition(video.title, video.container!),
    );
  }

  /** Signs the requested parts of an open upload, valid for 1h. */
  async createPartUrls(
    userId: string,
    publicId: string,
    dto: PartUrlsDto,
  ): Promise<PartUrlsResponseDto> {
    const { video, location } = await this.loadOpenUpload(userId, publicId);

    const parts = await Promise.all(
      dto.partNumbers.map(async (partNumber) => ({
        partNumber,
        ...(await this.storageService.createPartUploadUrl(
          location,
          video.upload_id,
          partNumber,
          UPLOAD_PART_URL_EXPIRES_IN_SECONDS,
        )),
      })),
    );
    return { parts };
  }

  /** Lists the parts already stored for an open upload, in ascending order. */
  async listUploadedParts(
    userId: string,
    publicId: string,
  ): Promise<UploadedPartsResponseDto> {
    const { parts } = await this.loadOpenUpload(userId, publicId);
    return {
      parts: [...parts].sort((a, b) => a.partNumber - b.partNumber),
    };
  }

  /**
   * Completes the multipart, checks the object size and enqueues the processing.
   * Checks in order: owner (404), status (a non-draft is returned as is),
   * multipart (410/422) and size (422).
   *
   * The row stays locked until the commit, which serializes concurrent calls.
   * The job is enqueued before the commit: if that fails (503 when the queue is
   * unavailable) the video stays a draft, and calling again recovers it from the object already in storage.
   */
  async completeUpload(
    userId: string,
    publicId: string,
    dto: CompleteUploadDto,
  ): Promise<CompleteUploadResponseDto> {
    const { id } = await this.findOwnedByPublicId(userId, publicId);

    const { video, sizeMismatch } =
      await this.videoRepository.manager.transaction(async (manager) => {
        const video = await this.lockVideo(manager, id);
        if (video.status !== VideoStatus.DRAFT) {
          return { video, sizeMismatch: false };
        }

        const location: ObjectLocation = {
          bucket: this.storage.bucketOriginals,
          key: videoSourceKey(video.id),
        };
        const size = await this.completeMultipart(
          location,
          video.upload_id,
          dto,
        );

        if (size !== video.declared_size_bytes || size > VIDEO_MAX_SIZE_BYTES) {
          await this.runStorageOperation(() =>
            this.storageService.deleteObject(location),
          );
          await manager.update(Video, video.id, {
            status: VideoStatus.ERROR,
            failure_code: new UploadSizeMismatchException().errorCode,
          });
          // Thrown only after the commit, so the rollback does not undo it.
          return { video, sizeMismatch: true };
        }

        await manager.update(Video, video.id, {
          status: VideoStatus.PROCESSING,
        });
        await this.runQueueOperation(() =>
          this.videoQueueService.enqueue(video.id),
        );
        video.status = VideoStatus.PROCESSING;
        return { video, sizeMismatch: false };
      });

    if (sizeMismatch) throw new UploadSizeMismatchException();
    return { id: video.public_id, title: video.title, status: video.status };
  }

  /**
   * Discards a draft: aborts the multipart, deletes the object and removes the
   * record. Checks in order: owner (404), status (409).
   *
   * It holds the same row lock as completeUpload, so the two never run at once.
   * The record is removed last: if the storage fails the draft stays, and
   * calling again finishes the cleanup.
   */
  async cancelUpload(userId: string, publicId: string): Promise<void> {
    const { id } = await this.findOwnedByPublicId(userId, publicId);

    await this.videoRepository.manager.transaction(async (manager) => {
      const video = await this.lockVideo(manager, id);
      if (video.status !== VideoStatus.DRAFT) {
        throw new InvalidVideoStatusException();
      }

      const location: ObjectLocation = {
        bucket: this.storage.bucketOriginals,
        key: videoSourceKey(video.id),
      };
      await this.abortIfOpen(location, video.upload_id);
      // The multipart may have been completed already, leaving the object.
      await this.runStorageOperation(() =>
        this.storageService.deleteObject(location),
      );
      await manager.delete(Video, video.id);
    });
  }

  /**
   * Queues a new processing of a video that failed for a transient reason.
   * Checks in order: owner (404), status (409), permanent failure (422),
   * missing object (422) and locked job (409).
   *
   * The job is replaced before the commit: if the previous one is still locked
   * the rollback keeps the video in `error`.
   */
  async reprocess(
    userId: string,
    publicId: string,
  ): Promise<CompleteUploadResponseDto> {
    const { id } = await this.findOwnedByPublicId(userId, publicId);

    return this.videoRepository.manager.transaction(async (manager) => {
      const video = await this.lockVideo(manager, id);
      if (video.status !== VideoStatus.ERROR) {
        throw new InvalidVideoStatusException();
      }
      if (PERMANENT_FAILURE_CODES.has(video.failure_code ?? '')) {
        throw new VideoNotReprocessableException();
      }
      const object = await this.runStorageOperation(() =>
        this.storageService.headObject(this.sourceLocation(video.id)),
      );
      if (!object) throw new VideoNotReprocessableException();

      await manager.update(Video, video.id, {
        status: VideoStatus.PROCESSING,
      });
      await this.runQueueOperation(() =>
        this.videoQueueService.requeue(video.id),
      );
      return {
        id: video.public_id,
        title: video.title,
        status: VideoStatus.PROCESSING,
      };
    });
  }

  /**
   * Every lookup by the ID of the URL goes through here. PostgreSQL rejects a
   * NUL byte in text and no ID has one, so such an ID is simply not found.
   */
  private async findByPublicId(
    publicId: string,
    filter: FindOptionsWhere<Video> = {},
  ): Promise<Video> {
    if (publicId.includes('\0')) throw new VideoNotFoundException();
    const video = await this.videoRepository.findOne({
      where: { ...filter, public_id: publicId },
    });
    if (!video) throw new VideoNotFoundException();
    return video;
  }

  /**
   * The access policy: the owner sees the video in any status; everyone else,
   * anonymous included, only when ready, and otherwise gets the same 404 as for
   * an unknown ID.
   */
  private async findVisibleByPublicId(
    publicId: string,
    userId: string | undefined,
  ): Promise<Video> {
    const video = await this.findByPublicId(publicId);
    if (
      video.status !== VideoStatus.READY &&
      !(await this.isOwner(video, userId))
    ) {
      throw new VideoNotFoundException();
    }
    return video;
  }

  /** A visible video whose media can be delivered: only a ready one, owner included. */
  private async findPlayableByPublicId(
    publicId: string,
    userId: string | undefined,
  ): Promise<Video> {
    const video = await this.findVisibleByPublicId(publicId, userId);
    if (video.status !== VideoStatus.READY) throw new VideoNotFoundException();
    return video;
  }

  private sourceLocation(videoId: string): ObjectLocation {
    return {
      bucket: this.storage.bucketOriginals,
      key: videoSourceKey(videoId),
    };
  }

  /**
   * The owner of a video is the owner of its channel. An anonymous caller is
   * ruled out before any query: TypeORM drops an undefined filter, which would
   * match any channel.
   */
  private async isOwner(
    video: Video,
    userId: string | undefined,
  ): Promise<boolean> {
    if (userId === undefined) return false;
    const channel = await this.channelsService.findByUserId(userId);
    return channel?.id === video.channel_id;
  }

  /**
   * Reads the video again with a row lock held until the transaction ends,
   * because another call may have changed or removed it in the meantime.
   */
  private async lockVideo(manager: EntityManager, id: string): Promise<Video> {
    const video = await manager.findOne(Video, {
      where: { id },
      lock: { mode: 'pessimistic_write' },
    });
    if (!video) throw new VideoNotFoundException();
    return video;
  }

  /**
   * Turns an unavailable storage into a domain exception, logging the original
   * error. Inside a transaction, the rollback then releases the row.
   */
  private async runStorageOperation<T>(
    operation: () => Promise<T>,
  ): Promise<T> {
    try {
      return await operation();
    } catch (error) {
      if (error instanceof StorageUnavailableError) {
        this.logger.error(error.message);
        throw new StorageUnavailableException();
      }
      throw error;
    }
  }

  /**
   * Turns the queue errors into domain exceptions, logging the original one.
   * Thrown inside the transaction, so the rollback releases the row.
   */
  private async runQueueOperation(
    operation: () => Promise<void>,
  ): Promise<void> {
    try {
      await operation();
    } catch (error) {
      if (error instanceof VideoQueueUnavailableError) {
        this.logger.error(error.message, describeCause(error));
        throw new VideoQueueUnavailableException();
      }
      if (error instanceof VideoJobLockedError) {
        this.logger.warn(`${error.message}: ${describeCause(error)}`);
        throw new VideoJobLockedException();
      }
      throw error;
    }
  }

  /** A multipart that no longer exists is already aborted. */
  private async abortIfOpen(
    location: ObjectLocation,
    uploadId: string,
  ): Promise<void> {
    try {
      await this.runStorageOperation(() =>
        this.storageService.abortMultipartUpload(location, uploadId),
      );
    } catch (error) {
      if (!(error instanceof MultipartUploadNotFoundError)) throw error;
    }
  }

  /**
   * Completes the multipart and returns the size of the resulting object. A
   * multipart that no longer exists may have been completed by an earlier call
   * that failed afterwards, so the object decides: present, the flow goes on;
   * absent, the upload expired.
   */
  private async completeMultipart(
    location: ObjectLocation,
    uploadId: string,
    { parts }: CompleteUploadDto,
  ): Promise<number> {
    let multipartGone = false;
    try {
      await this.runStorageOperation(() =>
        this.storageService.completeMultipartUpload(location, uploadId, parts),
      );
    } catch (error) {
      if (error instanceof InvalidPartListError) {
        throw new InvalidUploadPartsException();
      }
      if (!(error instanceof MultipartUploadNotFoundError)) throw error;
      multipartGone = true;
    }

    const object = await this.runStorageOperation(() =>
      this.storageService.headObject(location),
    );
    if (object) return object.size;
    if (multipartGone) throw new UploadExpiredException();
    throw new Error(`Object ${location.key} missing after completion`);
  }

  /**
   * Checks in order: owner (404), status (409), existence of the multipart (410).
   * ListParts is only called for drafts, the only status that has a multipart.
   */
  private async loadOpenUpload(
    userId: string,
    publicId: string,
  ): Promise<{
    video: Video;
    location: ObjectLocation;
    parts: UploadedPart[];
  }> {
    const video = await this.findOwnedByPublicId(userId, publicId);
    if (video.status !== VideoStatus.DRAFT) {
      throw new InvalidVideoStatusException();
    }

    const location: ObjectLocation = {
      bucket: this.storage.bucketOriginals,
      key: videoSourceKey(video.id),
    };
    try {
      const parts = await this.runStorageOperation(() =>
        this.storageService.listParts(location, video.upload_id),
      );
      return { video, location, parts };
    } catch (error) {
      if (error instanceof MultipartUploadNotFoundError) {
        throw new UploadExpiredException();
      }
      throw error;
    }
  }

  /** Retries with a new public ID when it collides with an existing one. */
  private async insertDraft(
    data: Pick<
      Video,
      'id' | 'channel_id' | 'title' | 'upload_id' | 'declared_size_bytes'
    >,
  ): Promise<Video> {
    for (let attempt = 1; ; attempt++) {
      try {
        return await this.videoRepository.save(
          this.videoRepository.create({
            ...data,
            public_id: generatePublicId(),
            status: VideoStatus.DRAFT,
          }),
        );
      } catch (error) {
        const collision = isPgUniqueViolationOnColumn(error, PUBLIC_ID_COLUMN);
        if (!collision || attempt >= PUBLIC_ID_MAX_ATTEMPTS) throw error;
      }
    }
  }

  /** Compensation: a failed abort is logged so it does not hide the original error. */
  private async abortUploadAfterFailure(
    location: ObjectLocation,
    uploadId: string,
  ): Promise<void> {
    try {
      await this.storageService.abortMultipartUpload(location, uploadId);
    } catch (abortError) {
      this.logger.error(
        `Could not abort multipart upload ${location.key}`,
        abortError instanceof Error ? abortError.stack : String(abortError),
      );
    }
  }
}
