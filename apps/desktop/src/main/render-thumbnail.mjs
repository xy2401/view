import { constants } from 'node:fs'
import { open, realpath, stat } from 'node:fs/promises'
import { buffer } from 'node:stream/consumers'
import sharp from 'sharp'
import { thumbnailPolicy } from './thumbnail-settings.mjs'

// The file extension is only a hint. Enable raster decoders for the actual input bytes.
sharp.block({ operation: ['VipsForeignLoad'] })
sharp.unblock({
  operation: [
    'VipsForeignLoadJpegBuffer',
    'VipsForeignLoadPngBuffer',
    'VipsForeignLoadSpngBuffer',
    'VipsForeignLoadWebpBuffer',
    'VipsForeignLoadNsgifBuffer',
    'VipsForeignLoadTiffBuffer',
    'VipsForeignLoadHeifBuffer',
  ],
})

const inputOptions = { limitInputPixels: 128_000_000, pages: 1 }

async function dimensions(image) {
  const { width, height, pageHeight, orientation } = await image.metadata()
  const h = pageHeight ?? height
  return orientation >= 5 && orientation <= 8 ? { width: h, height: width } : { width, height: h }
}

export async function encodeThumbnail(input, settings) {
  const { format, size, quality } = settings
  const image = sharp(input, inputOptions)
  // Also learn the ratio of video frames and files whose header was incomplete.
  const sizeInfo = await dimensions(image)
  image.autoOrient().resize({ width: size, height: size, fit: 'inside', withoutEnlargement: true })
  if (format === 'webp') {
    return {
      data: await image.webp({ quality, effort: 3 }).toBuffer(),
      mime: 'image/webp',
      ...sizeInfo,
    }
  }
  // Favor quick generation while scrolling through a new album.
  return {
    data: await image.avif({ quality, effort: 2 }).toBuffer(),
    mime: 'image/avif',
    ...sizeInfo,
  }
}

async function withRaster(filename, read) {
  const handle = await open(
    filename,
    constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0),
  )
  try {
    const info = await handle.stat()
    if (!info.isFile() || !info.size || info.size > 128 * 1024 * 1024) return null
    if ((await realpath(filename)) !== filename) return null
    const current = await stat(filename)
    if (info.dev !== current.dev || info.ino !== current.ino) return null

    return await read(handle, info.size)
  } finally {
    await handle.close()
  }
}

export function readImageDimensions(filename) {
  return withRaster(filename, async (handle, size) => {
    // Bound both I/O and memory even when a decoder needs the end of the file.
    const header = Buffer.allocUnsafe(Math.min(size, 64 * 1024))
    const { bytesRead } = await handle.read(header, 0, header.length, 0)
    return dimensions(sharp(header.subarray(0, bytesRead), inputOptions))
  })
}

export function renderThumbnail(filename, settings = thumbnailPolicy.defaults) {
  return withRaster(filename, async (handle, size) => {
    // Decode the already-authorized file descriptor, even if the pathname changes during a read.
    const input = await buffer(handle.createReadStream({ autoClose: false, end: size - 1 }))
    return encodeThumbnail(input, settings)
  })
}
