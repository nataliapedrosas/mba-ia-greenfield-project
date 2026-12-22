import { InjectQueue, BullModule } from '@nestjs/bullmq';
import { Logger, Module, OnModuleInit } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { TypeOrmModule } from '@nestjs/typeorm';
import { Queue } from 'bullmq';
import { Channel } from './channels/entities/channel.entity';
import { bullRootOptions } from './config/bull.config';
import databaseConfig from './config/database.config';
import { envValidationSchema } from './config/env.validation';
import queueConfig from './config/queue.config';
import storageConfig from './config/storage.config';
import { typeOrmRootOptions } from './config/typeorm.config';
import { StorageModule } from './storage/storage.module';
import { User } from './users/entities/user.entity';
import { MediaService } from './video-processing/media.service';
import { VideoProcessor } from './video-processing/video.processor';
import { Video } from './videos/entities/video.entity';
import { VIDEO_PROCESSING_QUEUE } from './videos/video-queue.constants';

@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      load: [databaseConfig, queueConfig, storageConfig],
      validationSchema: envValidationSchema,
      validationOptions: { allowUnknown: true, abortEarly: false },
    }),
    BullModule.forRootAsync(bullRootOptions),
    BullModule.registerQueue({ name: VIDEO_PROCESSING_QUEUE }),
    TypeOrmModule.forRootAsync(typeOrmRootOptions),
    TypeOrmModule.forFeature([Video, Channel, User]),
    ConfigModule.forFeature(storageConfig),
    StorageModule,
  ],
  providers: [MediaService, VideoProcessor],
})
export class WorkerModule implements OnModuleInit {
  private readonly logger = new Logger(WorkerModule.name);

  constructor(
    @InjectQueue(VIDEO_PROCESSING_QUEUE) private readonly queue: Queue,
  ) {}

  async onModuleInit(): Promise<void> {
    this.queue.on('error', (error) =>
      this.logger.error(`Redis connection error: ${error.message}`),
    );
    await this.queue.waitUntilReady();
    this.logger.log(`Connected to Redis (queue "${this.queue.name}")`);
  }
}
