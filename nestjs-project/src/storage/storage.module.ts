import { S3Client, type S3ClientConfig } from '@aws-sdk/client-s3';
import { Module } from '@nestjs/common';
import { ConfigModule, ConfigType } from '@nestjs/config';
import storageConfig from '../config/storage.config';
import {
  DEFAULT_STORAGE_TIMEOUTS,
  STORAGE_CLIENT,
  STORAGE_COMPLETION_CLIENT,
  STORAGE_SIGNING_CLIENT,
  STORAGE_TIMEOUTS,
} from './storage.constants';
import { StorageService } from './storage.service';
import type { StorageTimeouts } from './storage.types';

function createS3Client(
  config: ConfigType<typeof storageConfig>,
  endpoint: string,
  options: Pick<S3ClientConfig, 'requestHandler' | 'maxAttempts'> = {},
): S3Client {
  return new S3Client({
    endpoint,
    region: config.region,
    forcePathStyle: true,
    requestChecksumCalculation: 'WHEN_REQUIRED',
    responseChecksumValidation: 'WHEN_REQUIRED',
    credentials: {
      accessKeyId: config.accessKey,
      secretAccessKey: config.secretKey,
    },
    ...options,
  });
}

@Module({
  imports: [ConfigModule.forFeature(storageConfig)],
  providers: [
    { provide: STORAGE_TIMEOUTS, useValue: DEFAULT_STORAGE_TIMEOUTS },
    {
      provide: STORAGE_CLIENT,
      inject: [storageConfig.KEY, STORAGE_TIMEOUTS],
      useFactory: (
        config: ConfigType<typeof storageConfig>,
        timeouts: StorageTimeouts,
      ) =>
        createS3Client(config, config.endpoint, {
          requestHandler: {
            connectionTimeout: timeouts.connectionMs,
            socketTimeout: timeouts.inactivityMs,
          },
        }),
    },
    {
      provide: STORAGE_COMPLETION_CLIENT,
      inject: [storageConfig.KEY, STORAGE_TIMEOUTS],
      useFactory: (
        config: ConfigType<typeof storageConfig>,
        timeouts: StorageTimeouts,
      ) =>
        // A retry would repeat a completion that may still be running.
        createS3Client(config, config.endpoint, {
          maxAttempts: 1,
          requestHandler: {
            connectionTimeout: timeouts.connectionMs,
            socketTimeout: timeouts.completeMs,
          },
        }),
    },
    {
      provide: STORAGE_SIGNING_CLIENT,
      inject: [storageConfig.KEY],
      useFactory: (config: ConfigType<typeof storageConfig>) =>
        createS3Client(config, config.publicEndpoint),
    },
    StorageService,
  ],
  exports: [StorageService],
})
export class StorageModule {}
