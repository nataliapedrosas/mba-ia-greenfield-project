// Runs the operations against the storage from inside the Compose network.
export const STORAGE_CLIENT = Symbol('STORAGE_CLIENT');
// Only signs URLs: the host of the public endpoint is part of the signature.
export const STORAGE_SIGNING_CLIENT = Symbol('STORAGE_SIGNING_CLIENT');
// Only completes multipart uploads: one attempt and a long inactivity limit.
export const STORAGE_COMPLETION_CLIENT = Symbol('STORAGE_COMPLETION_CLIENT');
// The time limits below, as a provider so tests can shorten them.
export const STORAGE_TIMEOUTS = Symbol('STORAGE_TIMEOUTS');

/**
 * `inactivityMs` is how long a socket may stay idle. The others bound a whole
 * operation, retries included. A download has no total limit, only inactivity.
 */
export const DEFAULT_STORAGE_TIMEOUTS = {
  connectionMs: 3_000,
  inactivityMs: 30_000,
  operationMs: 10_000,
  completeMs: 120_000,
  uploadMs: 60_000,
} as const;
