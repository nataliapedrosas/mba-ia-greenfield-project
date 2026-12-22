import { BullModule, getQueueToken } from '@nestjs/bullmq';
import { ConfigModule, ConfigType } from '@nestjs/config';
import { Test, TestingModule } from '@nestjs/testing';
import { TypeOrmModule } from '@nestjs/typeorm';
import { Queue } from 'bullmq';
import { execFile } from 'node:child_process';
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { promisify } from 'node:util';
import { DataSource, Repository } from 'typeorm';
import { RefreshToken } from '../auth/entities/refresh-token.entity';
import { VerificationToken } from '../auth/entities/verification-token.entity';
import { ChannelsModule } from '../channels/channels.module';
import { Channel } from '../channels/entities/channel.entity';
import { bullRootOptions } from '../config/bull.config';
import queueConfig from '../config/queue.config';
import storageConfig from '../config/storage.config';
import { StorageModule } from '../storage/storage.module';
import { StorageService } from '../storage/storage.service';
import {
  cleanAllTables,
  createTestDataSource,
} from '../test/create-test-data-source';
import { putPresignedPart } from '../test/put-presigned-part';
import { User } from '../users/entities/user.entity';
import { Video, VideoStatus } from '../videos/entities/video.entity';
import { VIDEO_PROCESSING_QUEUE } from '../videos/video-queue.constants';
import { VideoQueueModule } from '../videos/video-queue.module';
import { VideoQueueService } from '../videos/video-queue.service';
import { videoSourceKey, videoThumbnailKey } from '../videos/videos.constants';
import { VideosService } from '../videos/videos.service';
import { MediaService } from './media.service';
import { TEMP_DIR_PREFIX } from './video-processing.constants';
import { VideoProcessor } from './video.processor';

const exec = promisify(execFile);
const ALL_ENTITIES = [User, Channel, RefreshToken, VerificationToken, Video];

