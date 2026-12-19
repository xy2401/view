import { MiB, readRange } from '../sources/boundedFile'
import type { Entry } from '../sources/types'

type Preview = { at: number; size: number; orientation: number }
const limit = 16 * MiB
const view = (bytes: Uint8Array) => new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)

// A TIFF strip may contain lossless JPEG sensor data (SOF3). Check the
// actual frame marker and precision, even when camera metadata comes first.
// An incomplete header can be retried with the rest of the indicated JPEG.
function jpegEdge(bytes: Uint8Array) {
  if (bytes[0] !== 255 || bytes[1] !== 216 || bytes[2] !== 255) return -1
  const d = view(bytes)
  for (let p = 2; p + 4 <= bytes.length;) {
    if (bytes[p] !== 255) return -1
    const marker = bytes[p + 1]
    if (marker === 255) { p++; continue }
    const size = d.getUint16(p + 2)
    if (size < 2 || marker === 0xda || marker === 0xd9) return -1
    if (marker >= 0xc0 && marker <= 0xc3) {
      if (p + 9 > bytes.length) return 0
      const w = d.getUint16(p + 7), h = d.getUint16(p + 5)
      return marker !== 0xc3 && bytes[p + 4] === 8 && w && h && w * h <= 64_000_000 ? Math.max(w, h) : -1
    }
    p += 2 + size
  }
  return 0
}

// A TIFF Orientation tag usually belongs to the outer RAW, not its JPEG.
// Supply it only when the preview has no EXIF of its own. ImageBitmap then
// handles all eight orientations, including mirrored photographs.
function jpeg(bytes: Uint8Array, orientation: number) {
  if (jpegEdge(bytes) <= 0) return null
  const parts: BlobPart[] = [bytes as BlobPart]
  if (orientation >= 2 && orientation <= 8) {
    const d = view(bytes)
    let exif = false
    for (let p = 2; p + 10 <= bytes.length && bytes[p] === 255; ) {
      const marker = bytes[p + 1]
      if (marker === 0xe1 && d.getUint32(p + 4) === 0x45786966) exif = true
      if (marker === 0xda || marker === 0xd9 || d.getUint16(p + 2) < 2) break
      p += 2 + d.getUint16(p + 2)
    }
    if (!exif) {
      parts[0] = new Uint8Array([
        255, 216, 255, 225, 0, 34, 69, 120, 105, 102, 0, 0,
        77, 77, 0, 42, 0, 0, 0, 8, 0, 1, 1, 18, 0, 3, 0, 0, 0, 1, 0, orientation, 0, 0, 0, 0, 0, 0,
      ])
      parts.push(bytes.subarray(2) as BlobPart)
    }
  }
  return new Blob(parts, { type: 'image/jpeg' })
}

// Walk IFD0, IFD1 and SubIFDs. Never follow individual pixel strips, maker
// note pointers or a cyclic directory chain in an untrusted file.
async function tiff(header: DataView, read: (at: number, size: number) => Promise<Uint8Array | null>,
  add: (at: number, size: number, orientation?: number) => void) {
  const le = header.getUint16(0) === 0x4949
  const queue = [header.getUint32(4, le)]
  const seen = new Set<number>()
  let orientation = 1
  while (queue.length && seen.size < 16) {
    const at = queue.shift()!
    if (!at || seen.has(at)) continue
    seen.add(at)
    const count = await read(at, 2)
    if (!count) continue
    const n = view(count).getUint16(0, le)
    if (!n || n > 1024) continue
    const table = await read(at + 2, n * 12 + 4)
    if (!table) continue
    const data = view(table)
    const tags = new Map<number, number>()
    for (let i = 0; i < n; i++) {
      const p = i * 12
      const tag = data.getUint16(p, le)
      const type = data.getUint16(p + 2, le)
      const entries = data.getUint32(p + 4, le)
      const value = data.getUint32(p + 8, le)
      if (tag === 0x14a && (type === 4 || type === 13) && queue.length < 16) {
        if (entries === 1) queue.push(value)
        else if (entries > 1 && entries <= 16) {
          const offsets = await read(value, 4 * entries)
          if (offsets) for (let j = 0; j < entries; j++) queue.push(view(offsets).getUint32(j * 4, le))
        }
      } else if (tag === 0x2e && entries > 4 && (type === 7 || type === 1)) {
        // Panasonic RW2 JpgFromRaw.
        tags.set(0x201, value)
        tags.set(0x202, entries)
      } else if (entries === 1 && (type === 3 || type === 4)) {
        tags.set(tag, type === 3 ? data.getUint16(p + 8, le) : value)
      }
    }
    if (seen.size === 1) orientation = tags.get(0x112) ?? 1
    const direction = tags.get(0x112) ?? orientation
    add(tags.get(0x201) ?? 0, tags.get(0x202) ?? 0, direction)
    add(tags.get(0x111) ?? 0, tags.get(0x117) ?? 0, direction)
    queue.push(data.getUint32(n * 12, le))
  }
  return orientation
}

