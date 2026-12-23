import { BullModule } from '@nestjs/bullmq';
import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { bullProducerQueueOptions } from '../config/bull.config';
import queueConfig from '../config/queue.config';
import { VIDEO_PROCESSING_QUEUE } from './video-queue.constants';
import { VideoQueueService } from './video-queue.service';

@Module({
  imports: [
    BullModule.registerQueueAsync({
      ...bullProducerQueueOptions,
      name: VIDEO_PROCESSING_QUEUE,
      imports: [ConfigModule.forFeature(queueConfig)],
    }),
  ],
  providers: [VideoQueueService],
  exports: [VideoQueueService],
})
export class VideoQueueModule {}