describe('VideoProcessor (integration, Redis + MinIO + Postgres + ffmpeg)', () => {
  let module: TestingModule;
  let videos: VideosService;
  let queueService: VideoQueueService;
  let storage: StorageService;
  let dataSource: DataSource;
  let repository: Repository<Video>;
  let config: ConfigType<typeof storageConfig>;
  let queue: Queue;
  let fixtures: string;
  let user: User;
  let temporaryBefore: string[];

  const temporaryDirectories = async () =>
    (await readdir(tmpdir())).filter((name) =>
      name.startsWith(TEMP_DIR_PREFIX),
    );

  const until = async <T>(read: () => Promise<T | false>): Promise<T> => {
    const deadline = Date.now() + 45_000;
    while (Date.now() < deadline) {
      const value = await read();
      if (value !== false) return value;
      await sleep(100);
    }
    throw new Error('Condition not met in time');
  };

  const findVideo = (publicId: string) =>
    repository.findOneByOrFail({ public_id: publicId });

  const untilStatus = (publicId: string, status: VideoStatus) =>
    until(async () => {
      const video = await findVideo(publicId);
      return video.status === status && video;
    });

  /** No job left to run: the failed ones stay in the queue. */
  const untilIdle = () =>
    until(async () => {
      const counts = await queue.getJobCounts('waiting', 'active', 'delayed');
      return Object.values(counts).every((count) => count === 0);
    });

  /** A draft whose only part is already uploaded, ready to be completed. */
  const uploadDraft = async (fixture: string) => {
    const content = await readFile(join(fixtures, fixture));
    const { id } = await videos.startUpload(user.id, {
      title: fixture,
      mimeType: fixture.endsWith('.webm') ? 'video/webm' : 'video/mp4',
      sizeBytes: content.length,
    });
    const { parts } = await videos.createPartUrls(user.id, id, {
      partNumbers: [1],
    });
    const { etag } = await putPresignedPart(parts[0].url, content);
    return {
      id,
      size: content.length,
      complete: () =>
        videos.completeUpload(user.id, id, {
          parts: [{ partNumber: 1, etag: etag }],
        }),
    };
  };

  const thumbnailOf = (video: Video) =>
    storage.headObject({
      bucket: config.bucketThumbnails,
      key: videoThumbnailKey(video.id),
    });

  beforeAll(async () => {
    fixtures = await mkdtemp(join(tmpdir(), 'processor-spec-'));
    const ffmpeg = (...args: string[]) =>
      exec('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', ...args]);
    const source = ['-f', 'lavfi', '-i', 'testsrc=size=160x90:rate=10:d=2'];
    await ffmpeg(
      ...source,
      ...['-f', 'lavfi', '-i', 'sine=duration=2'],
      ...['-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac'],
      join(fixtures, 'valid.mp4'),
    );
    await ffmpeg(
      ...source,
      ...['-c:v', 'libvpx', join(fixtures, 'valid.webm')],
    );
    await ffmpeg(...source, ...['-c:v', 'mpeg4', join(fixtures, 'mpeg4.mp4')]);
    await exec('sh', [
      '-c',
      `echo "not a video" > ${join(fixtures, 'broken.mp4')}`,
    ]);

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
        ChannelsModule,
        StorageModule,
      ],
      providers: [VideosService, MediaService, VideoProcessor],
    }).compile();
    videos = module.get(VideosService);
    queueService = module.get(VideoQueueService);
    storage = module.get(StorageService);
    dataSource = module.get(DataSource);
    repository = dataSource.getRepository(Video);
    config = module.get(storageConfig.KEY);
    queue = module.get(getQueueToken(VIDEO_PROCESSING_QUEUE));
    // obliterate() below must never reach the prefix of the Compose worker.
    expect(queue.opts.prefix).toBe('bull-test');
    await queue.obliterate({ force: true });
    // Starts the BullMQ worker of the processor.
    await module.init();
  });

  beforeEach(async () => {
    await cleanAllTables(dataSource);
    await queue.obliterate({ force: true });
    user = await dataSource
      .getRepository(User)
      .save({ email: 'worker@example.com', password: 'hashed' });
    await dataSource
      .getRepository(Channel)
      .save({ name: 'Worker', nickname: 'worker', user_id: user.id });
    temporaryBefore = await temporaryDirectories();
  });

  afterEach(async () => {
    jest.restoreAllMocks();
    await untilIdle();
    expect(await temporaryDirectories()).toEqual(temporaryBefore);
    for (const video of await repository.find()) {
      for (const [bucket, key] of [
        [config.bucketOriginals, videoSourceKey(video.id)],
        [config.bucketThumbnails, videoThumbnailKey(video.id)],
      ]) {
        await storage.deleteObject({ bucket, key });
      }
    }
  });

  afterAll(async () => {
    await queue.obliterate({ force: true });
    await module.close();
    await rm(fixtures, { recursive: true, force: true });
  });

  it.each([
    ['valid.mp4', 'h264', 'aac'],
    ['valid.webm', 'vp8', null],
  ])(
    'should take %s from processing to ready with metadata and thumbnail',
    async (fixture, videoCodec, audioCodec) => {
      const upload = await uploadDraft(fixture);

      await upload.complete();

      const video = await untilStatus(upload.id, VideoStatus.READY);
      expect(video).toMatchObject({
        size_bytes: upload.size,
        width: 160,
        height: 90,
        video_codec: videoCodec,
        audio_codec: audioCodec,
        failure_code: null,
        failure_message: null,
      });
      expect(video.duration).toBeCloseTo(2, 0);
      expect(video.container).toBeTruthy();
      expect(await thumbnailOf(video)).toMatchObject({
        contentType: 'image/jpeg',
      });
    },
  );

  it.each([
    ['broken.mp4', 'INVALID_MEDIA'],
    ['mpeg4.mp4', 'UNSUPPORTED_MEDIA_FORMAT'],
  ])(
    'should take %s to error after a single attempt',
    async (fixture, failureCode) => {
      const upload = await uploadDraft(fixture);

      await upload.complete();

      const video = await untilStatus(upload.id, VideoStatus.ERROR);
      expect(video.failure_code).toBe(failureCode);
      expect(video.failure_message).toBeTruthy();
      expect(await thumbnailOf(video)).toBeNull();
      await untilIdle();
      const job = await queue.getJob(video.id);
      expect(job?.attemptsMade).toBe(1);
      expect(await job?.getState()).toBe('failed');
    },
  );

  it('should try a transient failure 3 times before giving up', async () => {
    const upload = await uploadDraft('valid.mp4');
    const download = jest
      .spyOn(storage, 'downloadToFile')
      .mockRejectedValue(new Error('storage unavailable'));

    await upload.complete();

    const video = await untilStatus(upload.id, VideoStatus.ERROR);
    expect(video.failure_code).toBe('PROCESSING_RETRIES_EXHAUSTED');
    expect(download).toHaveBeenCalledTimes(3);
  });

  // The job reaches the worker while the API still holds the draft uncommitted.
  it('should wait for the API commit instead of ignoring the job', async () => {
    const upload = await uploadDraft('valid.mp4');
    const enqueue = queueService.enqueue.bind(
      queueService,
    ) as VideoQueueService['enqueue'];
    let beforeCommit: { job?: string; video?: VideoStatus } = {};
    jest.spyOn(queueService, 'enqueue').mockImplementation(async (videoId) => {
      await enqueue(videoId);
      const job = await queue.getJob(videoId);
      await until(async () => (await job!.getState()) === 'active');
      await sleep(1000);
      beforeCommit = {
        job: await job!.getState(),
        video: (await findVideo(upload.id)).status,
      };
    });

    await upload.complete();

    expect(beforeCommit).toEqual({ job: 'active', video: VideoStatus.DRAFT });
    await untilStatus(upload.id, VideoStatus.READY);
  });

  it('should process a later call when the API rolled back after enqueuing', async () => {
    const upload = await uploadDraft('valid.mp4');
    const enqueue = queueService.enqueue.bind(
      queueService,
    ) as VideoQueueService['enqueue'];
    jest
      .spyOn(queueService, 'enqueue')
      .mockImplementationOnce(async (videoId) => {
        await enqueue(videoId);
        throw new Error('commit lost');
      });

    await expect(upload.complete()).rejects.toThrow('commit lost');
    await untilIdle();
    expect((await findVideo(upload.id)).status).toBe(VideoStatus.DRAFT);

    await upload.complete();

    await untilStatus(upload.id, VideoStatus.READY);
  });

  it.each([VideoStatus.READY, VideoStatus.ERROR])(
    'should not change a video in %s when its job is delivered again',
    async (status) => {
      const upload = await uploadDraft(
        status === VideoStatus.READY ? 'valid.mp4' : 'broken.mp4',
      );
      await upload.complete();
      const settled = await untilStatus(upload.id, status);
      await untilIdle();
      const download = jest.spyOn(storage, 'downloadToFile');

      await queueService.requeue(settled.id);
      await untilIdle();

      expect(download).not.toHaveBeenCalled();
      expect(await findVideo(upload.id)).toEqual(settled);
    },
  );
});