// Canon CR3 stores PRVW in a UUID box. Skip mdat by its declared length,
// even if the preview is located after many megabytes of sensor data.
async function cr3(total: number, read: (at: number, size: number) => Promise<Uint8Array | null>,
  add: (at: number, size: number) => void) {
  for (let at = 0, count = 0; count < 48 && at + 16 <= total; count++) {
    const bytes = await read(at, Math.min(96, total - at))
    if (!bytes) return
    const d = view(bytes)
    const length = d.getUint32(0) === 1 ? Number(d.getBigUint64(8)) : d.getUint32(0)
    if (length < 8 || at + length > total) return
    if (d.getUint32(4) === 0x75756964) {
      for (let p = 24; p + 20 <= Math.min(length, bytes.length); p++) {
        if (d.getUint32(p) !== 0x50525657) continue
        const size = d.getUint32(p + 16)
        if (p + 20 + size <= length) add(at + p + 20, size)
      }
    }
    at += length
  }
}

// Some cameras use private TIFF tags. Look only in a small prefix and skip
// APP payloads so EXIF thumbnails do not terminate the outer JPEG early.
function embedded(bytes: Uint8Array, orientation: number) {
  const d = view(bytes)
  let start = -1, length = 0
  for (let p = 0; p + 4 <= bytes.length; p++) {
    if (bytes[p] !== 255 || bytes[p + 1] !== 216 || bytes[p + 2] !== 255) continue
    const at = p++
    let frame = false
    for (p++; p + 1 < bytes.length; p++) {
      if (bytes[p] !== 255) continue
      const marker = bytes[p + 1]
      if (marker === 0xd9 || marker === 0xd8) {
        const size = p + 2 - at
        if (marker === 0xd9 && frame && size > length) { start = at; length = size }
        if (marker === 0xd8) p--
        break
      }
      if (marker === 0xff || !marker || (marker >= 0xd0 && marker <= 0xd7)) continue
      if (p + 4 > bytes.length) break
      if (marker === 0xc0 || marker === 0xc1 || marker === 0xc2) frame = true
      const size = d.getUint16(p + 2)
      if (size < 2 || p + 2 + size > bytes.length) break
      p += 1 + size
    }
  }
  return start >= 0 ? jpeg(bytes.subarray(start, start + length), orientation) : null
}

export async function rawCover(entry: Entry, edge: number, signal: AbortSignal,
  decode: (blob: Blob) => Promise<HTMLCanvasElement | null>) {
  if (entry.size !== undefined && entry.size < 16) return null
  const { bytes: head, total } = await readRange(entry, 0, Math.min(entry.size ?? 16, 128 * 1024), signal)
  let budget = 32 * MiB - head.length
  const read = async (at: number, size: number) => {
    if (at < 0 || size <= 0 || at + size > total || size > limit) return null
    if (at + size <= head.length) return head.subarray(at, at + size)
    if (size > budget) return null
    budget -= size
    return (await readRange(entry, at, size, signal, total)).bytes
  }
  const previews: Preview[] = []
  function add(at: number, size: number, orientation = 1) {
    if (at > 0 && size > 4 && size <= limit && at + size <= total)
      previews.push({ at, size, orientation })
  }
  const header = view(head)
  let orientation = 1
  if (header.getUint16(0) === 0x4949 || header.getUint16(0) === 0x4d4d)
    orientation = await tiff(header, read, add)
  else if (header.getUint32(4) === 0x66747970) await cr3(total, read, add)
  else if (header.getUint32(0) === 0x46554a49) {
    const raf = await read(84, 8)
    if (raf) add(view(raf).getUint32(0), view(raf).getUint32(4))
  }
  const candidates = []
  for (const preview of previews) {
    const prefix = await read(preview.at, Math.min(preview.size, 4096))
    if (!prefix) continue
    const length = jpegEdge(prefix)
    if (length < 0) continue
    // Prefer the smallest sufficient preview, then the largest remaining one.
    const group = length >= edge ? 0 : length === 0 ? 1 : 2
    candidates.push({ ...preview, prefix, group, rank: length >= edge ? length : -length })
  }
  candidates.sort((a, b) => a.group - b.group || a.rank - b.rank || a.size - b.size)
  for (const { at, size, orientation, prefix } of candidates.slice(0, 4)) {
    const data = size === prefix.length ? prefix : await read(at, size)
    const image = data && jpeg(data, orientation)
    if (!image) continue
    const canvas = await decode(image).catch(() => null)
    signal.throwIfAborted()
    if (canvas) return canvas
  }
  const bytes = total <= head.length ? head : await read(0, Math.min(total, 4 * MiB))
  const image = bytes && embedded(bytes, orientation)
  return image && decode(image)
}
