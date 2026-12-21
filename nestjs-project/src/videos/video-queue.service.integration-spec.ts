import { BullModule, getQueueToken } from '@nestjs/bullmq';
import { ConfigModule, ConfigType } from '@nestjs/config';
import { Test, TestingModule } from '@nestjs/testing';
import { Queue, UnrecoverableError, Worker } from 'bullmq';
import { randomUUID } from 'node:crypto';
import { bullRootOptions } from '../config/bull.config';
import queueConfig from '../config/queue.config';
import {
  PROCESS_VIDEO_JOB,
  VIDEO_PROCESSING_QUEUE,
} from './video-queue.constants';
import { VideoJobLockedError } from './video-queue.errors';
import { VideoQueueModule } from './video-queue.module';
import { VideoQueueService } from './video-queue.service';
import type { ProcessVideoJobData } from './video-queue.types';

describe('VideoQueueService (integration, Redis)', () => {
  let module: TestingModule;
  let service: VideoQueueService;
  let queue: Queue<ProcessVideoJobData>;
  let config: ConfigType<typeof queueConfig>;
  let worker: Worker<ProcessVideoJobData> | undefined;

  const startWorker = (
    processor: () => Promise<void>,
  ): Worker<ProcessVideoJobData> => {
    worker = new Worker<ProcessVideoJobData>(queue.name, processor, {
      connection: { host: config.host, port: config.port },
      prefix: config.prefix,
    });
    return worker;
  };

  beforeAll(async () => {
    module = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({ isGlobal: true, load: [queueConfig] }),
        BullModule.forRootAsync(bullRootOptions),
        VideoQueueModule,
      ],
    }).compile();

    service = module.get(VideoQueueService);
    queue = module.get(getQueueToken(VIDEO_PROCESSING_QUEUE));
    config = module.get(queueConfig.KEY);
    // obliterate() below must never reach the prefix of the Compose worker.
    expect(queue.opts.prefix).toBe('bull-test');
  });

  beforeEach(async () => {
    await queue.obliterate({ force: true });
  });

  afterEach(async () => {
    await worker?.close();
    worker = undefined;
  });

  afterAll(async () => {
    await queue.obliterate({ force: true });
    await module.close();
  });

  describe('enqueue', () => {
    it('should add the job with the video id and the retry options', async () => {
      const videoId = randomUUID();

      await service.enqueue(videoId);

      const job = await queue.getJob(videoId);
      expect(job?.name).toBe(PROCESS_VIDEO_JOB);
      expect(job?.data).toEqual({ videoId });
      expect(job?.opts).toMatchObject({
        attempts: 3,
        backoff: { type: 'exponential', delay: 5000, jitter: 0.5 },
        removeOnComplete: true,
      });
    });

    it('should keep a single job when the same video is enqueued twice', async () => {
      const videoId = randomUUID();

      await service.enqueue(videoId);
      await service.enqueue(videoId);

      expect(await queue.getJobCounts('waiting')).toEqual({ waiting: 1 });
    });
  });

  describe('requeue', () => {
    it('should replace a failed job with one that has no attempts made', async () => {
      const videoId = randomUUID();
      await service.enqueue(videoId);
      const failing = startWorker(() =>
        Promise.reject(new UnrecoverableError('broken')),
      );
      await new Promise((resolve) => failing.once('failed', resolve));
      await failing.close();
      expect((await queue.getJob(videoId))?.attemptsMade).toBe(1);

      await service.requeue(videoId);

      const job = await queue.getJob(videoId);
      expect(job?.attemptsMade).toBe(0);
      expect(await job?.getState()).toBe('waiting');
      expect(await queue.getJobCounts('waiting', 'failed')).toEqual({
        waiting: 1,
        failed: 0,
      });
    });

    it('should add the job when there is no previous one', async () => {
      const videoId = randomUUID();

      await service.requeue(videoId);

      expect(await queue.getJob(videoId)).toBeDefined();
    });

    it('should throw and add nothing when the job is locked', async () => {
      const videoId = randomUUID();
      await service.enqueue(videoId);
      let release: () => void = () => undefined;
      const released = new Promise<void>((resolve) => (release = resolve));
      const holding = startWorker(() => released);
      await new Promise((resolve) => holding.once('active', resolve));

      try {
        await expect(service.requeue(videoId)).rejects.toThrow(
          VideoJobLockedError,
        );
        expect(await queue.getJobCounts('active', 'waiting')).toEqual({
          active: 1,
          waiting: 0,
        });
      } finally {
        release();
      }
    });
  });
});
