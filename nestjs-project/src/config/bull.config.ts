import type {
  RegisterQueueAsyncOptions,
  SharedBullAsyncConfiguration,
} from '@nestjs/bullmq';
import type { ConfigType } from '@nestjs/config';
import queueConfig from './queue.config';

// Shared by producer and consumer: both must use the same Redis and prefix.
export const bullRootOptions: SharedBullAsyncConfiguration = {
  inject: [queueConfig.KEY],
  useFactory: (config: ConfigType<typeof queueConfig>) => ({
    connection: { host: config.host, port: config.port },
    prefix: config.prefix,
  }),
};

// Producer only: a command issued while disconnected fails at once instead of
// waiting in the ioredis offline queue. Workers keep the shared connection.
export const bullProducerQueueOptions: RegisterQueueAsyncOptions = {
  inject: [queueConfig.KEY],
  useFactory: (config: ConfigType<typeof queueConfig>) => ({
    connection: {
      host: config.host,
      port: config.port,
      enableOfflineQueue: false,
    },
  }),
};
