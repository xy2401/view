import type { Entry } from './types'
import { pickedFile } from './browserFiles'
import { readMediaMetadata } from './fileDetails'
import { mediaTags, type MediaTags } from '../../../desktop/src/sharing/media-tags.mjs'

export type AudioInfo = MediaTags & {
  duration?: number
  image?: Blob
}

const images = new WeakMap<Entry[], Map<string, Entry>>()
const stem = (name: string) => name.replace(/\.[^.]+$/, '').normalize().toLowerCase()

// Only use images in the same directory listing. Do not guess paths outside
// the user's selection or probe multiple URLs for every track.
export function audioCovers(name: string, siblings: Entry[]) {
  let index = images.get(siblings)
  if (!index) {
    index = new Map()
    for (const item of siblings) {
      if (item.directory || !/\.(?:jpe?g|png|webp|avif|bmp|gif)$/i.test(item.name)) continue
      const key = stem(item.name)
      if (!index.has(key)) index.set(key, item)
    }
    images.set(siblings, index)
  }
  const keys = new Set([stem(name), 'cover', 'folder', 'album'])
  return Array.from(keys, (key) => key ? index.get(key) : undefined)
    .filter((item): item is Entry => !!item)
}

function label(value: unknown) {
  return typeof value === 'string' ? value.trim().slice(0, 180) : ''
}

async function readThumbnail(url: URL, signal: AbortSignal): Promise<AudioInfo> {
  const response = await fetch(url, { signal })
  if (!response.ok) throw new Error('封面不可用')
  const tags = response.headers.get('X-Audio-Tags')
  const info = tags ? JSON.parse(decodeURIComponent(tags)) : {}
  return {
    ...info,
    title: label(info?.title),
    artist: label(info?.artist),
    album: label(info?.album),
    duration: Number(response.headers.get('X-Audio-Duration')) || undefined,
    image: response.status === 204 ? undefined : await response.blob(),
  }
}

const maxBytes = 24 * 1024 * 1024
const limits = { maxMemoryAllocation: maxBytes, maxMetadataEntries: 4096 }

async function parseOriginal(entry: Entry, signal: AbortSignal) {
  // Store members support seeking to tags at either end, including M4A artwork.
  if (entry.archiveStored) return readMediaMetadata(entry, signal, false)
  const { parseBlob, parseWebStream } = await import('music-metadata')
  signal.throwIfAborted()
  const file = pickedFile(entry.url)
  if (file) return parseBlob(file, limits)
  // A plain remote directory has no thumbnail service. Read only a bounded
  // range and stop the request as soon as the tags have been found.
  const controller = new AbortController()
  try {
    const response = await fetch(entry.url, {
      signal: AbortSignal.any([signal, controller.signal]),
      headers: { Range: 'bytes=0-' + (maxBytes - 1) },
      credentials: entry.isolated ? 'omit' : 'same-origin',
      referrerPolicy: 'no-referrer',
    })
    if (response.status !== 206 || !response.body) return
    return await parseWebStream(response.body, { path: entry.name, size: entry.size }, {
      ...limits, skipPostHeaders: true,
    })
  } finally {
    controller.abort()
  }
}

async function shrink(image: Blob) {
  const bitmap = await createImageBitmap(image)
  try {
    const scale = Math.min(1, 320 / Math.max(bitmap.width, bitmap.height))
    const canvas = new OffscreenCanvas(
      Math.max(1, Math.round(bitmap.width * scale)), Math.max(1, Math.round(bitmap.height * scale)),
    )
    canvas.getContext('2d')!.drawImage(bitmap, 0, 0, canvas.width, canvas.height)
    return await canvas.convertToBlob({ type: 'image/webp', quality: 0.82 })
  } finally {
    bitmap.close()
  }
}

export async function readAudio(entry: Entry, signal: AbortSignal, thumbnail?: URL): Promise<AudioInfo> {
  if (entry.thumbnailUrl) {
    const url = thumbnail ?? new URL(entry.thumbnailUrl)
    if (!thumbnail) url.searchParams.set('preview', '1280')
    return readThumbnail(url, signal)
  }
  // Avoid additional background streams for tracks on plain HTTP servers.
  if (thumbnail && !pickedFile(entry.url)) return {}
  const metadata = await parseOriginal(entry, signal)
  if (!metadata || signal.aborted) return {}
  const { common, format } = metadata
  const info: AudioInfo = {
    ...mediaTags(metadata),
    duration: format.duration,
  }
  const { selectCover } = await import('music-metadata')
  const picture = selectCover(common.picture)
  if (picture?.data.length && picture.data.length <= maxBytes &&
    /^image\/(?:jpe?g|png|webp|gif|bmp|avif)$/i.test(picture.format)) {
    const blob = new Blob([new Uint8Array(picture.data)], { type: picture.format })
    info.image = thumbnail ? await shrink(blob).catch(() => undefined) : blob
  }
  return info
}
