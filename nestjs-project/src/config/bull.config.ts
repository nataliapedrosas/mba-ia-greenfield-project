import type { SharedBullAsyncConfiguration } from '@nestjs/bullmq';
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
