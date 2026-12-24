import { Test } from '@nestjs/testing';
import { spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import {
  InvalidMediaError,
  TransientMediaError,
  UnsupportedMediaFormatError,
} from './media.errors';
import { MediaService } from './media.service';
import type { MediaMetadata } from './media.types';

jest.mock('node:child_process', () => ({ spawn: jest.fn() }));

const MP4 = 'mov,mp4,m4a,3gp,3g2,mj2';
const WEBM = 'matroska,webm';

interface ProcessResult {
  stdout?: string[];
  stderr?: string;
  code?: number | null;
  signal?: string | null;
  error?: Error;
}

/** Makes the next spawn behave like a process with the given outcome. */
function nextProcess({
  stdout = [],
  stderr = '',
  code = 0,
  signal = null,
  error,
}: ProcessResult): void {
  jest.mocked(spawn).mockImplementationOnce(() => {
    const child = Object.assign(new EventEmitter(), {
      stdout: new PassThrough(),
      stderr: new PassThrough(),
    });
    setImmediate(() => {
      if (error) child.emit('error', error);
      stdout.forEach((chunk) => child.stdout.write(chunk));
      child.stderr.write(stderr);
      setImmediate(() => child.emit('close', code, signal));
    });
    return child as unknown as ReturnType<typeof spawn>;
  });
}

const probeJson = (streams: object[], duration?: string) => ({
  stdout: [JSON.stringify({ streams, format: { format_name: MP4, duration } })],
});

const videoStream = {
  codec_type: 'video',
  codec_name: 'h264',
  width: 1920,
  height: 1080,
};

describe('MediaService', () => {
  let service: MediaService;

  beforeEach(async () => {
    jest.mocked(spawn).mockReset();
    const module = await Test.createTestingModule({
      providers: [MediaService],
    }).compile();
    service = module.get(MediaService);
  });

  describe('assertSupportedFormat', () => {
    const metadata = (
      container: string,
      videoCodec: string,
      audioCodec: string | null,
    ): MediaMetadata => ({
      duration: 1,
      width: 1,
      height: 1,
      container,
      videoCodec,
      audioCodec,
    });

    it.each([
      [MP4, 'h264', 'aac'],
      [MP4, 'h264', null],
      [WEBM, 'vp8', 'vorbis'],
      [WEBM, 'vp9', 'opus'],
      [WEBM, 'av1', 'opus'],
      [WEBM, 'vp9', null],
    ])('should accept %s with %s and %s', (container, video, audio) => {
      expect(() =>
        service.assertSupportedFormat(metadata(container, video, audio)),
      ).not.toThrow();
    });

    it.each([
      [MP4, 'hevc', 'aac'],
      [MP4, 'mpeg4', null],
      [MP4, 'h264', 'mp3'],
      [MP4, 'h264', 'opus'],
      [MP4, 'vp9', null],
      [WEBM, 'h264', null],
      [WEBM, 'vp9', 'aac'],
      ['avi', 'h264', 'aac'],
      ['png_pipe', 'png', null],
    ])('should refuse %s with %s and %s', (container, video, audio) => {
      expect(() =>
        service.assertSupportedFormat(metadata(container, video, audio)),
      ).toThrow(UnsupportedMediaFormatError);
    });
  });

  describe('probe', () => {
    it('should run ffprobe with an argument array and no shell', async () => {
      nextProcess(probeJson([videoStream], '1.5'));

      await service.probe('/tmp/a b;rm.mp4');

      expect(spawn).toHaveBeenCalledWith(
        'ffprobe',
        expect.arrayContaining(['-i', '/tmp/a b;rm.mp4']),
        {
          stdio: ['ignore', 'pipe', 'pipe'],
          timeout: 600_000,
          killSignal: 'SIGKILL',
        },
      );
    });

    it('should map the first video and audio streams', async () => {
      nextProcess(
        probeJson(
          [
            {
              ...videoStream,
              codec_name: 'png',
              disposition: { attached_pic: 1 },
            },
            { codec_type: 'audio', codec_name: 'aac' },
            videoStream,
          ],
          '12.5',
        ),
      );

      await expect(service.probe('file.mp4')).resolves.toEqual({
        duration: 12.5,
        width: 1920,
        height: 1080,
        videoCodec: 'h264',
        audioCodec: 'aac',
        container: MP4,
      });
    });

    it.each([
      [90, 1080, 1920],
      [-90, 1080, 1920],
      [270, 1080, 1920],
      [180, 1920, 1080],
    ])(
      'should report the displayed size for a rotation of %d',
      async (rotation, width, height) => {
        nextProcess(
          probeJson([{ ...videoStream, side_data_list: [{ rotation }] }], '1'),
        );

        await expect(service.probe('file.mp4')).resolves.toMatchObject({
          width,
          height,
        });
      },
    );

    it('should measure the duration from the packets when the header has none', async () => {
      nextProcess(probeJson([videoStream]));
      // Lines split across chunks, and packets without timestamp.
      nextProcess({
        stdout: [
          '0.000000,0.100000\nN/A,N/A\n1.9',
          '00000,0.100000\n1.000000,N/A',
        ],
      });

      await expect(service.probe('file.webm')).resolves.toMatchObject({
        duration: 2,
      });
    });

    it('should report INVALID_MEDIA when no packet has a timestamp', async () => {
      nextProcess(probeJson([videoStream]));
      nextProcess({ stdout: ['N/A,N/A\n'] });

      await expect(service.probe('file.webm')).rejects.toBeInstanceOf(
        InvalidMediaError,
      );
    });

    it('should report INVALID_MEDIA when there is no video stream', async () => {
      nextProcess(probeJson([{ codec_type: 'audio', codec_name: 'aac' }], '1'));

      await expect(service.probe('audio.mp4')).rejects.toBeInstanceOf(
        InvalidMediaError,
      );
    });
  });

  describe('error classification', () => {
    it('should report INVALID_MEDIA when the file cannot be read', async () => {
      nextProcess({
        code: 1,
        stderr: 'Invalid data found when processing input',
      });

      await expect(service.probe('file.mp4')).rejects.toMatchObject({
        name: 'InvalidMediaError',
        failureCode: 'INVALID_MEDIA',
        message: expect.stringContaining('Invalid data') as string,
      });
    });

    it.each([
      ['the process cannot start', { error: new Error('ENOENT'), code: -2 }],
      ['the process is killed', { code: null, signal: 'SIGKILL' }],
      ['ffmpeg is interrupted', { code: 255 }],
      ['the disk is full', { code: 1, stderr: 'No space left on device' }],
      ['the disk fails', { code: 1, stderr: 'x: Input/output error' }],
      ['memory runs out', { code: 1, stderr: 'Cannot allocate memory' }],
    ])('should be transient when %s', async (_name, result) => {
      nextProcess(result);

      await expect(service.probe('file.mp4')).rejects.toBeInstanceOf(
        TransientMediaError,
      );
    });

    it('should be transient when spawn itself throws', async () => {
      jest.mocked(spawn).mockImplementationOnce(() => {
        throw new Error('spawn ENOMEM');
      });

      await expect(service.probe('file.mp4')).rejects.toBeInstanceOf(
        TransientMediaError,
      );
    });
  });

  describe('generateThumbnail', () => {
    it('should report INVALID_MEDIA after trying the window and the central frame', async () => {
      nextProcess({});
      nextProcess({});
      nextProcess({});

      await expect(
        service.generateThumbnail('in.mp4', '/nonexistent/out.jpg', 10),
      ).rejects.toBeInstanceOf(InvalidMediaError);

      const calls = jest.mocked(spawn).mock.calls.map(([, args]) => args);
      expect(calls).toHaveLength(3);
      expect(calls[0]).toEqual(
        expect.arrayContaining(['-ss', '1.000000', '-t', '8.000000']),
      );
      expect(calls[0]).toContain('fps=3.750000,thumbnail=30');
      // As an input option: it only applies to the decoder before `-i`.
      expect(calls[0].slice(0, calls[0].indexOf('-i'))).toEqual(
        expect.arrayContaining(['-skip_frame', 'nokey']),
      );
      expect(calls[1]).not.toContain('-skip_frame');
      expect(calls[2]).not.toContain('-skip_frame');
      expect(calls[1]).toEqual(expect.arrayContaining(['-ss', '5.000000']));
      expect(calls[2]).toContain('-noaccurate_seek');
    });
  });
});
