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

export async function encodeThumbnail(input, settings) {
  const { format = thumbnailPolicy.defaults.format, size, quality } = settings
  const image = sharp(input, { limitInputPixels: 128_000_000, pages: 1 })
    .autoOrient()
    .resize({ width: size, height: size, fit: 'inside', withoutEnlargement: true })
  if (format === 'webp') {
    return { data: await image.webp({ quality, effort: 3 }).toBuffer(), mime: 'image/webp' }
  }
  // Favor quick generation while scrolling through a new album.
  return { data: await image.avif({ quality, effort: 2 }).toBuffer(), mime: 'image/avif' }
}

export async function renderThumbnail(filename, settings = thumbnailPolicy.defaults) {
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

    // Decode the already-authorized file descriptor, even if the pathname changes during a read.
    const input = await buffer(handle.createReadStream({ autoClose: false, end: info.size - 1 }))
    return encodeThumbnail(input, settings)
  } finally {
    await handle.close()
  }
}
