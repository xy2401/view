import type { IAudioMetadata } from 'music-metadata'

export interface MediaTags {
  title?: string
  artist?: string
  album?: string
  albumArtist?: string
  composer?: string
  genre?: string
  year?: number
  track?: string
  disc?: string
  encoder?: string
  container?: string
  codec?: string
  channels?: number
  sampleRate?: number
  bits?: number
  lossless?: boolean
  bitrate?: number
  overallBitrate?: number
  videoCodec?: string
  frameRate?: number
  videoBitrate?: number
  audioTracks?: number
}

export function mediaTags(metadata: IAudioMetadata): MediaTags
