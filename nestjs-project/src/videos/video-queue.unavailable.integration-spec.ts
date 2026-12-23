import { BullModule, getQueueToken } from '@nestjs/bullmq';
import { ConfigModule } from '@nestjs/config';
import { Test, TestingModule } from '@nestjs/testing';
import { Queue, Worker } from 'bullmq';
import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { bullRootOptions } from '../config/bull.config';
import queueConfig from '../config/queue.config';
import { RedisProxy } from '../test/redis-proxy';
import {
  PROCESS_VIDEO_JOB,
  VIDEO_PROCESSING_QUEUE,
} from './video-queue.constants';
import { VideoQueueUnavailableError } from './video-queue.errors';
import { VideoQueueModule } from './video-queue.module';
import { VideoQueueService } from './video-queue.service';

// The deadline is 5 s; the margin covers the scheduling of a busy container.
const LIMIT_MS = 6000;

describe('VideoQueueService with Redis unavailable (integration)', () => {
  let proxy: RedisProxy;
  let module: TestingModule;
  let service: VideoQueueService;
  let queue: Queue;
  /** Connected straight to Redis, to inspect what really reached the queue. */
  let observer: Queue;

  const connection = {
    host: process.env.REDIS_HOST ?? 'redis',
    port: Number(process.env.REDIS_PORT ?? 6379),
  };

  async function expectUnavailable(
    label: string,
    operation: () => Promise<void>,
  ): Promise<void> {
    const start = Date.now();
    await expect(operation()).rejects.toBeInstanceOf(
      VideoQueueUnavailableError,
    );
    const elapsed = Date.now() - start;
    process.stdout.write(`TIMING ${label}: ${elapsed} ms\n`);
    expect(elapsed).toBeLessThan(LIMIT_MS);
  }

  async function reconnect(): Promise<void> {
    await proxy.start();
    await queue.waitUntilReady();
    // Commands are refused until the client has reconnected.
    for (;;) {
      try {
        await queue.getJobCounts('waiting');
        return;
      } catch {
        await sleep(100);
      }
    }
  }

  async function createModule(): Promise<TestingModule> {
    const created = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({ isGlobal: true, load: [queueConfig] }),
        BullModule.forRootAsync(bullRootOptions),
        VideoQueueModule,
      ],
    })
      .overrideProvider(queueConfig.KEY)
      .useValue({ host: '127.0.0.1', port: proxy.port, prefix: 'bull-test' })
      .compile();
    await created.init();
    created
      .get<Queue>(getQueueToken(VIDEO_PROCESSING_QUEUE))
      .on('error', () => undefined);
    return created;
  }

  beforeAll(async () => {
    proxy = await RedisProxy.create();
    module = await createModule();
    service = module.get(VideoQueueService);
    queue = module.get(getQueueToken(VIDEO_PROCESSING_QUEUE));
    observer = new Queue(VIDEO_PROCESSING_QUEUE, {
      connection,
      prefix: 'bull-test',
    });
    await observer.obliterate({ force: true });
  });

  afterAll(async () => {
    await observer.obliterate({ force: true });
    await observer.close();
    await module.close();
    await proxy.stop();
  });

  // Must run first: the queue of the service has not reached Redis yet.
  it('should fail in time and send nothing when Redis was never reached', async () => {
    const enqueued = randomUUID();
    const requeued = randomUUID();

    await Promise.all([
      expectUnavailable('never connected, enqueue', () =>
        service.enqueue(enqueued),
      ),
      expectUnavailable('never connected, requeue', () =>
        service.requeue(requeued),
      ),
    ]);

    await reconnect();
    await sleep(2000);
    expect(await observer.getJob(enqueued)).toBeUndefined();
    expect(await observer.getJob(requeued)).toBeUndefined();

    await service.enqueue(enqueued);
    expect(await observer.getJob(enqueued)).toBeDefined();
  }, 30000);

  it('should fail at once when the connection drops, and work when it returns', async () => {
    await reconnect();
    const videoId = randomUUID();
    await proxy.stop();
    await sleep(500);

    await expectUnavailable('connection lost, enqueue', () =>
      service.enqueue(videoId),
    );
    await expectUnavailable('connection lost, requeue', () =>
      service.requeue(videoId),
    );

    await reconnect();
    await service.requeue(videoId);
    expect(await observer.getJob(videoId)).toBeDefined();
  }, 60000);

  it('should fail at the deadline when Redis stops replying', async () => {
    await reconnect();
    proxy.silent = true;

    await expectUnavailable('not replying, enqueue', () =>
      service.enqueue(randomUUID()),
    );
    await proxy.stop();
  }, 60000);

  it('should close while Redis was never reached', async () => {
    await proxy.stop();
    const other = await createModule();

    await expect(other.close()).resolves.toBeUndefined();
  });

  it('should close after the connection to Redis is lost', async () => {
    await proxy.start();
    const other = await createModule();
    await other
      .get<Queue>(getQueueToken(VIDEO_PROCESSING_QUEUE))
      .waitUntilReady();
    await proxy.stop();
    await sleep(500);

    await expect(other.close()).resolves.toBeUndefined();
  });

  it('should share one deadline between the commands of a requeue', async () => {
    await reconnect();
    const videoId = randomUUID();
    const worker = new Worker(
      VIDEO_PROCESSING_QUEUE,
      () => Promise.reject(new Error('boom')),
      { connection, prefix: 'bull-test' },
    );
    await observer.obliterate({ force: true });
    await observer.add(PROCESS_VIDEO_JOB, { videoId }, { jobId: videoId });
    while ((await observer.getJobState(videoId)) !== 'failed') {
      await sleep(100);
    }
    await worker.close();
    // Each reply stays under the deadline, their sum does not.
    proxy.replyDelayMs = 2000;

    await expectUnavailable('slow replies, requeue', () =>
      service.requeue(videoId),
    );
    await proxy.stop();
  }, 60000);
});
