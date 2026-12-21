import { ApiProperty } from '@nestjs/swagger';
import { VideoStatus } from '../entities/video.entity';

export class CreateVideoResponseDto {
  @ApiProperty({ example: 'dQw4w9WgXcQ', description: 'Short public ID' })
  id: string;

  @ApiProperty({ example: 'My first video' })
  title: string;

  @ApiProperty({ enum: VideoStatus, example: VideoStatus.DRAFT })
  status: VideoStatus;

  @ApiProperty({ example: 104857600, description: 'Size of each part, bytes' })
  partSize: number;

  @ApiProperty({ example: 3, description: 'Number of parts to upload' })
  partCount: number;
}
