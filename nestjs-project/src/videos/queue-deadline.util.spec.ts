import { runWithDeadline } from './queue-deadline.util';
import { QueueDeadlineExceededError } from './video-queue.errors';

describe('runWithDeadline', () => {
  const onLateError = jest.fn();

  beforeEach(() => {
    jest.useFakeTimers();
    onLateError.mockClear();
  });

  afterEach(() => jest.useRealTimers());

  it('should return the result of a task that finishes in time', async () => {
    await expect(
      runWithDeadline(5000, () => Promise.resolve('done'), onLateError),
    ).resolves.toBe('done');
    expect(jest.getTimerCount()).toBe(0);
  });

  it('should pass on an error raised in time without reporting it as late', async () => {
    await expect(
      runWithDeadline(
        5000,
        () => Promise.reject(new Error('refused')),
        onLateError,
      ),
    ).rejects.toThrow('refused');
    expect(onLateError).not.toHaveBeenCalled();
  });

  it('should reject at the deadline and abort the signal of the task', async () => {
    let signal: AbortSignal | undefined;
    const result = runWithDeadline(
      5000,
      (received) => {
        signal = received;
        return new Promise<void>(() => undefined);
      },
      onLateError,
    );
    const rejected = expect(result).rejects.toBeInstanceOf(
      QueueDeadlineExceededError,
    );

    await jest.advanceTimersByTimeAsync(4999);
    expect(signal?.aborted).toBe(false);
    await jest.advanceTimersByTimeAsync(1);

    await rejected;
    expect(signal?.aborted).toBe(true);
  });

  it('should report an abandoned task that fails afterwards', async () => {
    const late = new Error('failed later');
    let fail: (error: Error) => void = () => undefined;
    const result = runWithDeadline(
      5000,
      () => new Promise<void>((_, reject) => (fail = reject)),
      onLateError,
    );
    const rejected = expect(result).rejects.toBeInstanceOf(
      QueueDeadlineExceededError,
    );
    await jest.advanceTimersByTimeAsync(5000);
    await rejected;

    fail(late);
    await jest.advanceTimersByTimeAsync(0);

    expect(onLateError).toHaveBeenCalledWith(late);
  });
});
