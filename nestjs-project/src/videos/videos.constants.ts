export const VIDEO_MIME_TYPES = ['video/mp4', 'video/webm'] as const;

export const VIDEO_TITLE_MAX_LENGTH = 100;

// 10 GB, the largest upload the platform accepts.
export const VIDEO_MAX_SIZE_BYTES = 10_000_000_000;

// 100 MiB: the largest upload then takes 96 parts, under the S3 limit of 10000.
export const UPLOAD_PART_SIZE_BYTES = 104_857_600;

// Parts of the largest upload (10 GB / 100 MiB).
export const UPLOAD_MAX_PART_NUMBER = 96;

// Validity of the presigned URLs of upload parts.
export const UPLOAD_PART_URL_EXPIRES_IN_SECONDS = 3600;

// Validity of the presigned URL of the thumbnail.
export const THUMBNAIL_URL_EXPIRES_IN_SECONDS = 3600;

// Validity of the presigned URL of the original, by use. A player makes many
// Range requests while playing, all with the same URL; a download only has its
// signature checked when the transfer starts.
export const STREAM_URL_EXPIRES_IN_SECONDS = 6 * 3600;
export const DOWNLOAD_URL_EXPIRES_IN_SECONDS = 3600;

// failure_code values that a new processing attempt cannot fix.
export const PERMANENT_FAILURE_CODES: ReadonlySet<string> = new Set([
  'UPLOAD_SIZE_MISMATCH',
  'UNSUPPORTED_MEDIA_FORMAT',
  'INVALID_MEDIA',
]);

export const VIDEO_SOURCE_KEY_PREFIX = 'videos';

export const PUBLIC_ID_COLUMN = 'public_id';
export const PUBLIC_ID_MAX_ATTEMPTS = 5;

// Overrides the global limit of the throttler (10 req/60s) for the whole controller.
export const VIDEOS_THROTTLE = {
  default: { limit: 100, ttl: 60_000 },
} as const;

export function videoSourceKey(videoId: string): string {
  return `${VIDEO_SOURCE_KEY_PREFIX}/${videoId}/source`;
}

export function videoThumbnailKey(videoId: string): string {
  return `${VIDEO_SOURCE_KEY_PREFIX}/${videoId}/thumbnail.jpg`;
}
