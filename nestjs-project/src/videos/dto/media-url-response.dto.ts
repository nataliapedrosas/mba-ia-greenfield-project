import { ApiProperty } from '@nestjs/swagger';

export class MediaUrlResponseDto {
  @ApiProperty({
    description: 'Presigned URL of the original file, served by the storage',
  })
  url: string;

  @ApiProperty({
    type: String,
    format: 'date-time',
    description: 'Expiry of url',
  })
  expiresAt: Date;
}
