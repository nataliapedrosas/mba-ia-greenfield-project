import { ApiProperty } from '@nestjs/swagger';
import type { PresignedUrl } from '../../storage/storage.types';
import { Video, VideoStatus } from '../entities/video.entity';

export class VideoResponseDto {
  @ApiProperty({ example: 'dQw4w9WgXcQ', description: 'Short public ID' })
  id: string;

  @ApiProperty({ example: 'My first video' })
  title: string;

  @ApiProperty({ enum: VideoStatus, example: VideoStatus.READY })
  status: VideoStatus;

  @ApiProperty({
    required: false,
    example: 'PROCESSING_RETRIES_EXHAUSTED',
    description: 'Only sent to the owner, while the status is error',
  })
  failureCode?: string;

  @ApiProperty({
    type: Number,
    nullable: true,
    example: 12.5,
    description: 'Seconds; null unless ready',
  })
  duration: number | null;

  @ApiProperty({ type: Number, nullable: true, example: 1920 })
  width: number | null;

  @ApiProperty({ type: Number, nullable: true, example: 1080 })
  height: number | null;

  @ApiProperty({ type: String, nullable: true, example: 'h264' })
  videoCodec: string | null;

  @ApiProperty({
    type: String,
    nullable: true,
    example: 'aac',
    description: 'Null unless ready, and for a video without audio',
  })
  audioCodec: string | null;

  @ApiProperty({
    type: String,
    nullable: true,
    example: 'mov,mp4,m4a,3gp,3g2,mj2',
    description: 'Container reported by ffprobe; null unless ready',
  })
  container: string | null;

  @ApiProperty({
    type: Number,
    nullable: true,
    example: 1048576,
    description: 'File size in bytes; null unless ready',
  })
  sizeBytes: number | null;

  @ApiProperty({ type: String, format: 'date-time' })
  createdAt: Date;

  @ApiProperty({ type: String, format: 'date-time' })
  updatedAt: Date;

  @ApiProperty({
    type: String,
    nullable: true,
    description: 'Presigned URL of the JPEG thumbnail; null unless ready',
  })
  thumbnailUrl: string | null;

  @ApiProperty({
    type: String,
    format: 'date-time',
    nullable: true,
    description: 'Expiry of thumbnailUrl; null unless ready',
  })
  thumbnailUrlExpiresAt: Date | null;
}

/**
 * Maps a video to the public resource. Media metadata is only exposed for a
 * ready video, whatever the row holds. `failureCode` is left out of the object
 * unless the caller provides it.
 */
export function toVideoResponse(
  video: Video,
  {
    thumbnail,
    failureCode,
  }: { thumbnail?: PresignedUrl; failureCode?: string | null },
): VideoResponseDto {
  const ready = video.status === VideoStatus.READY;
  return {
    id: video.public_id,
    title: video.title,
    status: video.status,
    ...(failureCode ? { failureCode } : {}),
    duration: ready ? video.duration : null,
    width: ready ? video.width : null,
    height: ready ? video.height : null,
    videoCodec: ready ? video.video_codec : null,
    audioCodec: ready ? video.audio_codec : null,
    container: ready ? video.container : null,
    sizeBytes: ready ? video.size_bytes : null,
    createdAt: video.created_at,
    updatedAt: video.updated_at,
    thumbnailUrl: thumbnail?.url ?? null,
    thumbnailUrlExpiresAt: thumbnail?.expiresAt ?? null,
  };
}
