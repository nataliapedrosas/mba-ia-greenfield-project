import { Transform } from 'class-transformer';
import {
  IsIn,
  IsInt,
  IsNotEmpty,
  IsString,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import {
  VIDEO_MAX_SIZE_BYTES,
  VIDEO_MIME_TYPES,
  VIDEO_TITLE_MAX_LENGTH,
} from '../videos.constants';

export class CreateVideoDto {
  /** Video title, without leading or trailing spaces. */
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim() : value,
  )
  @IsString()
  @IsNotEmpty()
  @MaxLength(VIDEO_TITLE_MAX_LENGTH)
  title: string;

  /** MIME type of the file that will be uploaded. */
  @IsIn(VIDEO_MIME_TYPES)
  mimeType: (typeof VIDEO_MIME_TYPES)[number];

  /** Size of the file in bytes, up to 10 GB. */
  @IsInt()
  @Min(1)
  @Max(VIDEO_MAX_SIZE_BYTES)
  sizeBytes: number;
}
