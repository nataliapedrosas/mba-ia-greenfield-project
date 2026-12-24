import { ConfigModule, ConfigType } from '@nestjs/config';
import { Test, TestingModule } from '@nestjs/testing';
import { randomUUID } from 'node:crypto';
import { mkdtemp, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import storageConfig from '../config/storage.config';
import { putPresignedPart } from '../test/put-presigned-part';
import { StorageProxy } from '../test/storage-proxy';
import {
  DEFAULT_STORAGE_TIMEOUTS,
  STORAGE_TIMEOUTS,
} from './storage.constants';
import {
  MultipartUploadNotFoundError,
  StorageUnavailableError,
} from './storage.errors';
import { StorageModule } from './storage.module';
import { StorageService } from './storage.service';
import type { ObjectLocation, StorageTimeouts } from './storage.types';

// A tenth of the real limits, except the connection, so the proportions hold.
const TIMEOUTS: StorageTimeouts = {
  connectionMs: 500,
  inactivityMs: DEFAULT_STORAGE_TIMEOUTS.inactivityMs / 10,
  operationMs: DEFAULT_STORAGE_TIMEOUTS.operationMs / 10,
  completeMs: DEFAULT_STORAGE_TIMEOUTS.completeMs / 10,
  uploadMs: DEFAULT_STORAGE_TIMEOUTS.uploadMs / 10,
};
const MARGIN_MS = 1500;
const SIZE = 8 * 1024 * 1024;

describe('StorageService with an unavailable storage (integration, MinIO)', () => {
  let proxy: StorageProxy;
  let module: TestingModule;
  /** Goes through the proxy. */
  let storage: StorageService;
  /** Goes straight to MinIO, to prepare and inspect. */
  let directModule: TestingModule;
  let direct: StorageService;
  let bucket: string;
  let directory: string;
  let source: string;
  let large: ObjectLocation;
  const created: ObjectLocation[] = [];
  const uploads: [ObjectLocation, string][] = [];
  const unhandled: unknown[] = [];
  const onUnhandled = (reason: unknown) => unhandled.push(reason);

  const location = (): ObjectLocation => {
    const object = { bucket, key: `storage-unavailable/${randomUUID()}` };
    created.push(object);
    return object;
  };

  const build = (config?: object) => {
    const builder = Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({ isGlobal: true, load: [storageConfig] }),
        StorageModule,
      ],
    });
    if (config) {
      builder.overrideProvider(storageConfig.KEY).useValue(config);
      builder.overrideProvider(STORAGE_TIMEOUTS).useValue(TIMEOUTS);
    }
    return builder.compile();
  };

  const openUpload = async () => {
    const object = location();
    const uploadId = await direct.createMultipartUpload(object, 'video/mp4');
    uploads.push([object, uploadId]);
    const { url } = await direct.createPartUploadUrl(object, uploadId, 1, 600);
    const { etag } = await putPresignedPart(url, Buffer.from('abcd'));
    return { object, uploadId, parts: [{ partNumber: 1, etag }] };
  };

  async function expectUnavailable(
    operation: () => Promise<unknown>,
    limitMs: number,
  ): Promise<StorageUnavailableError> {
    const start = Date.now();
    const error = await operation().then(
      () => undefined,
      (reason: unknown) => reason,
    );
    expect(error).toBeInstanceOf(StorageUnavailableError);
    expect(Date.now() - start).toBeLessThan(limitMs + MARGIN_MS);
    return error as StorageUnavailableError;
  }

  beforeAll(async () => {
    process.on('unhandledRejection', onUnhandled);
    proxy = await StorageProxy.create();
    directModule = await build();
    direct = directModule.get(StorageService);
    const config = directModule.get<ConfigType<typeof storageConfig>>(
      storageConfig.KEY,
    );
    bucket = config.bucketOriginals;
    module = await build({ ...config, endpoint: proxy.endpoint });
    storage = module.get(StorageService);

    directory = await mkdtemp(join(tmpdir(), 'storage-unavailable-'));
    source = join(directory, 'source');
    await writeFile(source, Buffer.alloc(SIZE, 1));
    large = location();
    await direct.uploadFile(large, source, 'video/mp4');
  });

  beforeEach(() => proxy.start());

  afterAll(async () => {
    for (const [object, uploadId] of uploads) {
      await direct.abortMultipartUpload(object, uploadId);
    }
    for (const object of created) await direct.deleteObject(object);
    await rm(directory, { recursive: true, force: true });
    await module.close();
    await directModule.close();
    await proxy.stop();
    process.off('unhandledRejection', onUnhandled);
  });

  const operations: [string, () => Promise<unknown>][] = [
    [
      'createMultipartUpload',
      () => storage.createMultipartUpload(location(), 'video/mp4'),
    ],
    ['listParts', () => storage.listParts(large, 'any')],
    ['abortMultipartUpload', () => storage.abortMultipartUpload(large, 'any')],
    ['headObject', () => storage.headObject(large)],
    ['deleteObject', () => storage.deleteObject(location())],
  ];

  it.each(operations)(
    'should give up %s on a silent storage within the deadline',
    async (_name, operation) => {
      proxy.silent = true;

      await expectUnavailable(operation, TIMEOUTS.operationMs);
    },
  );

  it.each(operations)(
    'should report %s on a closed port',
    async (_n, operation) => {
      await proxy.stop();

      await expectUnavailable(operation, TIMEOUTS.operationMs);
    },
  );

  it('should report a 500 of the storage, keeping it as the cause', async () => {
    proxy.failWith = 500;

    const error = await expectUnavailable(
      () => storage.headObject(large),
      TIMEOUTS.operationMs,
    );

    expect(error.message).toContain('500');
  });

  it('should give up uploadFile on a silent storage within its deadline', async () => {
    proxy.silent = true;

    await expectUnavailable(
      () => storage.uploadFile(location(), source, 'video/mp4'),
      TIMEOUTS.uploadMs,
    );
  });

  it('should keep the meaning of NotFound and NoSuchUpload', async () => {
    await expect(storage.headObject(location())).resolves.toBeNull();
    await expect(storage.listParts(large, 'unknown')).rejects.toBeInstanceOf(
      MultipartUploadNotFoundError,
    );
  });

  it('should wait, in a single call, for a completion slower than the common limit', async () => {
    const { object, uploadId, parts } = await openUpload();
    proxy.replyDelayMs = TIMEOUTS.inactivityMs + 2000;
    const start = Date.now();

    await storage.completeMultipartUpload(object, uploadId, parts);

    expect(Date.now() - start).toBeGreaterThan(TIMEOUTS.inactivityMs);
    expect(proxy.requests).toHaveLength(1);
    await expect(direct.headObject(object)).resolves.toMatchObject({ size: 4 });
  });

  // The headers arrive and the body does not: the deadline has to end it too.
  it('should give up a completion that stops mid reply, without repeating it', async () => {
    const { object, uploadId, parts } = await openUpload();
    proxy.cutAfterBytes = 300;

    await expectUnavailable(
      () => storage.completeMultipartUpload(object, uploadId, parts),
      TIMEOUTS.completeMs,
    );

    expect(proxy.requests).toHaveLength(1);
    await expect(direct.headObject(object)).resolves.toMatchObject({ size: 4 });
  });

  it('should finish a slow download that keeps advancing', async () => {
    const target = join(directory, 'slow');
    proxy.paceMs = 180;
    const start = Date.now();

    await storage.downloadToFile(large, target);

    // Longer than the inactivity limit, which is not a total limit.
    expect(Date.now() - start).toBeGreaterThan(TIMEOUTS.inactivityMs);
    expect((await stat(target)).size).toBe(SIZE);
  });

  it.each([
    ['stalls mid body', () => (proxy.cutAfterBytes = 2 * 1024 * 1024)],
    ['never answers', () => (proxy.silent = true)],
  ])(
    'should fail a download that %s, leaving no partial file',
    async (_case, fault) => {
      fault();

      // Without headers the SDK makes three attempts, each up to inactivityMs.
      await expectUnavailable(
        () => storage.downloadToFile(large, join(directory, 'stalled')),
        3 * TIMEOUTS.inactivityMs + 1000,
      );

      expect(await readdir(directory)).not.toContain('stalled');
    },
  );

  it('should not leave an unhandled rejection behind', async () => {
    // Lets what the abandoned operations left running settle.
    await new Promise((resolve) => setTimeout(resolve, 1000));

    expect(unhandled).toEqual([]);
  });
});
