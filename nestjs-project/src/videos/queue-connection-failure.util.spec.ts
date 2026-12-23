import { isQueueConnectionFailure } from './queue-connection-failure.util';
import { QueueDeadlineExceededError } from './video-queue.errors';

describe('isQueueConnectionFailure', () => {
  it.each([
    ['the deadline', new QueueDeadlineExceededError(5000)],
    [
      'the disabled offline queue',
      new Error(
        "Stream isn't writeable and enableOfflineQueue options is false",
      ),
    ],
    ['a closed connection', new Error('Connection is closed.')],
    [
      'the retry limit',
      Object.assign(new Error('retries'), {
        name: 'MaxRetriesPerRequestError',
      }),
    ],
    [
      'a socket error',
      Object.assign(new Error('connect'), { code: 'ECONNREFUSED' }),
    ],
  ])('should recognize %s', (_case, error) => {
    expect(isQueueConnectionFailure(error)).toBe(true);
  });

  it.each([
    [
      'a locked job',
      new Error(
        'Job x could not be removed because it is locked by another worker',
      ),
    ],
    ['a Redis reply error', new Error('OOM command not allowed')],
    ['a value that is not an error', 'Connection is closed.'],
  ])('should not treat %s as a connection failure', (_case, error) => {
    expect(isQueueConnectionFailure(error)).toBe(false);
  });
});
