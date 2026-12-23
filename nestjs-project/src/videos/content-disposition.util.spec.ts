import { buildContentDisposition } from './content-disposition.util';

const MP4 = 'mov,mp4,m4a,3gp,3g2,mj2';
const WEBM = 'matroska,webm';

const header = (ascii: string, encoded: string, extension = 'mp4') =>
  `attachment; filename="${ascii}.${extension}"; filename*=UTF-8''${encoded}.${extension}`;

describe('buildContentDisposition', () => {
  it('should name the file after the title', () => {
    expect(buildContentDisposition('My video', MP4)).toBe(
      header('My video', 'My%20video'),
    );
  });

  it.each([
    [MP4, 'mp4'],
    [WEBM, 'webm'],
  ])('should take the extension from the container %s', (container, ext) => {
    expect(buildContentDisposition('clip', container)).toBe(
      header('clip', 'clip', ext),
    );
  });

  it('should remove characters that are invalid in a file name', () => {
    expect(
      buildContentDisposition('a\\b/c:d*e?f"g<h>i|j\u0000k\u007fl', MP4),
    ).toBe(header('abcdefghijkl', 'abcdefghijkl'));
  });

  it('should not let a line break reach the header', () => {
    expect(buildContentDisposition('a\r\nSet-Cookie: x', MP4)).toBe(
      header('aSet-Cookie x', 'aSet-Cookie%20x'),
    );
  });

  it('should collapse repeated spaces and trim the ends', () => {
    expect(buildContentDisposition('  my   / video  ', MP4)).toBe(
      header('my video', 'my%20video'),
    );
  });

  it.each(['', '   ', '/\\:*?"<>|'])(
    'should fall back to "video" when nothing is left of %j',
    (title) => {
      expect(buildContentDisposition(title, MP4)).toBe(
        header('video', 'video'),
      );
    },
  );

  it('should drop accents from the ASCII name and keep them in UTF-8', () => {
    expect(buildContentDisposition('Ação é única', MP4)).toBe(
      header('Acao e unica', 'A%C3%A7%C3%A3o%20%C3%A9%20%C3%BAnica'),
    );
  });

  it('should replace each other non-ASCII character with one underscore', () => {
    expect(buildContentDisposition('ø 日 🎬', MP4)).toBe(
      header('_ _ _', '%C3%B8%20%E6%97%A5%20%F0%9F%8E%AC'),
    );
  });

  it("should percent-encode ' ( ) in the UTF-8 name, and drop *", () => {
    expect(buildContentDisposition("it's (a) *", MP4)).toBe(
      header("it's (a)", 'it%27s%20%28a%29'),
    );
  });
});
