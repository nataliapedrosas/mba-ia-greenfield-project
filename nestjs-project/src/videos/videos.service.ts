import { Inject, Injectable, Logger } from '@nestjs/common';
import type { ConfigType } from '@nestjs/config';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { ChannelsService } from '../channels/channels.service';
import { isPgUniqueViolationOnColumn } from '../common/database/pg-errors.util';
import storageConfig from '../config/storage.config';
import {
  InvalidVideoStatusException,
  UploadExpiredException,
  VideoNotFoundException,
} from '../common/exceptions/domain.exception';
import { MultipartUploadNotFoundError } from '../storage/storage.errors';
import { StorageService } from '../storage/storage.service';
import type { ObjectLocation, UploadedPart } from '../storage/storage.types';
import { CreateVideoResponseDto } from './dto/create-video-response.dto';
import { CreateVideoDto } from './dto/create-video.dto';
import { PartUrlsDto } from './dto/part-urls.dto';
import {
  PartUrlsResponseDto,
  UploadedPartsResponseDto,
} from './dto/upload-parts-response.dto';
import { Video, VideoStatus } from './entities/video.entity';
import { generatePublicId } from './public-id.util';
import {
  PUBLIC_ID_COLUMN,
  PUBLIC_ID_MAX_ATTEMPTS,
  UPLOAD_PART_SIZE_BYTES,
  UPLOAD_PART_URL_EXPIRES_IN_SECONDS,
  videoSourceKey,
} from './videos.constants';
import { randomUUID } from 'node:crypto';

@Injectable()
export class VideosService {
  private readonly logger = new Logger(VideosService.name);

  constructor(
    @InjectRepository(Video)
    private readonly videoRepository: Repository<Video>,
    private readonly channelsService: ChannelsService,
    private readonly storageService: StorageService,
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
    const uploadId = await this.storageService.createMultipartUpload(
      location,
      dto.mimeType,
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
    const video = await this.videoRepository.findOne({
      where: { public_id: publicId, channel: { user_id: userId } },
    });
    if (!video) throw new VideoNotFoundException();
    return video;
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
      const parts = await this.storageService.listParts(
        location,
        video.upload_id,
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
