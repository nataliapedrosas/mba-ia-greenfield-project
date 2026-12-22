export interface MediaMetadata {
  /** Seconds. */
  duration: number;
  /** As displayed: swapped when the video is rotated by 90 or 270 degrees. */
  width: number;
  height: number;
  videoCodec: string;
  /** `null` when the file has no audio. */
  audioCodec: string | null;
  /** `format_name` of ffprobe, such as `mov,mp4,m4a,3gp,3g2,mj2`. */
  container: string;
}
