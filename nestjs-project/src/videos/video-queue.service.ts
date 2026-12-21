import { InjectQueue } from '@nestjs/bullmq';
import { Injectable } from '@nestjs/common';
import { Queue } from 'bullmq';
import {
  PROCESS_VIDEO_JOB,
  PROCESS_VIDEO_JOB_OPTIONS,
  VIDEO_PROCESSING_QUEUE,
} from './video-queue.constants';
import { VideoJobLockedError } from './video-queue.errors';
import type { ProcessVideoJobData } from './video-queue.types';

@Injectable()
export class VideoQueueService {
  constructor(
    @InjectQueue(VIDEO_PROCESSING_QUEUE)
    private readonly queue: Queue<ProcessVideoJobData>,
  ) {}

  /** Ignored by BullMQ while a job of the same video is still in the queue. */
  async enqueue(videoId: string): Promise<void> {
    await this.queue.add(
      PROCESS_VIDEO_JOB,
      { videoId },
      { ...PROCESS_VIDEO_JOB_OPTIONS, jobId: videoId },
    );
  }

  /** Replaces the previous job of the video, so the attempts start over. */
  async requeue(videoId: string): Promise<void> {
    const job = await this.queue.getJob(videoId);
    if (job) {
      try {
        await job.remove();
      } catch (error) {
        throw new VideoJobLockedError(videoId, error);
      }
    }
    await this.enqueue(videoId);
  }
}
