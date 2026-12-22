import { ApiProperty } from '@nestjs/swagger';

export class PartUrlDto {
  @ApiProperty({ example: 1 })
  partNumber: number;

  @ApiProperty({
    description: 'Presigned URL; send the part bytes with PUT',
  })
  url: string;

  @ApiProperty({ type: String, format: 'date-time' })
  expiresAt: Date;
}

export class PartUrlsResponseDto {
  @ApiProperty({ type: [PartUrlDto] })
  parts: PartUrlDto[];
}

export class UploadedPartDto {
  @ApiProperty({ example: 1 })
  partNumber: number;

  @ApiProperty({ example: '"d41d8cd98f00b204e9800998ecf8427e"' })
  etag: string;

  @ApiProperty({ example: 104857600, description: 'Part size, bytes' })
  size: number;
}

export class UploadedPartsResponseDto {
  @ApiProperty({
    type: [UploadedPartDto],
    description: 'Ascending order of partNumber',
  })
  parts: UploadedPartDto[];
}
