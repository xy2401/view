import { randomUUID } from 'node:crypto'
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'

export const thumbnailPolicy = {
  defaults: { format: 'avif', size: 320, quality: 78 },
  defaultCacheLimitMB: 2048,
  cacheLimitsMB: [256, 512, 1024, 2048, 5120, 10240, 0],
  minSize: 64,
  maxSize: 2048,
  minQuality: 40,
  maxQuality: 100,
}

function validate(value) {
  // Older settings only recorded dimensions and quality.
  const { format = thumbnailPolicy.defaults.format, size, quality } = value ?? {}
  if (format !== 'avif' && format !== 'webp') throw new Error('缩略图格式只支持 AVIF 和 WebP。')
  const { minSize, maxSize, minQuality, maxQuality } = thumbnailPolicy
  if (
    !Number.isInteger(size) ||
    size < minSize ||
    size > maxSize ||
    !Number.isInteger(quality) ||
    quality < minQuality ||
    quality > maxQuality
  )
    throw new Error('缩略图分辨率或质量超出范围。')
  const { cacheLimitMB } = value
  if (cacheLimitMB === undefined) return { format, size, quality }
  if (!thumbnailPolicy.cacheLimitsMB.includes(cacheLimitMB)) throw new Error('缩略图缓存上限无效。')
  return { format, size, quality, cacheLimitMB }
}

export async function loadThumbnailSettings(filename) {
  try {
    return validate(JSON.parse(await readFile(filename, 'utf8')))
  } catch (error) {
    if (error.code && error.code !== 'ENOENT') throw error
    return thumbnailPolicy.defaults
  }
}

export async function saveThumbnailSettings(filename, value) {
  const settings = validate(value)
  await mkdir(path.dirname(filename), { recursive: true })
  const temp = filename + '.' + randomUUID() + '.tmp'
  try {
    await writeFile(temp, JSON.stringify(settings), { mode: 0o600, flag: 'wx' })
    await rename(temp, filename)
    return settings
  } finally {
    await rm(temp, { force: true })
  }
}
