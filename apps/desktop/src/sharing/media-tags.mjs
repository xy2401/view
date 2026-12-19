// Keep the preview header bounded, even with long non-ASCII tags. Never include
// artwork, lyrics or arbitrary raw tags in the response.
function label(value, limit = 60) {
  if (typeof value !== 'string') return
  return value.trim().slice(0, limit).replace(/[\uD800-\uDFFF]$/u, '').trim() || undefined
}

function positive(value) {
  return Number.isFinite(value) && value > 0 ? value : undefined
}

function position(number, total) {
  if (positive(number)) return positive(total) ? number + ' / ' + total : String(number)
}

export function mediaTags({ common, format }) {
  const video = format.trackInfo.find((track) => track.video)
  const audio = format.trackInfo.find((track) => track.audio)
  const artist = label(common.artist || common.albumArtist, 120)
  const albumArtist = label(common.albumArtist)
  return {
    title: label(common.title, 160),
    artist,
    album: label(common.album, 120),
    albumArtist: artist !== albumArtist ? albumArtist : undefined,
    composer: label(common.composers?.slice(0, 4).join('、')),
    genre: label(common.genres?.slice(0, 4).join('、')),
    year: positive(common.year),
    track: position(common.trackNumber, common.trackTotal),
    disc: position(common.discNumber, common.discTotal),
    encoder: label(format.tool || common.encodedBy),
    container: label(format.container, 40),
    codec: label(format.codec || audio?.codecName || audio?.codecId, 40),
    channels: positive(format.numberOfChannels ?? audio?.audio.channels),
    sampleRate: positive(format.sampleRate ?? audio?.audio.samplingFrequency),
    bits: format.lossless === false ? undefined : positive(format.bitsPerSample),
    lossless: format.lossless,
    bitrate: positive(format.bitrate ?? audio?.bitrate),
    overallBitrate: positive(format.overallBitrate),
    videoCodec: label(video?.codecName || video?.codecId, 40),
    frameRate: positive(video?.video.frameRate),
    videoBitrate: positive(video?.bitrate),
    audioTracks: format.trackInfo.filter((track) => track.audio).length || undefined,
  }
}
