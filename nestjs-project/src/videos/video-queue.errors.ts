/** A worker holds the lock of the job, so it cannot be replaced now. */
export class VideoJobLockedError extends Error {
  constructor(videoId: string, cause: unknown) {
    super(`Processing job of video ${videoId} is locked`, { cause });
    this.name = this.constructor.name;
  }
}

/** The queue did not answer in time or the connection to Redis failed. */
export class VideoQueueUnavailableError extends Error {
  constructor(videoId: string, cause: unknown) {
    super(`Processing queue unavailable for video ${videoId}`, { cause });
    this.name = this.constructor.name;
  }
}

export class QueueDeadlineExceededError extends Error {
  constructor(timeoutMs: number) {
    super(`Queue did not answer within ${timeoutMs} ms`);
    this.name = this.constructor.name;
  }
}
