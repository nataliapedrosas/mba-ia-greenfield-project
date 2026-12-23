import { QueueDeadlineExceededError } from './video-queue.errors';

const CONNECTION_ERROR_NAMES = new Set([
  'ConnectionClosedError',
  'MaxRetriesPerRequestError',
]);

const CONNECTION_ERROR_CODES = new Set([
  'ECONNREFUSED',
  'ECONNRESET',
  'ENOTFOUND',
  'EAI_AGAIN',
  'EPIPE',
  'ETIMEDOUT',
]);

// ioredis raises these as plain errors, so only the message identifies them.
const CONNECTION_ERROR_MESSAGES = [
  'Connection is closed',
  'enableOfflineQueue',
  'Command timed out',
  'Command aborted due to connection close',
];

/** Tells an unreachable or silent Redis apart from a command it refused. */
export function isQueueConnectionFailure(error: unknown): boolean {
  if (error instanceof QueueDeadlineExceededError) return true;
  if (!(error instanceof Error)) return false;
  const { code } = error as NodeJS.ErrnoException;
  return (
    CONNECTION_ERROR_NAMES.has(error.name) ||
    (code !== undefined && CONNECTION_ERROR_CODES.has(code)) ||
    CONNECTION_ERROR_MESSAGES.some((text) => error.message.includes(text))
  );
}
