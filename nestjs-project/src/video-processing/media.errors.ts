export abstract class MediaError extends Error {
  constructor(message: string, cause?: unknown) {
    super(message, { cause });
    this.name = this.constructor.name;
  }
}

/** The file cannot be read as a video. Permanent: retrying does not help. */
export class InvalidMediaError extends MediaError {
  readonly failureCode = 'INVALID_MEDIA';
}

/** Readable, but the container or a codec is not accepted. Permanent. */
export class UnsupportedMediaFormatError extends MediaError {
  readonly failureCode = 'UNSUPPORTED_MEDIA_FORMAT';
}

/** The process or the machine failed: the same file may succeed later. */
export class TransientMediaError extends MediaError {}
