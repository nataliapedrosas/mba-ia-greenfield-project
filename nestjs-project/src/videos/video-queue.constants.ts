import type { JobsOptions } from 'bullmq';

export const VIDEO_PROCESSING_QUEUE = 'video-processing' as const;

export const PROCESS_VIDEO_JOB = 'process-video' as const;

// Failed jobs stay in the queue until a reprocess removes them.
export const PROCESS_VIDEO_JOB_OPTIONS = {
  attempts: 3,
  backoff: { type: 'exponential', delay: 5000, jitter: 0.5 },
  removeOnComplete: true,
} as const satisfies JobsOptions;

// Budget of all the queue commands of one request, connection wait included.
export const QUEUE_REQUEST_TIMEOUT_MS = 5000;
