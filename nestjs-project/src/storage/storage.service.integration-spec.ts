import { ConfigModule, ConfigType } from '@nestjs/config';
import { Test, TestingModule } from '@nestjs/testing';
import { randomUUID } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import storageConfig from '../config/storage.config';
import {
  InvalidPartListError,
  MultipartUploadNotFoundError,
} from './storage.errors';
import { StorageModule } from './storage.module';
import { StorageService } from './storage.service';
import type { ObjectLocation, PartReference } from './storage.types';

// S3 minimum size for every part but the last one.
const MIN_PART_SIZE = 5 * 1024 * 1024;

describe('StorageService (integration, MinIO)', () => {
  let module: TestingModule;
  let service: StorageService;
  let config: ConfigType<typeof storageConfig>;
  let workDir: string;

  const runPrefix = `test/storage-spec/${randomUUID()}`;
  const createdObjects: ObjectLocation[] = [];
  const createdUploads: { location: ObjectLocation; uploadId: string }[] = [];

  const newLocation = (): ObjectLocation => {
    const location = {
      bucket: config.bucketOriginals,
      key: `${runPrefix}/${randomUUID()}`,
    };
    createdObjects.push(location);
    return location;
  };

  const startUpload = async (location: ObjectLocation): Promise<string> => {
    const uploadId = await service.createMultipartUpload(location, 'video/mp4');
    createdUploads.push({ location, uploadId });
    return uploadId;
  };

  const uploadPart = async (
    location: ObjectLocation,
    uploadId: string,
    partNumber: number,
    body: Buffer,
  ): Promise<PartReference> => {
    const { url } = await service.createPartUploadUrl(
      location,
      uploadId,
      partNumber,
      3600,
    );
    const response = await fetch(url, {
      method: 'PUT',
      body: new Uint8Array(body),
    });
    expect(response.status).toBe(200);
    return { partNumber, etag: response.headers.get('etag')! };
  };

  const putObject = async (
    content: string,
    contentType = 'video/mp4',
  ): Promise<ObjectLocation> => {
    const location = newLocation();
    const filePath = join(workDir, randomUUID());
    await writeFile(filePath, content);
    await service.uploadFile(location, filePath, contentType);
    return location;
  };

  beforeAll(async () => {
    module = await Test.createTestingModule({
      imports: [
        ConfigModule.forRoot({ isGlobal: true, load: [storageConfig] }),
        StorageModule,
      ],
    }).compile();
    service = module.get(StorageService);
    config = module.get(storageConfig.KEY);
    workDir = await mkdtemp(join(tmpdir(), 'storage-spec-'));
  });

  afterAll(async () => {
    for (const { location, uploadId } of createdUploads) {
      try {
        await service.abortMultipartUpload(location, uploadId);
      } catch (error) {
        if (!(error instanceof MultipartUploadNotFoundError)) throw error;
      }
    }
    for (const location of createdObjects) {
      await service.deleteObject(location);
    }
    await rm(workDir, { recursive: true, force: true });
    await module.close();
  });

  describe('multipart upload', () => {
    it('should store parts sent to signed URLs, list and assemble them', async () => {
      const location = newLocation();
      const uploadId = await startUpload(location);

      const first = await uploadPart(
        location,
        uploadId,
        1,
        Buffer.alloc(MIN_PART_SIZE, 1),
      );
      const second = await uploadPart(
        location,
        uploadId,
        2,
        Buffer.from('tail'),
      );

      expect(first.etag).toBeTruthy();
      await expect(service.listParts(location, uploadId)).resolves.toEqual([
        { ...first, size: MIN_PART_SIZE },
        { ...second, size: 4 },
      ]);

      await service.completeMultipartUpload(location, uploadId, [
        first,
        second,
      ]);

      await expect(service.headObject(location)).resolves.toEqual({
        size: MIN_PART_SIZE + 4,
        contentType: 'video/mp4',
      });
    });

    it('should return no parts for an upload that received none', async () => {
      const location = newLocation();
      const uploadId = await startUpload(location);

      await expect(service.listParts(location, uploadId)).resolves.toEqual([]);
    });
  });

  describe('missing multipart upload', () => {
    it('should report listParts and complete after abort as not found', async () => {
      const location = newLocation();
      const uploadId = await startUpload(location);
      const part = await uploadPart(location, uploadId, 1, Buffer.from('a'));

      await service.abortMultipartUpload(location, uploadId);

      await expect(service.listParts(location, uploadId)).rejects.toThrow(
        MultipartUploadNotFoundError,
      );
      await expect(
        service.completeMultipartUpload(location, uploadId, [part]),
      ).rejects.toThrow(MultipartUploadNotFoundError);
    });

    it('should report completing a completed upload as not found', async () => {
      const location = newLocation();
      const uploadId = await startUpload(location);
      const part = await uploadPart(location, uploadId, 1, Buffer.from('a'));
      await service.completeMultipartUpload(location, uploadId, [part]);

      await expect(
        service.completeMultipartUpload(location, uploadId, [part]),
      ).rejects.toThrow(MultipartUploadNotFoundError);
    });

    it('should accept aborting an upload that is already gone', async () => {
      const location = newLocation();
      const uploadId = await startUpload(location);
      await service.abortMultipartUpload(location, uploadId);

      await expect(
        service.abortMultipartUpload(location, uploadId),
      ).resolves.toBeUndefined();
    });
  });

  describe('refused part list', () => {
    let location: ObjectLocation;
    let uploadId: string;
    let first: PartReference;
    let second: PartReference;

    beforeAll(async () => {
      location = newLocation();
      uploadId = await startUpload(location);
      first = await uploadPart(location, uploadId, 1, Buffer.from('a'));
      second = await uploadPart(location, uploadId, 2, Buffer.from('b'));
    });

    it.each([
      [
        'InvalidPart',
        () => [{ partNumber: 1, etag: '"00000000000000000000000000000000"' }],
      ],
      ['InvalidPartOrder', () => [second, first]],
      ['EntityTooSmall', () => [first, second]],
    ])(
      'should report %s and keep the upload open',
      async (reason, buildParts) => {
        const completion = service.completeMultipartUpload(
          location,
          uploadId,
          buildParts(),
        );

        await expect(completion).rejects.toThrow(InvalidPartListError);
        await expect(completion).rejects.toMatchObject({ reason });
        await expect(
          service.listParts(location, uploadId),
        ).resolves.toHaveLength(2);
      },
    );
  });

  describe('objects', () => {
    it('should return null from headObject for a missing object', async () => {
      await expect(service.headObject(newLocation())).resolves.toBeNull();
    });

    it('should delete an object and accept deleting it again', async () => {
      const location = await putObject('content');

      await service.deleteObject(location);

      await expect(service.headObject(location)).resolves.toBeNull();
      await expect(service.deleteObject(location)).resolves.toBeUndefined();
    });

    it('should upload a file and download it back to disk', async () => {
      const location = await putObject('thumbnail-bytes', 'image/jpeg');
      const target = join(workDir, randomUUID());

      await service.downloadToFile(location, target);

      await expect(readFile(target, 'utf8')).resolves.toBe('thumbnail-bytes');
      await expect(service.headObject(location)).resolves.toEqual({
        size: 15,
        contentType: 'image/jpeg',
      });
    });
  });

  describe('signed GET', () => {
    it('should answer a Range request with 206 and Content-Range', async () => {
      const location = await putObject('0123456789');
      const { url } = await service.createDownloadUrl(location, 3600);

      const response = await fetch(url, { headers: { Range: 'bytes=2-5' } });

      expect(response.status).toBe(206);
      expect(response.headers.get('content-range')).toBe('bytes 2-5/10');
      await expect(response.text()).resolves.toBe('2345');
    });

    it('should send the requested Content-Disposition', async () => {
      const location = await putObject('content');
      const disposition = 'attachment; filename="video.mp4"';
      const { url } = await service.createDownloadUrl(
        location,
        3600,
        disposition,
      );

      const response = await fetch(url);
      await response.arrayBuffer();

      expect(response.status).toBe(200);
      expect(response.headers.get('content-disposition')).toBe(disposition);
    });

    it('should return expiresAt matching the signature of the URL', async () => {
      const before = Date.now();

      const { url, expiresAt } = await service.createDownloadUrl(
        newLocation(),
        3600,
      );

      const params = new URL(url).searchParams;
      expect(params.get('X-Amz-Expires')).toBe('3600');
      const signedAt = new Date(expiresAt.getTime() - 3_600_000);
      expect(params.get('X-Amz-Date')).toBe(
        signedAt.toISOString().replace(/[-:]|\.\d{3}/g, ''),
      );
      expect(signedAt.getTime()).toBeGreaterThan(before - 1000);
    });
  });

  describe('endpoints', () => {
    it('should sign with the public endpoint and operate on the internal one', async () => {
      const publicModule = await Test.createTestingModule({
        imports: [
          ConfigModule.forRoot({ isGlobal: true, load: [storageConfig] }),
          StorageModule,
        ],
      })
        .overrideProvider(storageConfig.KEY)
        .useValue({ ...config, publicEndpoint: 'http://public.test:9000' })
        .compile();
      const publicService = publicModule.get(StorageService);
      const location = newLocation();

      const uploadId = await publicService.createMultipartUpload(
        location,
        'video/mp4',
      );
      createdUploads.push({ location, uploadId });
      const partUrl = await publicService.createPartUploadUrl(
        location,
        uploadId,
        1,
        3600,
      );
      const downloadUrl = await publicService.createDownloadUrl(location, 3600);

      expect(new URL(partUrl.url).host).toBe('public.test:9000');
      expect(new URL(downloadUrl.url).host).toBe('public.test:9000');
      await publicModule.close();
    });
  });
});
