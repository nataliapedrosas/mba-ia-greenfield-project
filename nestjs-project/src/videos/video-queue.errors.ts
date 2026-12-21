/** A worker holds the lock of the job, so it cannot be replaced now. */
export class VideoJobLockedError extends Error {
  constructor(videoId: string, cause: unknown) {
    super(`Processing job of video ${videoId} is locked`, { cause });
    this.name = this.constructor.name;
  }
}
