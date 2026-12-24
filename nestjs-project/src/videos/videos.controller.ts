import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Post,
} from '@nestjs/common';
import {
  ApiBearerAuth,
  ApiBody,
  ApiOperation,
  ApiParam,
  ApiResponse,
  ApiSecurity,
  ApiTags,
  getSchemaPath,
} from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import type { JwtPayload } from '../auth/auth.types';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { OptionalAuth } from '../auth/decorators/optional-auth.decorator';
import { ApiErrorEnvelope } from '../common/openapi/api-error-envelope.dto';
import { CompleteUploadResponseDto } from './dto/complete-upload-response.dto';
import { CompleteUploadDto } from './dto/complete-upload.dto';
import { CreateVideoResponseDto } from './dto/create-video-response.dto';
import { CreateVideoDto } from './dto/create-video.dto';
import { MediaUrlResponseDto } from './dto/media-url-response.dto';
import { PartUrlsDto } from './dto/part-urls.dto';
import {
  PartUrlsResponseDto,
  UploadedPartsResponseDto,
} from './dto/upload-parts-response.dto';
import { VideoResponseDto } from './dto/video-response.dto';
import { VIDEOS_THROTTLE } from './videos.constants';
import { VideosService } from './videos.service';

// The {id} of every route below, documented once.
const ApiVideoIdParam = () =>
  ApiParam({
    name: 'id',
    description: 'Short public ID of the video',
    example: 'dQw4w9WgXcQ',
  });

@ApiTags('videos')
@Throttle(VIDEOS_THROTTLE)
@Controller('videos')
export class VideosController {
  constructor(private readonly videosService: VideosService) {}

