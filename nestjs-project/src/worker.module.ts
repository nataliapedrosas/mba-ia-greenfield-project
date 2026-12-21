import { InjectQueue, BullModule } from '@nestjs/bullmq';
import { Logger, Module, OnModuleInit } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { Queue } from 'bullmq';
import { bullRootOptions } from './config/bull.config';
import { envValidationSchema } from './config/env.validation';
import queueConfig from './config/queue.config';
import { VIDEO_PROCESSING_QUEUE } from './videos/video-queue.constants';

@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      load: [queueConfig],
      validationSchema: envValidationSchema,
      validationOptions: { allowUnknown: true, abortEarly: false },
    }),
    BullModule.forRootAsync(bullRootOptions),
    BullModule.registerQueue({ name: VIDEO_PROCESSING_QUEUE }),
  ],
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
