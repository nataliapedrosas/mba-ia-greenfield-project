import { Injectable } from '@nestjs/common';
import { spawn } from 'node:child_process';
import { rm, stat } from 'node:fs/promises';
import {
  ACCEPTED_FORMATS,
  FFMPEG_BINARY,
  FFMPEG_INTERRUPTED_EXIT_CODE,
  FFPROBE_BINARY,
  INPUT_PROTOCOL_ARGS,
  MEDIA_PROCESS_TIMEOUT_MS,
  STDERR_TAIL_LENGTH,
  SYSTEM_ERROR_PATTERN,
  THUMBNAIL_SAMPLE_FRAMES,
  THUMBNAIL_WINDOW,
} from './media.constants';
import {
  InvalidMediaError,
  TransientMediaError,
  UnsupportedMediaFormatError,
} from './media.errors';
import type { MediaMetadata } from './media.types';

interface ProbeStream {
  codec_type?: string;
  codec_name?: string;
  width?: number;
  height?: number;
  disposition?: { attached_pic?: number };
  side_data_list?: { rotation?: number }[];
}

interface ProbeOutput {
  streams?: ProbeStream[];
  format?: { format_name?: string; duration?: string };
}

/** Reads and transforms local media files with ffprobe and ffmpeg. */
@Injectable()
export class MediaService {
  async probe(path: string): Promise<MediaMetadata> {
    let json = '';
    await this.run(
      FFPROBE_BINARY,
      [
        ...['-v', 'error'],
        ...INPUT_PROTOCOL_ARGS,
        '-show_entries',
        'format=format_name,duration:stream=codec_type,codec_name,width,height:stream_disposition=attached_pic:stream_side_data=rotation',
        ...['-of', 'json'],
        ...['-i', path],
      ],
      (chunk) => (json += chunk),
    );
    const { streams = [], format } = JSON.parse(json) as ProbeOutput;

    // Cover art is reported as a video stream too.
    const video = streams.find(
      (s) => s.codec_type === 'video' && !s.disposition?.attached_pic,
    );
    if (!video?.width || !video.height || !format?.format_name) {
      throw new InvalidMediaError('No video stream found');
    }
    const audio = streams.find((s) => s.codec_type === 'audio');

    let duration = Number(format.duration);
    if (!(duration > 0)) duration = await this.measureDuration(path);

    const rotation =
      video.side_data_list?.find((d) => d.rotation !== undefined)?.rotation ??
      0;
    const sideways = Math.abs(rotation % 180) === 90;

    return {
      duration,
      width: sideways ? video.height : video.width,
      height: sideways ? video.width : video.height,
      videoCodec: video.codec_name ?? 'unknown',
      audioCodec: audio ? (audio.codec_name ?? 'unknown') : null,
      container: format.format_name,
    };
  }

  /**
   * Accepts MP4 (H.264, AAC) and WebM (VP8/VP9/AV1, Opus/Vorbis), with or
   * without audio. ffprobe reports MKV as WebM and MOV as MP4, so both pass
   * when their codecs are accepted.
   */
  assertSupportedFormat({
    container,
    videoCodec,
    audioCodec,
  }: MediaMetadata): void {
    const names = container.split(',');
    const format = ACCEPTED_FORMATS.find((f) => names.includes(f.container));
    const accepted =
      format &&
      (format.videoCodecs as readonly string[]).includes(videoCodec) &&
      (audioCodec === null ||
        (format.audioCodecs as readonly string[]).includes(audioCodec));
    if (!accepted) {
      throw new UnsupportedMediaFormatError(
        `Unsupported format: container=${container} video=${videoCodec} audio=${audioCodec ?? 'none'}`,
      );
    }
  }

