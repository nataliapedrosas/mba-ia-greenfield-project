import { BullModule, getQueueToken } from '@nestjs/bullmq';
import { ConfigModule } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import { bullRootOptions } from '../config/bull.config';
import queueConfig from '../config/queue.config';
import { VIDEO_PROCESSING_QUEUE } from './video-queue.constants';
import { VideoQueueModule } from './video-queue.module';
import { VideoQueueService } from './video-queue.service';

describe('VideoQueueModule', () => {
  it('should compile and provide VideoQueueService', async () => {
    const module = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({ isGlobal: true, load: [queueConfig] }),
        BullModule.forRootAsync(bullRootOptions),
        VideoQueueModule,
      ],
    })
      // Unit test: the real queue would open a Redis connection.
      .overrideProvider(getQueueToken(VIDEO_PROCESSING_QUEUE))
      .useValue({})
      .compile();

    expect(module.get(VideoQueueService)).toBeInstanceOf(VideoQueueService);
    await module.close();
  });
});
