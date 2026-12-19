import { parseBlob, selectCover } from 'music-metadata'
import { mediaTags } from '../sharing/media-tags.mjs'

const MiB = 1024 * 1024

// Slice only the metadata ranges on the already validated descriptor. The MP4
// metadata atom can follow a large audio payload, so a prefix alone is insufficient.
export async function readTags(handle, size, skipCovers = false) {
  let remaining = 40 * MiB
  let reads = 8192
  const source = {
    size,
    type: '',
    slice(start, end) {
      return {
        async arrayBuffer() {
          const length = end - start
          remaining -= length
          if (--reads < 0 || remaining < 0 || start < 0 || end > size)
            throw new Error('音频标签超出读取上限')
          const bytes = new Uint8Array(length)
          let offset = 0
          while (offset < length) {
            const { bytesRead } = await handle.read(bytes, offset, length - offset, start + offset)
            if (!bytesRead) throw new Error('音频文件不完整')
            offset += bytesRead
          }
          return bytes.buffer
        },
      }
    },
  }
  return parseBlob(source, { skipCovers, maxMemoryAllocation: 24 * MiB, maxMetadataEntries: 4096 })
}

export async function audioThumbnail(handle, size, settings, encode) {
  const metadata = await readTags(handle, size).catch(() => null)
  const { common = {}, format = {} } = metadata ?? {}
  const tags = metadata && mediaTags(metadata)
  const duration = Number.isFinite(format.duration) && format.duration > 0 ? format.duration : undefined
  const picture = selectCover(common.picture)
  if (picture?.data?.length && picture.data.length <= 24 * MiB) {
    const art = await encode(picture.data, settings).catch(() => null)
    if (art) return { ...art, duration, tags }
  }
  // Remember tracks without usable embedded artwork. The client chooses a
  // sibling image from the current listing so it keeps its own cache identity.
  return { data: Buffer.alloc(0), mime: 'application/octet-stream', duration, tags }
}