  /**
   * Writes a JPEG of a representative frame between 10% and 90% of the video.
   * Videos too short to have a frame there get the central one.
   */
  async generateThumbnail(
    inputPath: string,
    outputPath: string,
    duration: number,
  ): Promise<void> {
    const seconds = (value: number) => value.toFixed(6);
    const window = duration * (THUMBNAIL_WINDOW.END - THUMBNAIL_WINDOW.START);
    const middle = ['-ss', seconds(duration / 2)];
    const attempts = [
      {
        seek: [
          // Decoding only keyframes keeps the time of long videos down.
          ...['-skip_frame', 'nokey'],
          ...['-ss', seconds(duration * THUMBNAIL_WINDOW.START)],
          ...['-t', seconds(window)],
        ],
        filter: [
          '-vf',
          `fps=${seconds(THUMBNAIL_SAMPLE_FRAMES / window)},thumbnail=${THUMBNAIL_SAMPLE_FRAMES}`,
        ],
      },
      { seek: middle, filter: [] },
      // With a single frame, only the preceding keyframe can be reached.
      { seek: ['-noaccurate_seek', ...middle], filter: [] },
    ];

    // A leftover file must not pass for the result of this run.
    await rm(outputPath, { force: true });
    for (const { seek, filter } of attempts) {
      await this.run(FFMPEG_BINARY, [
        ...['-hide_banner', '-loglevel', 'error', '-nostdin', '-y'],
        ...seek,
        ...INPUT_PROTOCOL_ARGS,
        ...['-i', inputPath],
        // `V` leaves cover art out.
        ...['-map', '0:V:0'],
        ...filter,
        ...['-frames:v', '1', '-q:v', '2'],
        ...['-f', 'image2', '-update', '1', outputPath],
      ]);
      // ffmpeg succeeds without writing anything when no frame is selected.
      if (await this.hasContent(outputPath)) return;
    }
    throw new InvalidMediaError('No frame could be extracted');
  }

  /**
   * Streamed recordings (e.g. WebM from a browser) have no duration in the
   * header: it is taken from the packet timestamps, reading the whole file.
   */
  private async measureDuration(path: string): Promise<number> {
    let start = Infinity;
    let end = -Infinity;
    let pending = '';
    const read = (line: string) => {
      const [time, length] = line.split(',').map(Number);
      if (!line || !Number.isFinite(time)) return;
      start = Math.min(start, time);
      end = Math.max(end, time + (Number.isFinite(length) ? length : 0));
    };

    await this.run(
      FFPROBE_BINARY,
      [
        ...['-v', 'error'],
        ...INPUT_PROTOCOL_ARGS,
        ...['-show_entries', 'packet=pts_time,duration_time'],
        ...['-of', 'csv=p=0'],
        ...['-i', path],
      ],
      (chunk) => {
        const lines = (pending + chunk).split('\n');
        pending = lines.pop()!;
        lines.forEach(read);
      },
    );
    read(pending);

    if (!(end > start)) {
      throw new InvalidMediaError('The duration cannot be determined');
    }
    return end - start;
  }

  private async hasContent(path: string): Promise<boolean> {
    try {
      return (await stat(path)).size > 0;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
      throw new TransientMediaError(`Cannot read ${path}`, error);
    }
  }

  /**
   * Runs a binary without a shell and classifies how it failed. A process over
   * its time limit ends by signal, which makes the failure transient.
   */
  private run(
    binary: keyof typeof MEDIA_PROCESS_TIMEOUT_MS,
    args: string[],
    onStdout: (chunk: string) => void = () => {},
  ): Promise<void> {
    return new Promise((resolve, reject) => {
      const notStarted = (error: unknown) =>
        reject(new TransientMediaError(`Could not run ${binary}`, error));
      let stderr = '';
      let child: ReturnType<typeof spawn>;
      try {
        child = spawn(binary, args, {
          stdio: ['ignore', 'pipe', 'pipe'],
          timeout: MEDIA_PROCESS_TIMEOUT_MS[binary],
          // A stuck process may not handle a gentler signal.
          killSignal: 'SIGKILL',
        });
      } catch (error) {
        notStarted(error);
        return;
      }

      child.stdout!.setEncoding('utf8').on('data', onStdout);
      child.stderr!.setEncoding('utf8').on('data', (chunk: string) => {
        stderr = (stderr + chunk).slice(-STDERR_TAIL_LENGTH);
      });
      child.on('error', notStarted);
      child.on('close', (code, signal) => {
        if (code === 0) return resolve();

        const message = `${binary} failed (code=${code}, signal=${signal}): ${stderr.trim()}`;
        const transient =
          code === null ||
          code === FFMPEG_INTERRUPTED_EXIT_CODE ||
          SYSTEM_ERROR_PATTERN.test(stderr);
        reject(
          transient
            ? new TransientMediaError(message)
            : new InvalidMediaError(message),
        );
      });
    });
  }
}