  @Post()
  @HttpCode(HttpStatus.CREATED)
  @ApiBearerAuth('access-token')
  @ApiBody({ type: CreateVideoDto })
  @ApiOperation({
    summary: 'Start a video upload',
    description:
      "Creates a draft video in the authenticated user's channel and opens the multipart upload. The response tells the client how to split the file into parts.",
  })
  @ApiResponse({
    status: 201,
    description: 'Draft created and multipart upload started',
    type: CreateVideoResponseDto,
  })
  @ApiResponse({
    status: 400,
    description: 'VALIDATION_ERROR: Validation failed',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 401,
    description: 'Missing or invalid access token',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 429,
    description: 'Too many requests',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 503,
    description:
      'STORAGE_UNAVAILABLE: Storage unavailable, no video is created',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  async startUpload(
    @CurrentUser() user: JwtPayload,
    @Body() dto: CreateVideoDto,
  ): Promise<CreateVideoResponseDto> {
    return this.videosService.startUpload(user.sub, dto);
  }

  @Get(':id')
  @OptionalAuth()
  // An empty requirement next to the bearer one documents the token as optional.
  @ApiSecurity({})
  @ApiBearerAuth('access-token')
  @ApiVideoIdParam()
  @ApiOperation({
    summary: 'Get a video',
    description:
      'Public address of a video. The owner sees it in any status; everyone else only when it is ready.',
  })
  @ApiResponse({
    status: 200,
    description: 'The video',
    type: VideoResponseDto,
  })
  @ApiResponse({
    status: 401,
    description: 'Invalid or expired access token',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 404,
    description:
      'VIDEO_NOT_FOUND: Video not found, or not ready and the caller is not its owner',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 429,
    description: 'Too many requests',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  async getVideo(
    @CurrentUser() user: JwtPayload | undefined,
    @Param('id') id: string,
  ): Promise<VideoResponseDto> {
    return this.videosService.getVideo(id, user?.sub);
  }

  @Get(':id/stream')
  @OptionalAuth()
  @ApiSecurity({})
  @ApiBearerAuth('access-token')
  @ApiVideoIdParam()
  @ApiOperation({
    summary: 'Get a URL to stream a video',
    description:
      'Presigned URL of the original file, valid for 6 hours. Request it with Range straight from the storage.',
  })
  @ApiResponse({
    status: 200,
    description: 'Presigned URL of the original',
    type: MediaUrlResponseDto,
  })
  @ApiResponse({
    status: 401,
    description: 'Invalid or expired access token',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 404,
    description:
      'VIDEO_NOT_FOUND: Video not found or not ready, for its owner too',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 429,
    description: 'Too many requests',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  async getStreamUrl(
    @CurrentUser() user: JwtPayload | undefined,
    @Param('id') id: string,
  ): Promise<MediaUrlResponseDto> {
    return this.videosService.createStreamUrl(id, user?.sub);
  }

  @Get(':id/download')
  @OptionalAuth()
  @ApiSecurity({})
  @ApiBearerAuth('access-token')
  @ApiVideoIdParam()
  @ApiOperation({
    summary: 'Get a URL to download a video',
    description:
      'Presigned URL of the original file, valid for 1 hour. The storage answers it as an attachment named after the title.',
  })
  @ApiResponse({
    status: 200,
    description: 'Presigned URL that downloads the original',
    type: MediaUrlResponseDto,
  })
  @ApiResponse({
    status: 401,
    description: 'Invalid or expired access token',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 404,
    description:
      'VIDEO_NOT_FOUND: Video not found or not ready, for its owner too',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 429,
    description: 'Too many requests',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  async getDownloadUrl(
    @CurrentUser() user: JwtPayload | undefined,
    @Param('id') id: string,
  ): Promise<MediaUrlResponseDto> {
    return this.videosService.createOriginalDownloadUrl(id, user?.sub);
  }

  @Post(':id/upload/part-urls')
  @HttpCode(HttpStatus.OK)
  @ApiBearerAuth('access-token')
  @ApiVideoIdParam()
  @ApiBody({ type: PartUrlsDto })
  @ApiOperation({
    summary: 'Get presigned URLs for upload parts',
    description:
      'Signs the requested parts of the draft multipart upload. Each URL accepts a PUT with the part bytes and is valid for 1 hour.',
  })
  @ApiResponse({
    status: 200,
    description: 'One presigned URL per requested part',
    type: PartUrlsResponseDto,
  })
  @ApiResponse({
    status: 400,
    description: 'VALIDATION_ERROR: Validation failed',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 401,
    description: 'Missing or invalid access token',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 404,
    description: 'VIDEO_NOT_FOUND: Video not found or owned by another user',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 409,
    description: 'INVALID_VIDEO_STATUS: Video is not a draft',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 410,
    description: 'UPLOAD_EXPIRED: The multipart upload no longer exists',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 429,
    description: 'Too many requests',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 503,
    description:
      'STORAGE_UNAVAILABLE: Storage unavailable, the video is unchanged',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  async createPartUrls(
    @CurrentUser() user: JwtPayload,
    @Param('id') id: string,
    @Body() dto: PartUrlsDto,
  ): Promise<PartUrlsResponseDto> {
    return this.videosService.createPartUrls(user.sub, id, dto);
  }

  @Get(':id/upload/parts')
  @ApiBearerAuth('access-token')
  @ApiVideoIdParam()
  @ApiOperation({
    summary: 'List the uploaded parts',
    description:
      'Lists the parts already stored for the draft multipart upload, so the client can resume it.',
  })
  @ApiResponse({
    status: 200,
    description: 'Uploaded parts in ascending order of partNumber',
    type: UploadedPartsResponseDto,
  })
  @ApiResponse({
    status: 401,
    description: 'Missing or invalid access token',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 404,
    description: 'VIDEO_NOT_FOUND: Video not found or owned by another user',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 409,
    description: 'INVALID_VIDEO_STATUS: Video is not a draft',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 410,
    description: 'UPLOAD_EXPIRED: The multipart upload no longer exists',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 429,
    description: 'Too many requests',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 503,
    description:
      'STORAGE_UNAVAILABLE: Storage unavailable, the video is unchanged',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  async listUploadedParts(
    @CurrentUser() user: JwtPayload,
    @Param('id') id: string,
  ): Promise<UploadedPartsResponseDto> {
    return this.videosService.listUploadedParts(user.sub, id);
  }

  @Post(':id/upload/complete')
  @HttpCode(HttpStatus.ACCEPTED)
  @ApiBearerAuth('access-token')
  @ApiVideoIdParam()
  @ApiBody({ type: CompleteUploadDto })
  @ApiOperation({
    summary: 'Complete a video upload',
    description:
      'Completes the multipart upload, checks the file size and queues the processing. Repeating the call returns the current status without queuing again.',
  })
  @ApiResponse({
    status: 202,
    description: 'Processing queued, or the current status of the video',
    type: CompleteUploadResponseDto,
  })
  @ApiResponse({
    status: 400,
    description: 'VALIDATION_ERROR: Validation failed',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 401,
    description: 'Missing or invalid access token',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 404,
    description: 'VIDEO_NOT_FOUND: Video not found or owned by another user',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 410,
    description:
      'UPLOAD_EXPIRED: Neither the multipart upload nor the object exists',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 422,
    description:
      'INVALID_UPLOAD_PARTS or UPLOAD_SIZE_MISMATCH: Parts list rejected, or uploaded size differs from the declared one',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 429,
    description: 'Too many requests',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 503,
    description:
      'STORAGE_UNAVAILABLE or VIDEO_QUEUE_UNAVAILABLE: Storage or processing queue unavailable, the video is unchanged',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  async completeUpload(
    @CurrentUser() user: JwtPayload,
    @Param('id') id: string,
    @Body() dto: CompleteUploadDto,
  ): Promise<CompleteUploadResponseDto> {
    return this.videosService.completeUpload(user.sub, id, dto);
  }

  @Post(':id/reprocess')
  @HttpCode(HttpStatus.ACCEPTED)
  @ApiBearerAuth('access-token')
  @ApiVideoIdParam()
  @ApiOperation({
    summary: 'Reprocess a failed video',
    description:
      'Queues the processing again for a video that failed for a transient reason and still has its uploaded file.',
  })
  @ApiResponse({
    status: 202,
    description: 'Processing queued again',
    type: CompleteUploadResponseDto,
  })
  @ApiResponse({
    status: 401,
    description: 'Missing or invalid access token',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 404,
    description: 'VIDEO_NOT_FOUND: Video not found or owned by another user',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 409,
    description:
      'INVALID_VIDEO_STATUS or VIDEO_JOB_LOCKED: Video is not in error, or its previous processing job is still locked',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 422,
    description:
      'VIDEO_NOT_REPROCESSABLE: Permanent failure, or the uploaded file no longer exists',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 429,
    description: 'Too many requests',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 503,
    description:
      'STORAGE_UNAVAILABLE or VIDEO_QUEUE_UNAVAILABLE: Storage or processing queue unavailable, the video is unchanged',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  async reprocess(
    @CurrentUser() user: JwtPayload,
    @Param('id') id: string,
  ): Promise<CompleteUploadResponseDto> {
    return this.videosService.reprocess(user.sub, id);
  }

  @Delete(':id/upload')
  @HttpCode(HttpStatus.NO_CONTENT)
  @ApiBearerAuth('access-token')
  @ApiVideoIdParam()
  @ApiOperation({
    summary: 'Cancel a video upload',
    description:
      'Discards a draft video: aborts the multipart upload, deletes the uploaded object and removes the video.',
  })
  @ApiResponse({ status: 204, description: 'Draft and uploaded data removed' })
  @ApiResponse({
    status: 401,
    description: 'Missing or invalid access token',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 404,
    description: 'VIDEO_NOT_FOUND: Video not found or owned by another user',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 409,
    description: 'INVALID_VIDEO_STATUS: Video is not a draft',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 429,
    description: 'Too many requests',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  @ApiResponse({
    status: 503,
    description:
      'STORAGE_UNAVAILABLE: Storage unavailable, the video is unchanged',
    schema: { $ref: getSchemaPath(ApiErrorEnvelope) },
  })
  async cancelUpload(
    @CurrentUser() user: JwtPayload,
    @Param('id') id: string,
  ): Promise<void> {
    await this.videosService.cancelUpload(user.sub, id);
  }
}
