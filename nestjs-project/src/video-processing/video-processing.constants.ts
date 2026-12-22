export const THUMBNAIL_CONTENT_TYPE = 'image/jpeg';

export const TEMP_DIR_PREFIX = 'video-processing-';

/** Sanitized messages stored with the video; the technical detail is logged. */
export const FAILURE_MESSAGES = {
  INVALID_MEDIA: 'The file could not be read as a video',
  UNSUPPORTED_MEDIA_FORMAT: 'The video container or codec is not supported',
  PROCESSING_RETRIES_EXHAUSTED: 'Processing failed after all attempts',
} as const;

export type ProcessingFailureCode = keyof typeof FAILURE_MESSAGES;
