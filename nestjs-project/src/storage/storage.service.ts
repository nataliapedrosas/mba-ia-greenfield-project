import {
  AbortMultipartUploadCommand,
  CompleteMultipartUploadCommand,
  CreateMultipartUploadCommand,
  DeleteObjectCommand,
  GetObjectCommand,
  HeadObjectCommand,
  ListPartsCommand,
  PutObjectCommand,
  S3Client,
  S3ServiceException,
  UploadPartCommand,
} from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { Inject, Injectable } from '@nestjs/common';
import { createReadStream, createWriteStream } from 'node:fs';
import { rm, stat } from 'node:fs/promises';
import type { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import {
  STORAGE_CLIENT,
  STORAGE_COMPLETION_CLIENT,
  STORAGE_SIGNING_CLIENT,
  STORAGE_TIMEOUTS,
} from './storage.constants';
import { isStorageUnavailable } from './storage-failure.util';
import {
  InvalidPartListError,
  MultipartUploadNotFoundError,
  StorageUnavailableError,
} from './storage.errors';
import type {
  ObjectLocation,
  ObjectMetadata,
  PartReference,
  PresignedUrl,
  StorageTimeouts,
  UploadedPart,
} from './storage.types';

// Names confirmed against MinIO in storage.service.integration-spec.ts.
const INVALID_PART_LIST_ERRORS = new Set([
  'InvalidPart',
  'InvalidPartOrder',
  'EntityTooSmall',
]);

function toStorageError(error: unknown): unknown {
  if (!(error instanceof S3ServiceException)) return error;
  if (error.name === 'NoSuchUpload') {
    return new MultipartUploadNotFoundError(error);
  }
  if (INVALID_PART_LIST_ERRORS.has(error.name)) {
    return new InvalidPartListError(error.name, error);
  }
  return error;
}

@Injectable()
export class StorageService {
  constructor(
    @Inject(STORAGE_CLIENT) private readonly client: S3Client,
    @Inject(STORAGE_COMPLETION_CLIENT)
    private readonly completionClient: S3Client,
    @Inject(STORAGE_SIGNING_CLIENT) private readonly signingClient: S3Client,
    @Inject(STORAGE_TIMEOUTS) private readonly timeouts: StorageTimeouts,
  ) {}

  async createMultipartUpload(
    { bucket, key }: ObjectLocation,
    contentType: string,
  ): Promise<string> {
    const response = await this.run(
      'CreateMultipartUpload',
      this.timeouts.operationMs,
      (options) =>
        this.client.send(
          new CreateMultipartUploadCommand({
            Bucket: bucket,
            Key: key,
            ContentType: contentType,
          }),
          options,
        ),
    );
    return response.UploadId!;
  }

  /** A single page (up to 1000 parts) covers the largest upload (96 parts). */
  async listParts(
    { bucket, key }: ObjectLocation,
    uploadId: string,
  ): Promise<UploadedPart[]> {
    const response = await this.run(
      'ListParts',
      this.timeouts.operationMs,
      (options) =>
        this.client.send(
          new ListPartsCommand({
            Bucket: bucket,
            Key: key,
            UploadId: uploadId,
          }),
          options,
        ),
    );
    return (response.Parts ?? []).map((part) => ({
      partNumber: part.PartNumber!,
      etag: part.ETag!,
      size: part.Size!,
    }));
  }

  /**
   * Sent only once: the storage may take minutes to assemble a large object,
   * and a second attempt would run against a completion still in progress.
   */
  async completeMultipartUpload(
    { bucket, key }: ObjectLocation,
    uploadId: string,
    parts: PartReference[],
  ): Promise<void> {
    await this.run(
      'CompleteMultipartUpload',
      this.timeouts.completeMs,
      (options) =>
        this.completionClient.send(
          new CompleteMultipartUploadCommand({
            Bucket: bucket,
            Key: key,
            UploadId: uploadId,
            MultipartUpload: {
              Parts: parts.map(({ partNumber, etag }) => ({
                PartNumber: partNumber,
                ETag: etag,
              })),
            },
          }),
          options,
        ),
    );
  }

  /** MinIO answers success, not NoSuchUpload, for an upload already gone. */
  async abortMultipartUpload(
    { bucket, key }: ObjectLocation,
    uploadId: string,
  ): Promise<void> {
    await this.run(
      'AbortMultipartUpload',
      this.timeouts.operationMs,
      (options) =>
        this.client.send(
          new AbortMultipartUploadCommand({
            Bucket: bucket,
            Key: key,
            UploadId: uploadId,
          }),
          options,
        ),
    );
  }

  async headObject({
    bucket,
    key,
  }: ObjectLocation): Promise<ObjectMetadata | null> {
    try {
      const response = await this.run(
        'HeadObject',
        this.timeouts.operationMs,
        (options) =>
          this.client.send(
            new HeadObjectCommand({ Bucket: bucket, Key: key }),
            options,
          ),
      );
      return {
        size: response.ContentLength!,
        contentType: response.ContentType,
      };
    } catch (error) {
      if (error instanceof S3ServiceException && error.name === 'NotFound') {
        return null;
      }
      throw error;
    }
  }

  async deleteObject({ bucket, key }: ObjectLocation): Promise<void> {
    await this.run('DeleteObject', this.timeouts.operationMs, (options) =>
      this.client.send(
        new DeleteObjectCommand({ Bucket: bucket, Key: key }),
        options,
      ),
    );
  }

  /**
   * No total limit, so a large or slow download that keeps advancing finishes.
   * A failed download leaves no partial file behind.
   */
  async downloadToFile(
    { bucket, key }: ObjectLocation,
    filePath: string,
  ): Promise<void> {
    try {
      await this.run('GetObject', undefined, async () => {
        const response = await this.client.send(
          new GetObjectCommand({ Bucket: bucket, Key: key }),
        );
        // In Node.js the body is a Readable; the SDK types it as a union.
        await pipeline(response.Body as Readable, createWriteStream(filePath));
      });
    } catch (error) {
      await rm(filePath, { force: true });
      throw error;
    }
  }

  async uploadFile(
    { bucket, key }: ObjectLocation,
    filePath: string,
    contentType: string,
  ): Promise<void> {
    const { size } = await stat(filePath);
    const body = createReadStream(filePath);
    try {
      await this.run('PutObject', this.timeouts.uploadMs, (options) =>
        this.client.send(
          new PutObjectCommand({
            Bucket: bucket,
            Key: key,
            Body: body,
            ContentLength: size,
            ContentType: contentType,
          }),
          options,
        ),
      );
    } finally {
      // An abandoned request would otherwise keep the file open.
      body.destroy();
    }
  }

  async createPartUploadUrl(
    { bucket, key }: ObjectLocation,
    uploadId: string,
    partNumber: number,
    expiresInSeconds: number,
  ): Promise<PresignedUrl> {
    return this.presign(
      new UploadPartCommand({
        Bucket: bucket,
        Key: key,
        UploadId: uploadId,
        PartNumber: partNumber,
      }),
      expiresInSeconds,
    );
  }

  async createDownloadUrl(
    { bucket, key }: ObjectLocation,
    expiresInSeconds: number,
    contentDisposition?: string,
  ): Promise<PresignedUrl> {
    return this.presign(
      new GetObjectCommand({
        Bucket: bucket,
        Key: key,
        ResponseContentDisposition: contentDisposition,
      }),
      expiresInSeconds,
    );
  }

  /**
   * Runs one operation against the storage, within `timeoutMs` when given, and
   * turns the errors the callers handle into errors of this module.
   */
  private async run<T>(
    operation: string,
    timeoutMs: number | undefined,
    call: (options: { abortSignal?: AbortSignal }) => Promise<T>,
  ): Promise<T> {
    const abortSignal =
      timeoutMs === undefined ? undefined : AbortSignal.timeout(timeoutMs);
    try {
      return await call({ abortSignal });
    } catch (error) {
      if (isStorageUnavailable(error, abortSignal)) {
        throw new StorageUnavailableError(operation, error);
      }
      throw toStorageError(error);
    }
  }

  private async presign(
    command: UploadPartCommand | GetObjectCommand,
    expiresInSeconds: number,
  ): Promise<PresignedUrl> {
    // SigV4 dates have second precision; keeps expiresAt equal to the URL's.
    const signingDate = new Date();
    signingDate.setMilliseconds(0);

    // Widened on purpose: ts-node fails to infer the type parameters of
    // getSignedUrl from the union of the two commands.
    const signable: Parameters<typeof getSignedUrl>[1] = command;
    const url = await getSignedUrl(this.signingClient, signable, {
      signingDate,
      expiresIn: expiresInSeconds,
    });
    return {
      url,
      expiresAt: new Date(signingDate.getTime() + expiresInSeconds * 1000),
    };
  }
}
