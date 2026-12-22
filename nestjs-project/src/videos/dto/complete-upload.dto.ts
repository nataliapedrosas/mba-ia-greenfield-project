import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  ArrayUnique,
  IsArray,
  IsInt,
  IsNotEmpty,
  IsObject,
  IsString,
  Max,
  Min,
  ValidateNested,
} from 'class-validator';
import { UPLOAD_MAX_PART_NUMBER } from '../videos.constants';

export class CompletedPartDto {
  /** Number of the uploaded part, from 1 to 96. */
  @IsInt()
  @Min(1)
  @Max(UPLOAD_MAX_PART_NUMBER)
  partNumber: number;

  /** ETag returned by the storage when the part was uploaded. */
  @IsString()
  @IsNotEmpty()
  etag: string;
}

export class CompleteUploadDto {
  /** Uploaded parts, in ascending order of partNumber, without repetition. */
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(UPLOAD_MAX_PART_NUMBER)
  @ArrayUnique((part: CompletedPartDto) => part?.partNumber)
  @IsObject({ each: true })
  @ValidateNested({ each: true })
  @Type(() => CompletedPartDto)
  parts: CompletedPartDto[];
}
