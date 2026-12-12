import { extname } from 'node:path'

const supported = new Set(['.avif', '.gif', '.jpeg', '.jpg', '.png', '.tif', '.tiff', '.webp'])
const videos = new Set(['.m4v', '.mkv', '.mov', '.mp4', '.ogv', '.webm'])

export function isVideo(filename) {
  return videos.has(extname(filename).toLowerCase())
}

export function supportsThumbnail(filename) {
  return supported.has(extname(filename).toLowerCase()) || isVideo(filename)
}

export function thumbnailOptions(url, filename) {
  const params = new URL(url, 'http://localhost').searchParams
  const edge = Number(params.get('preview'))
  const preview = [1280, 2048, 3072].includes(edge) && /\.(jpe?g|png)$/i.test(filename) ? edge : 0
  const priority = preview
    ? 0
    : params.get('priority') === 'idle'
      ? 3
      : params.get('priority') === 'near'
        ? 2
        : 1
  return { preview, priority }
}
