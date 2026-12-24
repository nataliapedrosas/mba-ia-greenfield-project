import { Test } from '@nestjs/testing';
import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { MEDIA_PROCESS_TIMEOUT_MS } from './media.constants';
import {
  InvalidMediaError,
  TransientMediaError,
  UnsupportedMediaFormatError,
} from './media.errors';
import { MediaService } from './media.service';

const exec = promisify(execFile);

describe('MediaService (integration, real ffmpeg)', () => {
  let service: MediaService;
  let dir: string;

  const file = (name: string) => join(dir, name);
  const ffmpeg = (...args: string[]) =>
    exec('ffmpeg', ['-hide_banner', '-loglevel', 'error', '-y', ...args]);
  const videoSource = (seconds: number) => [
    ...['-f', 'lavfi', '-i', `testsrc=size=160x90:rate=10:duration=${seconds}`],
  ];
  const audioSource = ['-f', 'lavfi', '-i', 'sine=duration=2'];
  const h264 = ['-c:v', 'libx264', '-pix_fmt', 'yuv420p'];
  const vp8 = ['-c:v', 'libvpx'];

  const probeAndAssert = async (name: string) =>
    service.assertSupportedFormat(await service.probe(file(name)));

  /** RGB of the picture reduced to a single pixel. */
  const averageColor = async (name: string) => {
    await ffmpeg(
      ...['-i', file(name), '-vf', 'scale=1:1', '-f', 'rawvideo'],
      ...['-pix_fmt', 'rgb24', file('pixel.raw')],
    );
    return [...(await readFile(file('pixel.raw')))];
  };

  const expectJpeg = async (name: string) => {
    const bytes = await readFile(file(name));
    expect([...bytes.subarray(0, 3)]).toEqual([0xff, 0xd8, 0xff]);
  };

  const thumbnailOf = async (name: string, output: string) => {
    const { duration } = await service.probe(file(name));
    await service.generateThumbnail(file(name), file(output), duration);
  };

  beforeAll(async () => {
    const module = await Test.createTestingModule({
      providers: [MediaService],
    }).compile();
    service = module.get(MediaService);
    dir = await mkdtemp(join(tmpdir(), 'media-spec-'));

    await ffmpeg(
      ...videoSource(2),
      ...audioSource,
      ...h264,
      ...['-c:a', 'aac', file('valid.mp4')],
    );
    await ffmpeg(
      ...videoSource(2),
      ...audioSource,
      ...['-c:v', 'libvpx-vp9', '-c:a', 'libopus', file('valid.webm')],
    );
    await ffmpeg(...videoSource(2), ...h264, file('silent.mp4'));
    // `-live 1` writes the WebM as a browser recording does: no duration.
    await ffmpeg(...videoSource(2), ...vp8, '-live', '1', file('live.webm'));
    await ffmpeg(
      ...['-i', file('silent.mp4'), '-c', 'copy'],
      ...['-metadata:s:v:0', 'rotate=90', file('rotated.mp4')],
    );
    await ffmpeg(...videoSource(2), '-frames:v', '1', ...h264, file('one.mp4'));
    await ffmpeg(...videoSource(2), ...h264, file('quicktime.mov'));
    await ffmpeg(...videoSource(2), '-c:v', 'mpeg4', file('mpeg4.mp4'));
    await ffmpeg(
      ...videoSource(2),
      ...audioSource,
      ...h264,
      ...['-c:a', 'libmp3lame', file('mp3.mp4')],
    );
    await ffmpeg(...videoSource(2), ...h264, file('h264.mkv'));
    await ffmpeg(...videoSource(2), ...h264, file('h264.avi'));
    await ffmpeg(...audioSource, '-c:a', 'aac', file('audio.mp4'));
    await ffmpeg(...videoSource(1), '-frames:v', '1', file('image.png'));
    await writeFile(file('text.mp4'), 'this is not a video');
    const valid = await readFile(file('valid.mp4'));
    await writeFile(file('truncated.mp4'), valid.subarray(0, 1000));
    // Red between 10% and 90% of the video, black outside.
    await ffmpeg(
      ...['-f', 'lavfi', '-i', 'color=red:size=160x90:rate=10:duration=10'],
      '-vf',
      "drawbox=color=black:t=fill:enable='lt(t,1)+gte(t,9)'",
      ...h264,
      file('window.mp4'),
    );
    // A single keyframe, at the start; only the central frame is red.
    await ffmpeg(
      ...['-f', 'lavfi', '-i', 'color=green:size=160x90:rate=10:duration=10'],
      '-vf',
      "drawbox=color=red:t=fill:enable='between(t,4.95,5.05)'",
      ...h264,
      ...['-g', '1000', '-sc_threshold', '0', file('one-keyframe.mp4')],
    );
    await ffmpeg(
      ...['-f', 'lavfi', '-i', 'color=blue:size=64x64', '-frames:v', '1'],
      file('cover.png'),
    );
    await ffmpeg(
      ...['-i', file('window.mp4'), '-i', file('cover.png')],
      ...['-map', '0', '-map', '1', '-c', 'copy'],
      ...['-disposition:v:1', 'attached_pic', file('cover.mp4')],
    );
  }, 120000);

  afterAll(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  describe('probe', () => {
    it('should read the metadata of an MP4', async () => {
      const metadata = await service.probe(file('valid.mp4'));

      expect(metadata).toMatchObject({
        width: 160,
        height: 90,
        videoCodec: 'h264',
        audioCodec: 'aac',
        container: 'mov,mp4,m4a,3gp,3g2,mj2',
      });
      expect(metadata.duration).toBeCloseTo(2, 1);
      expect(() => service.assertSupportedFormat(metadata)).not.toThrow();
    });

    it('should read the metadata of a WebM', async () => {
      const metadata = await service.probe(file('valid.webm'));

      expect(metadata).toMatchObject({
        width: 160,
        height: 90,
        videoCodec: 'vp9',
        audioCodec: 'opus',
        container: 'matroska,webm',
      });
      expect(metadata.duration).toBeCloseTo(2, 1);
      expect(() => service.assertSupportedFormat(metadata)).not.toThrow();
    });

    it('should report a null audio codec for a video without audio', async () => {
      await expect(service.probe(file('silent.mp4'))).resolves.toMatchObject({
        audioCodec: null,
      });
      await expect(probeAndAssert('silent.mp4')).resolves.toBeUndefined();
    });

    it('should measure the duration of a WebM that has none in the header', async () => {
      const { stdout } = await exec('ffprobe', [
        ...['-v', 'error', '-show_entries', 'format=duration'],
        ...['-of', 'csv=p=0', file('live.webm')],
      ]);
      expect(stdout.trim()).toBe('N/A');

      const metadata = await service.probe(file('live.webm'));

      expect(metadata.duration).toBeCloseTo(2, 1);
    });

    it('should report the displayed size of a rotated video', async () => {
      await expect(service.probe(file('rotated.mp4'))).resolves.toMatchObject({
        width: 90,
        height: 160,
      });
    });
  });

  describe('accepted and refused files', () => {
    it.each(['quicktime.mov'])('should accept %s as MP4', async (name) => {
      await expect(probeAndAssert(name)).resolves.toBeUndefined();
    });

    it.each(['mpeg4.mp4', 'mp3.mp4', 'h264.mkv', 'h264.avi', 'image.png'])(
      'should classify %s as UNSUPPORTED_MEDIA_FORMAT',
      async (name) => {
        await expect(probeAndAssert(name)).rejects.toBeInstanceOf(
          UnsupportedMediaFormatError,
        );
      },
    );

    it.each(['text.mp4', 'truncated.mp4', 'audio.mp4'])(
      'should classify %s as INVALID_MEDIA',
      async (name) => {
        await expect(service.probe(file(name))).rejects.toBeInstanceOf(
          InvalidMediaError,
        );
      },
    );

    it('should be transient when the file is not on disk', async () => {
      await expect(service.probe(file('missing.mp4'))).rejects.toBeInstanceOf(
        TransientMediaError,
      );
    });

    it('should not open network addresses listed inside the file', async () => {
      let requests = 0;
      const server = createServer((_req, res) => {
        requests++;
        res.end();
      });
      await new Promise<void>((resolve) => server.listen(0, resolve));
      const { port } = server.address() as AddressInfo;
      await writeFile(
        file('playlist.mp4'),
        `#EXTM3U\n#EXT-X-TARGETDURATION:2\n#EXTINF:2,\nhttp://127.0.0.1:${port}/a.ts\n#EXT-X-ENDLIST\n`,
      );

      await expect(probeAndAssert('playlist.mp4')).rejects.toThrow();

      await new Promise((resolve) => server.close(resolve));
      expect(requests).toBe(0);
    });
  });

  describe('generateThumbnail', () => {
    it.each(['valid.mp4', 'valid.webm', 'live.webm'])(
      'should write a JPEG for %s',
      async (name) => {
        await thumbnailOf(name, `${name}.jpg`);

        await expectJpeg(`${name}.jpg`);
      },
    );

    it('should write a JPEG for a video with a single frame', async () => {
      await thumbnailOf('one.mp4', 'one.jpg');

      await expectJpeg('one.jpg');
    });

    it('should take the frame between 10% and 90% of the video', async () => {
      await thumbnailOf('window.mp4', 'window.jpg');

      const [red, green, blue] = await averageColor('window.jpg');
      expect(red).toBeGreaterThan(200);
      expect(green).toBeLessThan(50);
      expect(blue).toBeLessThan(50);
    });

    it('should take the central frame when the window has no keyframe', async () => {
      const { stdout } = await exec('ffprobe', [
        ...['-v', 'error', '-select_streams', 'v', '-skip_frame', 'nokey'],
        ...['-show_entries', 'frame=pts_time', '-of', 'csv=p=0'],
        file('one-keyframe.mp4'),
      ]);
      expect(stdout.trim().split('\n').map(parseFloat)).toEqual([0]);

      await thumbnailOf('one-keyframe.mp4', 'one-keyframe.jpg');

      const [red, green] = await averageColor('one-keyframe.jpg');
      expect(red).toBeGreaterThan(200);
      expect(green).toBeLessThan(50);
    });

    it('should leave the cover art out of the thumbnail', async () => {
      await thumbnailOf('cover.mp4', 'cover.jpg');

      await expect(service.probe(file('cover.jpg'))).resolves.toMatchObject({
        width: 160,
        height: 90,
      });
      const [red, green] = await averageColor('cover.jpg');
      expect(red).toBeGreaterThan(200);
      expect(green).toBeLessThan(50);
    });

    it('should keep the orientation of a rotated video', async () => {
      await thumbnailOf('rotated.mp4', 'rotated.jpg');

      await expect(service.probe(file('rotated.jpg'))).resolves.toMatchObject({
        width: 90,
        height: 160,
      });
    });

    it('should classify an unreadable input as INVALID_MEDIA', async () => {
      await expect(
        service.generateThumbnail(file('text.mp4'), file('text.jpg'), 2),
      ).rejects.toBeInstanceOf(InvalidMediaError);
    });

    it('should be transient when the output cannot be written', async () => {
      await expect(
        service.generateThumbnail(
          file('valid.mp4'),
          file('no-such-dir/out.jpg'),
          2,
        ),
      ).rejects.toBeInstanceOf(TransientMediaError);
    });
  });
});

describe('MediaService (integration, hung processes)', () => {
  let dir: string;
  let fifo: string;
  const service = new MediaService();

  beforeAll(async () => {
    dir = await mkdtemp(join(tmpdir(), 'media-timeout-'));
    // Nobody writes to the pipe, so opening it blocks forever.
    fifo = join(dir, 'hung');
    await promisify(execFile)('mkfifo', [fifo]);
  });

  afterEach(() => jest.restoreAllMocks());

  afterAll(async () => {
    await rm(dir, { recursive: true, force: true });
  });

  const processesReadingTheFifo = async () => {
    const { stdout } = await promisify(execFile)('ps', ['-eo', 'args']);
    return stdout.split('\n').filter((line) => line.includes(fifo));
  };

  it.each([
    ['ffprobe', () => service.probe(fifo)],
    [
      'ffmpeg',
      () => service.generateThumbnail(fifo, join(dir, 'thumbnail.jpg'), 2),
    ],
  ] as const)(
    'should kill a hung %s and report a transient failure',
    async (binary, run) => {
      jest.replaceProperty(MEDIA_PROCESS_TIMEOUT_MS, binary, 500);

      const failure = run();

      await expect(failure).rejects.toThrow(TransientMediaError);
      await expect(failure).rejects.toThrow('signal=SIGKILL');
      expect(await processesReadingTheFifo()).toEqual([]);
    },
  );
});
