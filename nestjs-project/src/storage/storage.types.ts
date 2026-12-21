export interface ObjectLocation {
  bucket: string;
  key: string;
}

export interface PartReference {
  partNumber: number;
  etag: string;
}

export interface UploadedPart extends PartReference {
  size: number;
}

export interface ObjectMetadata {
  size: number;
  contentType: string | undefined;
}

export interface PresignedUrl {
  url: string;
  expiresAt: Date;
}
