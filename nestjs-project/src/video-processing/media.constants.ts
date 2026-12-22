export const FFPROBE_BINARY = 'ffprobe';
export const FFMPEG_BINARY = 'ffmpeg';

/**
 * The files come from users: a playlist or concat script disguised as a video
 * must not make FFmpeg open network addresses.
 */
export const INPUT_PROTOCOL_ARGS = ['-protocol_whitelist', 'file'] as const;

/** Accepted codecs per container, as reported by ffprobe. */
export const ACCEPTED_FORMATS = [
  { container: 'mp4', videoCodecs: ['h264'], audioCodecs: ['aac'] },
  {
    container: 'webm',
    videoCodecs: ['vp8', 'vp9', 'av1'],
    audioCodecs: ['opus', 'vorbis'],
  },
] as const;

/** The thumbnail is sampled between these fractions of the duration. */
export const THUMBNAIL_WINDOW = { START: 0.1, END: 0.9 } as const;

/**
 * Frames compared by the `thumbnail` filter. It keeps all of them in memory,
 * at full resolution, so the number is deliberately small.
 */
export const THUMBNAIL_SAMPLE_FRAMES = 30;

/**
 * A process still running after its limit is killed, so a hung one does not
 * hold the queue. Estimated values for files of up to 10GB, not measured.
 */
export const MEDIA_PROCESS_TIMEOUT_MS = {
  ffprobe: 10 * 60_000,
  ffmpeg: 60 * 60_000,
};

/** FFmpeg exits with this code when it is interrupted by a signal. */
export const FFMPEG_INTERRUPTED_EXIT_CODE = 255;

/** Messages of the machine failing, not of the file being unreadable. */
export const SYSTEM_ERROR_PATTERN =
  /No space left on device|Disk quota exceeded|Read-only file system|Input\/output error|No such file or directory|Permission denied|Cannot allocate memory|Too many open files/;

/** How much of the process error output is kept for the logs. */
export const STDERR_TAIL_LENGTH = 4000;
