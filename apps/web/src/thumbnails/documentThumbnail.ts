import type { DocumentType } from '../../../desktop/src/sharing/document-types.mjs'
import type { Entry } from '../sources/types'
import { MiB, readRange } from '../sources/boundedFile'

async function raster(blob: Blob, edge: number, signal: AbortSignal) {
  signal.throwIfAborted()
  // HTMLImageElement.decode() can wait for a visible compositor on Windows.
  // Bitmap decoding also keeps package resources out of the page's DOM.
  const image = await createImageBitmap(blob)
  try {
    signal.throwIfAborted()
    const { width, height } = image
    if (!width || !height || width * height > 64_000_000) return null
    const scale = Math.min(1, edge / Math.max(width, height))
    const canvas = document.createElement('canvas')
    canvas.width = Math.max(1, Math.round(width * scale))
    canvas.height = Math.max(1, Math.round(height * scale))
    const ctx = canvas.getContext('2d')!
    ctx.imageSmoothingQuality = 'high'
    ctx.drawImage(image, 0, 0, canvas.width, canvas.height)
    return canvas
  } finally {
    image.close()
  }
}

// Photoshop resources precede the layers. Skip the color-mode data and never
// load a multi-gigabyte PSB just to look for its embedded JPEG preview.
async function photoshop(entry: Entry, signal: AbortSignal) {
  if (entry.size && entry.size < 34) return null
  const first = await readRange(entry, 0, 30, signal)
  const header = new DataView(first.bytes.buffer, first.bytes.byteOffset, 30)
  if (header.getUint32(0) !== 0x38425053 || ![1, 2].includes(header.getUint16(4))) return null
  const lengthAt = 30 + header.getUint32(26)
  if (lengthAt + 4 > first.total) return null
  const { bytes: size } = await readRange(entry, lengthAt, 4, signal, first.total)
  const length = new DataView(size.buffer, size.byteOffset, 4).getUint32(0)
  if (!length || lengthAt + 4 + length > first.total) return null
  const { bytes } = await readRange(entry, lengthAt + 4, Math.min(length, 4 * MiB), signal, first.total)
  const data = new DataView(bytes.buffer, bytes.byteOffset, bytes.length)
  for (let p = 0; p + 12 <= bytes.length;) {
    if (data.getUint32(p) !== 0x3842494d) break
    const id = data.getUint16(p + 4)
    p += 6 + ((bytes[p + 6] + 2) & ~1)
    if (p + 4 > bytes.length) break
    const size = data.getUint32(p)
    p += 4
    if (p + size > bytes.length) break
    if ((id === 1036 || id === 1033) && size >= 30 && data.getUint32(p) === 1) {
      const jpeg = data.getUint32(p + 20)
      if (jpeg && jpeg <= size - 28 && data.getUint16(p + 28) === 0xffd8)
        return new Blob([bytes.slice(p + 28, p + 28 + jpeg)], { type: 'image/jpeg' })
    }
    p += size + (size & 1)
  }
  return null
}

export async function documentCanvas(entry: Entry, type: DocumentType, edge: number, signal: AbortSignal, rules?: string) {
  if (!Number.isInteger(edge) || edge < 64 || edge > 2048) throw new Error('缩略图尺寸无效')
  signal.throwIfAborted()
  const decode = (blob: Blob) => raster(blob, edge, signal)
  let canvas: HTMLCanvasElement | null
  if (type === 'pdf') {
    const { pdfCover } = await import('./pdfCover')
    canvas = await pdfCover(entry.url, edge, signal)
  } else if (type === 'raw') {
    const { rawCover } = await import('./raw')
    canvas = await rawCover(entry, edge, signal, decode)
  } else if (type === 'heif') {
    const { heifCover } = await import('./heif')
    canvas = await heifCover(entry, edge, signal)
  } else if (type === 'archiveCover') {
    const { archiveCover } = await import('./archiveCover')
    canvas = await archiveCover(entry, rules, signal, decode)
  } else if (type === 'photoshop') {
    const image = await photoshop(entry, signal)
    canvas = image && await decode(image)
  } else if (type === 'bitmap') {
    if (!entry.size || entry.size > 16 * MiB) return null
    const { bytes } = await readRange(entry, 0, entry.size, signal)
    canvas = await decode(new Blob([bytes as BlobPart]))
  } else {
    const { packageCover } = await import('./packageCover')
    canvas = await packageCover(entry, type, edge, signal, decode)
  }
  signal.throwIfAborted()
  return canvas
}

export async function documentThumbnail(entry: Entry, type: DocumentType, edge: number, signal: AbortSignal, rules?: string) {
  const canvas = await documentCanvas(entry, type, edge, signal, rules)
  if (!canvas) return null
  try {
    return await new Promise<Blob>((resolve, reject) =>
      canvas.toBlob((blob) => blob ? resolve(blob) : reject(new Error('无法绘制缩略图'))))
  } finally {
    canvas.width = canvas.height = 0
  }
}
