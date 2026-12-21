export abstract class StorageError extends Error {
  constructor(message: string, cause: unknown) {
    super(message, { cause });
    this.name = this.constructor.name;
  }
}

/** The multipart upload does not exist: completed, aborted or expired. */
export class MultipartUploadNotFoundError extends StorageError {
  constructor(cause: unknown) {
    super('Multipart upload does not exist', cause);
  }
}

/** The storage refused the part list; the multipart upload is still open. */
export class InvalidPartListError extends StorageError {
  constructor(
    public readonly reason: string,
    cause: unknown,
  ) {
    super(`Part list refused by the storage: ${reason}`, cause);
  }
}
