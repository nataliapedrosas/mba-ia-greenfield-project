import { InjectQueue } from '@nestjs/bullmq';
import {
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import { Queue } from 'bullmq';
import {
  PROCESS_VIDEO_JOB,
  PROCESS_VIDEO_JOB_OPTIONS,
  QUEUE_REQUEST_TIMEOUT_MS,
  VIDEO_PROCESSING_QUEUE,
} from './video-queue.constants';
import { runWithDeadline } from './queue-deadline.util';
import { isQueueConnectionFailure } from './queue-connection-failure.util';
import {
  VideoJobLockedError,
  VideoQueueUnavailableError,
} from './video-queue.errors';
import type { ProcessVideoJobData } from './video-queue.types';

/** What the shutdown needs from the Redis client of the queue. */
interface ProducerClient {
  readonly status: string;
  once(event: 'end', listener: () => void): unknown;
  disconnect(): void;
}

/** Sends one command, unless the deadline of the request has already passed. */
type SendCommand = <T>(command: () => Promise<T>) => Promise<T>;

@Injectable()
export class VideoQueueService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(VideoQueueService.name);
  /** Set once the queue has reached Redis. */
  private client: ProducerClient | undefined;

  constructor(
    @InjectQueue(VIDEO_PROCESSING_QUEUE)
    private readonly queue: Queue<ProcessVideoJobData>,
  ) {}

  onModuleInit(): void {
    // Not awaited: the application must start while Redis is unreachable.
    void this.keepClient();
  }

  /**
   * Closing the queue sends QUIT, which is rejected while disconnected because
   * the offline queue is off. Ending the client first lets the close succeed.
   * A client that never connected is closed by BullMQ itself.
   */
  async onModuleDestroy(): Promise<void> {
    const client = this.client;
    if (!client || client.status === 'ready' || client.status === 'end') return;
    const ended = new Promise<void>((resolve) => client.once('end', resolve));
    client.disconnect();
    await ended;
  }

  private async keepClient(): Promise<void> {
    try {
      this.client = (await this.queue.getBackend().client) as ProducerClient;
    } catch (error) {
      this.logger.error(`Could not connect to the queue: ${String(error)}`);
    }
  }

  /** Ignored by BullMQ while a job of the same video is still in the queue. */
  async enqueue(videoId: string): Promise<void> {
    await this.withinDeadline(videoId, (send) => this.add(videoId, send));
  }

  /** Replaces the previous job of the video, so the attempts start over. */
  async requeue(videoId: string): Promise<void> {
    await this.withinDeadline(videoId, async (send) => {
      const job = await send(() => this.queue.getJob(videoId));
      if (job) {
        try {
          await send(() => job.remove());
        } catch (error) {
          if (isQueueConnectionFailure(error)) throw error;
          throw new VideoJobLockedError(videoId, error);
        }
      }
      await this.add(videoId, send);
    });
  }

  private async add(videoId: string, send: SendCommand): Promise<void> {
    await send(() =>
      this.queue.add(
        PROCESS_VIDEO_JOB,
        { videoId },
        { ...PROCESS_VIDEO_JOB_OPTIONS, jobId: videoId },
      ),
    );
  }

  /**
   * Runs the commands of one request under a single deadline. It first waits for
   * the connection, so nothing is sent (and left to run later) while Redis has
   * never been reached. A command already sent may still be applied by Redis.
   */
  private async withinDeadline(
    videoId: string,
    operation: (send: SendCommand) => Promise<void>,
  ): Promise<void> {
    try {
      await runWithDeadline(
        QUEUE_REQUEST_TIMEOUT_MS,
        async (signal) => {
          await this.queue.waitUntilReady();
          await operation(async (command) => {
            signal.throwIfAborted();
            return command();
          });
        },
        (error) =>
          this.logger.warn(
            `Abandoned queue operation of video ${videoId} failed: ${String(error)}`,
          ),
      );
    } catch (error) {
      if (isQueueConnectionFailure(error)) {
        throw new VideoQueueUnavailableError(videoId, error);
      }
      throw error;
    }
  }
}
