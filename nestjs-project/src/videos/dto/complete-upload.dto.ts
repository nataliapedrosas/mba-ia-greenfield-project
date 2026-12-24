import { ApiProperty } from '@nestjs/swagger';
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
  NotContains,
  ValidateNested,
} from 'class-validator';
import { UPLOAD_MAX_PART_NUMBER } from '../videos.constants';

export class CompletedPartDto {
  @ApiProperty({
    description: 'Number of the uploaded part',
    type: 'integer',
    minimum: 1,
    maximum: UPLOAD_MAX_PART_NUMBER,
    example: 1,
  })
  @IsInt()
  @Min(1)
  @Max(UPLOAD_MAX_PART_NUMBER)
  partNumber: number;

  @ApiProperty({
    description: 'ETag returned by the storage when the part was uploaded',
    minLength: 1,
    example: '"d41d8cd98f00b204e9800998ecf8427e"',
  })
  @IsString()
  @IsNotEmpty()
  // It goes into the XML sent to the storage, which cannot carry this character.
  @NotContains('\0', { message: '$property must not contain null bytes' })
  etag: string;
}

export class CompleteUploadDto {
  @ApiProperty({
    description:
      'Uploaded parts, in ascending order of partNumber, without repeating one',
    type: () => [CompletedPartDto],
    minItems: 1,
    maxItems: UPLOAD_MAX_PART_NUMBER,
  })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(UPLOAD_MAX_PART_NUMBER)
  @ArrayUnique((part: CompletedPartDto) => part?.partNumber)
  @IsObject({ each: true })
  @ValidateNested({ each: true })
  @Type(() => CompletedPartDto)
  parts: CompletedPartDto[];
}
