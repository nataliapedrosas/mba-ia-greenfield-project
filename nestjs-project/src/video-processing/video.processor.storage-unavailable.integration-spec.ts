import { BullModule, getQueueToken } from '@nestjs/bullmq';
import { ConfigModule } from '@nestjs/config';
import { Test, TestingModule } from '@nestjs/testing';
import { TypeOrmModule } from '@nestjs/typeorm';
import { Queue } from 'bullmq';
import { execFile } from 'node:child_process';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { promisify } from 'node:util';
import { DataSource, Repository } from 'typeorm';
import { RefreshToken } from '../auth/entities/refresh-token.entity';
import { VerificationToken } from '../auth/entities/verification-token.entity';
import { Channel } from '../channels/entities/channel.entity';
import { bullRootOptions } from '../config/bull.config';
import queueConfig from '../config/queue.config';
import storageConfig from '../config/storage.config';
import { STORAGE_TIMEOUTS } from '../storage/storage.constants';
import { StorageModule } from '../storage/storage.module';
import { StorageService } from '../storage/storage.service';
import type { StorageTimeouts } from '../storage/storage.types';
import {
  cleanAllTables,
  createTestDataSource,
} from '../test/create-test-data-source';
import { StorageProxy } from '../test/storage-proxy';
import { User } from '../users/entities/user.entity';
import { Video, VideoStatus } from '../videos/entities/video.entity';
import { VIDEO_PROCESSING_QUEUE } from '../videos/video-queue.constants';
import { VideoQueueModule } from '../videos/video-queue.module';
import { VideoQueueService } from '../videos/video-queue.service';
import { videoSourceKey, videoThumbnailKey } from '../videos/videos.constants';
import { MediaService } from './media.service';
import { TEMP_DIR_PREFIX } from './video-processing.constants';
import { VideoProcessor } from './video.processor';

const exec = promisify(execFile);
const ALL_ENTITIES = [User, Channel, RefreshToken, VerificationToken, Video];
const TIMEOUTS: StorageTimeouts = {
  connectionMs: 500,
  inactivityMs: 1000,
  operationMs: 1000,
  completeMs: 4000,
  uploadMs: 3000,
};

describe('VideoProcessor with an unavailable storage (integration)', () => {
  let proxy: StorageProxy;
  let module: TestingModule;
  /** Goes through the proxy, which is healthy outside the faulty requests. */
  let storage: StorageService;
  let queueService: VideoQueueService;
  let dataSource: DataSource;
  let repository: Repository<Video>;
  let queue: Queue;
  let fixtures: string;
  let channel: Channel;

  const temporaryDirectories = async () =>
    (await readdir(tmpdir())).filter((name) =>
      name.startsWith(TEMP_DIR_PREFIX),
    );

  const source = (videoId: string) => ({
    bucket: 'video-originals',
    key: videoSourceKey(videoId),
  });

  const processingVideo = async (publicId: string): Promise<Video> => {
    const video = await repository.save({
      public_id: publicId,
      channel_id: channel.id,
      title: publicId,
      upload_id: 'unused',
      declared_size_bytes: 1,
      status: VideoStatus.PROCESSING,
    });
    await storage.uploadFile(
      source(video.id),
      join(fixtures, 'valid.mp4'),
      'video/mp4',
    );
    return video;
  };

  const untilStatus = async (id: string, status: VideoStatus) => {
    const deadline = Date.now() + 90_000;
    while (Date.now() < deadline) {
      const video = await repository.findOneByOrFail({ id });
      if (video.status === status) return video;
      await sleep(100);
    }
    throw new Error(`Video ${id} did not reach ${status}`);
  };

  beforeAll(async () => {
    fixtures = await mkdtemp(join(tmpdir(), 'processor-storage-spec-'));
    await exec('ffmpeg', [
      ...['-hide_banner', '-loglevel', 'error', '-y'],
      ...['-f', 'lavfi', '-i', 'testsrc=size=320x240:rate=25:d=4'],
      ...['-c:v', 'libx264', '-pix_fmt', 'yuv420p'],
      join(fixtures, 'valid.mp4'),
    ]);

    proxy = await StorageProxy.create();
    await proxy.start();
    module = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({
          isGlobal: true,
          load: [storageConfig, queueConfig],
        }),
        BullModule.forRootAsync(bullRootOptions),
        VideoQueueModule,
        TypeOrmModule.forRoot(createTestDataSource(ALL_ENTITIES).options),
        TypeOrmModule.forFeature([Video]),
        StorageModule,
      ],
      providers: [MediaService, VideoProcessor],
    })
      .overrideProvider(storageConfig.KEY)
      .useValue({ ...storageConfig(), endpoint: proxy.endpoint })
      .overrideProvider(STORAGE_TIMEOUTS)
      .useValue(TIMEOUTS)
      .compile();
    storage = module.get(StorageService);
    queueService = module.get(VideoQueueService);
    dataSource = module.get(DataSource);
    repository = dataSource.getRepository(Video);
    queue = module.get(getQueueToken(VIDEO_PROCESSING_QUEUE));
    // obliterate() below must never reach the prefix of the Compose worker.
    expect(queue.opts.prefix).toBe('bull-test');
    await queue.obliterate({ force: true });
    await cleanAllTables(dataSource);
    const user = await dataSource
      .getRepository(User)
      .save({ email: 'worker-storage@example.com', password: 'hashed' });
    channel = await dataSource
      .getRepository(Channel)
      .save({ name: 'Worker', nickname: 'worker', user_id: user.id });
    // Starts the BullMQ worker of the processor.
    await module.init();
  });

  afterEach(async () => {
    await proxy.start();
    for (const video of await repository.find()) {
      await storage.deleteObject(source(video.id));
      await storage.deleteObject({
        bucket: 'video-thumbnails',
        key: videoThumbnailKey(video.id),
      });
    }
    await repository.clear();
    await queue.obliterate({ force: true });
  });

  afterAll(async () => {
    await cleanAllTables(dataSource);
    await module.close();
    await proxy.stop();
    await rm(fixtures, { recursive: true, force: true });
  });

  it.each([
    ['never answers', () => (proxy.silent = true)],
    ['stalls mid body', () => (proxy.cutAfterBytes = 4096)],
  ])(
    'should retry and fail a video whose download %s, then take the next job',
    async (_case, fault) => {
      const temporaryBefore = await temporaryDirectories();
      const stuck = await processingVideo('stuckVideo1');
      const next = await processingVideo('nextVideo01');
      // Only the download of the first video is affected.
      proxy.only = videoSourceKey(stuck.id);
      fault();
      const start = Date.now();

      await queueService.enqueue(stuck.id);
      await queueService.enqueue(next.id);

      await untilStatus(next.id, VideoStatus.READY);
      // The queue went on while the first job still had attempts left.
      expect(await repository.findOneByOrFail({ id: stuck.id })).toMatchObject({
        status: VideoStatus.PROCESSING,
      });

      const failed = await untilStatus(stuck.id, VideoStatus.ERROR);
      process.stdout.write(
        `TIMING worker, ${_case}: ${Date.now() - start} ms\n`,
      );
      expect(failed.failure_code).toBe('PROCESSING_RETRIES_EXHAUSTED');
      const job = await queue.getJob(stuck.id);
      expect(job?.attemptsMade).toBe(3);
      expect(job?.failedReason).toContain(
        'Storage unavailable during GetObject',
      );
      expect(await temporaryDirectories()).toEqual(temporaryBefore);
    },
    120000,
  );
});
