import { extname } from 'node:path'

const supported = new Set(['.avif', '.gif', '.jpeg', '.jpg', '.png', '.tif', '.tiff', '.webp'])
const videos = new Set(['.m4v', '.mkv', '.mov', '.mp4', '.ogv', '.webm'])

export function isVideo(filename) {
  return videos.has(extname(filename).toLowerCase())
}

export function supportsThumbnail(filename) {
  return supported.has(extname(filename).toLowerCase()) || isVideo(filename)
}
