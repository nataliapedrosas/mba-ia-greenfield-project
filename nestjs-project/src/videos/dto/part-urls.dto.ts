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
  /** Numbers of the parts to sign, from 1 to 96, without repetition. */
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(UPLOAD_MAX_PART_NUMBER)
  @ArrayUnique()
  @IsInt({ each: true })
  @Min(1, { each: true })
  @Max(UPLOAD_MAX_PART_NUMBER, { each: true })
  partNumbers: number[];
}
