import { ApiProperty } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import {
  IsIn,
  IsInt,
  IsNotEmpty,
  IsString,
  Max,
  MaxLength,
  Min,
  NotContains,
} from 'class-validator';
import {
  VIDEO_MAX_SIZE_BYTES,
  VIDEO_MIME_TYPES,
  VIDEO_TITLE_MAX_LENGTH,
} from '../videos.constants';

export class CreateVideoDto {
  @ApiProperty({
    description: 'Video title, without leading or trailing spaces',
    minLength: 1,
    maxLength: VIDEO_TITLE_MAX_LENGTH,
    example: 'My first video',
  })
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  )
  @IsString()
  @IsNotEmpty()
  @MaxLength(VIDEO_TITLE_MAX_LENGTH)
  // PostgreSQL does not store this character in text.
  @NotContains('\0', { message: '$property must not contain null bytes' })
  title: string;

  @ApiProperty({
    description: 'MIME type of the file that will be uploaded',
    enum: VIDEO_MIME_TYPES,
    example: 'video/mp4',
  })
  @IsIn(VIDEO_MIME_TYPES)
  mimeType: (typeof VIDEO_MIME_TYPES)[number];

  @ApiProperty({
    description: 'Size of the file in bytes, up to 10 GB',
    type: 'integer',
    minimum: 1,
    maximum: VIDEO_MAX_SIZE_BYTES,
    example: 262144000,
  })
  @IsInt()
  @Min(1)
  @Max(VIDEO_MAX_SIZE_BYTES)
  sizeBytes: number;
}
