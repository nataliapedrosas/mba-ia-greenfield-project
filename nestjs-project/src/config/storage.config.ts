import { registerAs } from '@nestjs/config';

export default registerAs('storage', () => ({
  endpoint: process.env.STORAGE_ENDPOINT || 'http://minio:9000',
  // Used only to sign URLs: the host is part of the signature.
  publicEndpoint:
    process.env.STORAGE_PUBLIC_ENDPOINT || 'http://localhost:9000',
  region: process.env.STORAGE_REGION || 'us-east-1',
  accessKey: process.env.STORAGE_ACCESS_KEY!,
  secretKey: process.env.STORAGE_SECRET_KEY!,
  bucketOriginals: process.env.STORAGE_BUCKET_ORIGINALS || 'video-originals',
  bucketThumbnails: process.env.STORAGE_BUCKET_THUMBNAILS || 'video-thumbnails',
}));
