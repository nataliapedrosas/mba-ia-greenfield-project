const CONNECTION_ERROR_CODES = [
  'ECONNABORTED',
  'ECONNREFUSED',
  'ECONNRESET',
  'EAI_AGAIN',
  'EHOSTUNREACH',
  'ENETUNREACH',
  'ENOTFOUND',
  'EPIPE',
  'ETIMEDOUT',
  'ERR_STREAM_PREMATURE_CLOSE',
];

// RequestTimeout is the 400 the storage answers to a stalled upload.
const TIMEOUT_ERROR_NAMES = new Set(['TimeoutError', 'RequestTimeout']);

interface ErrorShape {
  name?: string;
  message?: string;
  code?: string;
  $metadata?: { httpStatusCode?: number };
}

/**
 * Tells a storage that timed out, could not be reached or failed with a 5xx
 * apart from an answer refusing the request. Reads the shape of the error
 * instead of its class, which differs between socket, stream and SDK errors.
 */
export function isStorageUnavailable(
  error: unknown,
  abortSignal?: AbortSignal,
): boolean {
  if (typeof error !== 'object' || error === null) return false;
  const { name, message, code, $metadata } = error as ErrorShape;
  const status = $metadata?.httpStatusCode;
  if (status !== undefined && status >= 500) return true;
  if (name !== undefined && TIMEOUT_ERROR_NAMES.has(name)) return true;
  // An answer that arrived keeps its meaning, even past the deadline.
  if (status !== undefined && status >= 300) return false;
  if (abortSignal?.aborted) return true;
  return CONNECTION_ERROR_CODES.some(
    // The SDK may wrap a socket error, keeping its code only in the message.
    (known) => code === known || message?.includes(known),
  );
}

/**
 * What goes to the log: name, message, code and status, never the error object,
 * which carries the request. Query strings are cut, as they hold signatures.
 */
export function describeStorageFailure(error: unknown): string {
  if (typeof error !== 'object' || error === null) return 'unknown error';
  const { name, message, code, $metadata } = error as ErrorShape;
  const details = [code, $metadata?.httpStatusCode].filter(Boolean).join(', ');
  const text = `${name ?? 'Error'}: ${message ?? ''}`.replace(
    /\?[^\s"']*/g,
    '?…',
  );
  return details ? `${text} (${details})` : text;
}
