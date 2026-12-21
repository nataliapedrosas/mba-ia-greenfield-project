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
import { stat } from 'node:fs/promises';
import type { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { STORAGE_CLIENT, STORAGE_SIGNING_CLIENT } from './storage.constants';
import {
  InvalidPartListError,
  MultipartUploadNotFoundError,
} from './storage.errors';
import type {
  ObjectLocation,
  ObjectMetadata,
  PartReference,
  PresignedUrl,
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
    @Inject(STORAGE_SIGNING_CLIENT) private readonly signingClient: S3Client,
  ) {}

  async createMultipartUpload(
    { bucket, key }: ObjectLocation,
    contentType: string,
  ): Promise<string> {
    const response = await this.client.send(
      new CreateMultipartUploadCommand({
        Bucket: bucket,
        Key: key,
        ContentType: contentType,
      }),
    );
    return response.UploadId!;
  }

  /** A single page (up to 1000 parts) covers the largest upload (96 parts). */
  async listParts(
    { bucket, key }: ObjectLocation,
    uploadId: string,
  ): Promise<UploadedPart[]> {
    try {
      const response = await this.client.send(
        new ListPartsCommand({
          Bucket: bucket,
          Key: key,
          UploadId: uploadId,
        }),
      );
      return (response.Parts ?? []).map((part) => ({
        partNumber: part.PartNumber!,
        etag: part.ETag!,
        size: part.Size!,
      }));
    } catch (error) {
      throw toStorageError(error);
    }
  }

  async completeMultipartUpload(
    { bucket, key }: ObjectLocation,
    uploadId: string,
    parts: PartReference[],
  ): Promise<void> {
    try {
      await this.client.send(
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
      );
    } catch (error) {
      throw toStorageError(error);
    }
  }

  /** MinIO answers success, not NoSuchUpload, for an upload already gone. */
  async abortMultipartUpload(
    { bucket, key }: ObjectLocation,
    uploadId: string,
  ): Promise<void> {
    try {
      await this.client.send(
        new AbortMultipartUploadCommand({
          Bucket: bucket,
          Key: key,
          UploadId: uploadId,
        }),
      );
    } catch (error) {
      throw toStorageError(error);
    }
  }

  async headObject({
    bucket,
    key,
  }: ObjectLocation): Promise<ObjectMetadata | null> {
    try {
      const response = await this.client.send(
        new HeadObjectCommand({ Bucket: bucket, Key: key }),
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
    await this.client.send(
      new DeleteObjectCommand({ Bucket: bucket, Key: key }),
    );
  }

  async downloadToFile(
    { bucket, key }: ObjectLocation,
    filePath: string,
  ): Promise<void> {
    const response = await this.client.send(
      new GetObjectCommand({ Bucket: bucket, Key: key }),
    );
    // In Node.js the body is a Readable; the SDK types it as a union.
    await pipeline(response.Body as Readable, createWriteStream(filePath));
  }

  async uploadFile(
    { bucket, key }: ObjectLocation,
    filePath: string,
    contentType: string,
  ): Promise<void> {
    const { size } = await stat(filePath);
    await this.client.send(
      new PutObjectCommand({
        Bucket: bucket,
        Key: key,
        Body: createReadStream(filePath),
        ContentLength: size,
        ContentType: contentType,
      }),
    );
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

  private async presign(
    command: UploadPartCommand | GetObjectCommand,
    expiresInSeconds: number,
  ): Promise<PresignedUrl> {
    // SigV4 dates have second precision; keeps expiresAt equal to the URL's.
    const signingDate = new Date();
    signingDate.setMilliseconds(0);

    const url = await getSignedUrl(this.signingClient, command, {
      signingDate,
      expiresIn: expiresInSeconds,
    });
    return {
      url,
      expiresAt: new Date(signingDate.getTime() + expiresInSeconds * 1000),
    };
  }
}
