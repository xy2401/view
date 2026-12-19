import { constants } from 'node:fs'
import { lstat, open } from 'node:fs/promises'
import { extname } from 'node:path'
import { documentType } from './document-types.mjs'
import { coverRules } from './cover-rules.mjs'

const supported = new Set(['.avif', '.gif', '.jpeg', '.jpg', '.png', '.tif', '.tiff', '.webp'])
const videos = new Set(['.avi', '.flv', '.mpeg', '.mpg', '.wmv', '.m4v', '.mkv', '.mov', '.mp4', '.ogv', '.ts', '.webm'])
const audio = new Set(['.aac', '.flac', '.m4a', '.mp3', '.oga', '.ogg', '.opus', '.wav', '.weba'])

// A .ts name can also be TypeScript. Only inspect plausible packet-aligned
// files during a directory scan; preview probes the bytes independently.
export async function isTsVideo(filename, info) {
  if (!/\.ts$/i.test(filename)) return false
  let file
  try {
    info ??= await lstat(filename)
    if (!info.isFile() || info.size < 188 * 3 || info.size % 188) return false
    file = await open(filename, constants.O_RDONLY | (constants.O_NOFOLLOW || 0) | (constants.O_NONBLOCK || 0))
    const current = await file.stat()
    if (current.dev !== info.dev || current.ino !== info.ino || !current.isFile()) return false
    const header = Buffer.alloc(188 * 3)
    const { bytesRead } = await file.read(header, 0, header.length, 0)
    return bytesRead === header.length &&
      [0, 188, 376].every((i) => header[i] === 0x47 && (header[i + 3] & 0x30) !== 0)
  } catch {
    return false
  } finally {
    await file?.close()
  }
}

export function isVideo(filename) {
  return videos.has(extname(filename).toLowerCase())
}

export function isAudio(filename) {
  return audio.has(extname(filename).toLowerCase())
}

export function isRaster(filename) {
  return supported.has(extname(filename).toLowerCase())
}

export function supportsThumbnail(filename) {
  return isRaster(filename) || isVideo(filename) || isAudio(filename) || !!documentType(filename)
}

export function mediaHeaders(filename, thumb) {
  if (!isAudio(filename))
    return thumb.duration ? { 'X-Video-Duration': String(thumb.duration) } : {}
  return {
    ...(thumb.duration ? { 'X-Audio-Duration': String(thumb.duration) } : {}),
    ...(thumb.tags ? { 'X-Audio-Tags': encodeURIComponent(JSON.stringify(thumb.tags)) } : {}),
  }
}

export function thumbnailOptions(url, filename) {
  const params = new URL(url, 'http://localhost').searchParams
  const edge = Number(params.get('preview'))
  const preview = isAudio(filename)
    ? (edge === 1280 ? edge : 0)
    : [1280, 2048, 3072].includes(edge) && /\.(jpe?g|png)$/i.test(filename) ? edge : 0
  const priority = preview
    ? 0
    : params.get('priority') === 'idle'
      ? 3
      : params.get('priority') === 'near'
        ? 2
        : 1
  if (documentType(filename) === 'archiveCover')
    return { preview, priority, rules: coverRules(params.get('rules')) }
  return { preview, priority }
}
