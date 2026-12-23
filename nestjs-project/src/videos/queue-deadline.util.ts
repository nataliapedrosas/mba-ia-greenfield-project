import { QueueDeadlineExceededError } from './video-queue.errors';

/**
 * Settles within `timeoutMs`. The task is abandoned, not cancelled: it gets a
 * signal to stop before its next step, and a later failure goes to
 * `onLateError` so it never becomes an unhandled rejection.
 */
export async function runWithDeadline<T>(
  timeoutMs: number,
  task: (signal: AbortSignal) => Promise<T>,
  onLateError: (error: unknown) => void,
): Promise<T> {
  const controller = new AbortController();
  let timer: NodeJS.Timeout | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      const error = new QueueDeadlineExceededError(timeoutMs);
      controller.abort(error);
      reject(error);
    }, timeoutMs);
  });
  const running = task(controller.signal);
  void reportLateError(running, controller.signal, onLateError);

  try {
    return await Promise.race([running, deadline]);
  } finally {
    clearTimeout(timer);
  }
}

async function reportLateError(
  running: Promise<unknown>,
  signal: AbortSignal,
  onLateError: (error: unknown) => void,
): Promise<void> {
  try {
    await running;
  } catch (error) {
    // Before the deadline the caller gets the error; the abort reason is ours.
    if (signal.aborted && error !== signal.reason) onLateError(error);
  }
}
