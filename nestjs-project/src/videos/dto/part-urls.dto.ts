import { ApiProperty } from '@nestjs/swagger';
import {
  ArrayMaxSize,
  ArrayMinSize,
  ArrayUnique,
  IsArray,
  IsInt,
  Max,
  Min,
} from 'class-validator';
import { UPLOAD_MAX_PART_NUMBER } from '../videos.constants';

export class PartUrlsDto {
  @ApiProperty({
    description: 'Numbers of the parts to sign, without repetition',
    type: 'array',
    items: { type: 'integer', minimum: 1, maximum: UPLOAD_MAX_PART_NUMBER },
    minItems: 1,
    maxItems: UPLOAD_MAX_PART_NUMBER,
    uniqueItems: true,
    example: [1, 2, 3],
  })
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(UPLOAD_MAX_PART_NUMBER)
  @ArrayUnique()
  @IsInt({ each: true })
  @Min(1, { each: true })
  @Max(UPLOAD_MAX_PART_NUMBER, { each: true })
  partNumbers: number[];
}
