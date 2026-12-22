/**
 * PUTs the part bytes straight to a presigned URL. In tests the signing host is
 * `STORAGE_PUBLIC_ENDPOINT=http://minio:9000` (see test/setup-env.ts), reachable
 * from inside the container.
 */
export async function putPresignedPart(
  signedUrl: string,
  body: Buffer,
): Promise<{ status: number; etag: string }> {
  const response = await fetch(signedUrl, {
    method: 'PUT',
    body: new Uint8Array(body),
  });
  return { status: response.status, etag: response.headers.get('etag') ?? '' };
}
