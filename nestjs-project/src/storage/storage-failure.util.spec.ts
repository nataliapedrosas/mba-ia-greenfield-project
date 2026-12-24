import {
  describeStorageFailure,
  isStorageUnavailable,
} from './storage-failure.util';

const failure = (props: object) => Object.assign(new Error('failed'), props);

describe('isStorageUnavailable', () => {
  it.each([
    ['a timeout of the client', failure({ name: 'TimeoutError' })],
    ['a stalled upload', failure({ name: 'RequestTimeout' })],
    ['a refused connection', failure({ code: 'ECONNREFUSED' })],
    ['a connection cut mid body', failure({ code: 'ECONNRESET' })],
    ['a wrapped socket error', new Error('connect ECONNREFUSED 10.0.0.1:9000')],
    ['a 500', failure({ $metadata: { httpStatusCode: 500 } })],
    ['a 503', failure({ $metadata: { httpStatusCode: 503 } })],
  ])('should accept %s', (_case, error) => {
    expect(isStorageUnavailable(error)).toBe(true);
  });

  it.each([
    [
      'NoSuchUpload',
      failure({ name: 'NoSuchUpload', $metadata: { httpStatusCode: 404 } }),
    ],
    [
      'NotFound',
      failure({ name: 'NotFound', $metadata: { httpStatusCode: 404 } }),
    ],
    ['a denied request', failure({ $metadata: { httpStatusCode: 403 } })],
    ['a full disk', failure({ code: 'ENOSPC' })],
    ['a programming error', new TypeError('x is undefined')],
    ['a value that is not an object', 'ECONNREFUSED'],
  ])('should refuse %s', (_case, error) => {
    expect(isStorageUnavailable(error)).toBe(false);
  });

  it('should accept any error once the deadline passed', () => {
    const signal = AbortSignal.abort();

    expect(isStorageUnavailable(failure({ name: 'AbortError' }), signal)).toBe(
      true,
    );
  });

  it('should keep a refusal that arrived after the deadline', () => {
    const error = failure({
      name: 'NoSuchUpload',
      $metadata: { httpStatusCode: 404 },
    });

    expect(isStorageUnavailable(error, AbortSignal.abort())).toBe(false);
  });
});

describe('describeStorageFailure', () => {
  it('should keep name, message, code and status', () => {
    const error = failure({
      name: 'InternalError',
      code: 'E1',
      $metadata: { httpStatusCode: 500 },
    });

    expect(describeStorageFailure(error)).toBe(
      'InternalError: failed (E1, 500)',
    );
  });

  it('should cut query strings and leave the request out', () => {
    const error = Object.assign(
      new Error('GET http://minio:9000/b/k?X-Amz-Signature=secret failed'),
      { $response: { headers: { authorization: 'secret' } } },
    );

    expect(describeStorageFailure(error)).not.toContain('secret');
  });
});
