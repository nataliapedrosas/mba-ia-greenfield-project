const FALLBACK_NAME = 'video';

// Not allowed in a file name by Windows or POSIX systems.
const INVALID_CHARACTERS = /[\\/:*?"<>|\p{Cc}]/gu;

/**
 * `Content-Disposition` of a download, named after the video title. `filename`
 * is the ASCII fallback; `filename*` carries the UTF-8 name (RFC 8187).
 */
export function buildContentDisposition(
  title: string,
  container: string,
): string {
  const name =
    title.replace(INVALID_CHARACTERS, '').replace(/\s+/g, ' ').trim() ||
    FALLBACK_NAME;
  // The accepted containers are WebM and MP4, as ffprobe names them.
  const extension = container.includes('webm') ? 'webm' : 'mp4';

  return `attachment; filename="${toAscii(name)}.${extension}"; filename*=UTF-8''${encodeExtValue(name)}.${extension}`;
}

/** Drops the accents and replaces every other non-ASCII character with `_`. */
function toAscii(name: string): string {
  return name
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .replace(/[^\x20-\x7e]/gu, '_');
}

/** `encodeURIComponent` leaves `' ( ) *`, which RFC 8187 does not accept. */
function encodeExtValue(value: string): string {
  return encodeURIComponent(value).replace(
    /['()*]/g,
    (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`,
  );
}
