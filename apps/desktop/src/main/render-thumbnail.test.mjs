import assert from 'node:assert/strict'
import { mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'
import sharp from 'sharp'
import { renderThumbnail } from './render-thumbnail.mjs'
import { loadThumbnailSettings, saveThumbnailSettings } from './thumbnail-settings.mjs'

test('raster thumbnails honor EXIF orientation, retain alpha and leave small images at their native size', async (t) => {
  const folder = await realpath(await mkdtemp(path.join(tmpdir(), 'view-images-')))
  t.after(() => rm(folder, { recursive: true, force: true }))
  const filename = path.join(folder, '照片.jpg')
  const jpeg = await sharp({ create: { width: 800, height: 400, channels: 3, background: 'navy' } })
    .withMetadata({ orientation: 6 })
    .jpeg()
    .toBuffer()
  await writeFile(filename, jpeg)
  const thumb = await renderThumbnail(filename)
  const metadata = await sharp(thumb.data).metadata()
  assert.deepEqual([thumb.mime, metadata.width, metadata.height], ['image/avif', 160, 320])
  assert.equal(thumb.data.toString('ascii', 4, 12), 'ftypavif')
  assert.equal(metadata.compression, 'av1')
  const custom = await renderThumbnail(filename, { format: 'webp', size: 640, quality: 90 })
  const larger = await sharp(custom.data).metadata()
  assert.deepEqual([custom.mime, larger.format], ['image/webp', 'webp'])
  assert.deepEqual([larger.width, larger.height], [320, 640])
  assert.deepEqual(await readFile(filename), jpeg)

  const png = await sharp({
    create: { width: 16, height: 8, channels: 4, background: '#44884455' },
  })
    .png()
    .toBuffer()
  await writeFile(filename, png)
  for (const format of ['avif', 'webp']) {
    const small = await sharp(
      (await renderThumbnail(filename, { format, size: 320, quality: 78 })).data,
    ).metadata()
    assert.deepEqual([small.width, small.height, small.hasAlpha], [16, 8, true])
  }
  await writeFile(filename, '<svg xmlns="http://www.w3.org/2000/svg" width="20" height="20"/>')
  await assert.rejects(renderThumbnail(filename))
})

test('thumbnail settings migrate to AVIF, persist WebP and reject unsupported values', async (t) => {
  const folder = await mkdtemp(path.join(tmpdir(), 'view-settings-'))
  t.after(() => rm(folder, { recursive: true, force: true }))
  const filename = path.join(folder, 'thumbnails.json')
  const defaults = { format: 'avif', size: 320, quality: 78 }
  assert.deepEqual(await loadThumbnailSettings(filename), defaults)
  await writeFile(filename, JSON.stringify({ size: 768, quality: 88 }))
  assert.deepEqual(await loadThumbnailSettings(filename), {
    format: 'avif',
    size: 768,
    quality: 88,
  })
  const saved = { format: 'webp', size: 768, quality: 88, cacheLimitMB: 512 }
  await saveThumbnailSettings(filename, saved)
  for (const invalid of [
    { format: 'png' },
    { size: 0 },
    { size: 2049 },
    { size: 95.5 },
    { quality: 101 },
    { quality: '80' },
    { cacheLimitMB: -1 },
    { cacheLimitMB: '512' },
  ]) {
    await assert.rejects(saveThumbnailSettings(filename, { ...saved, ...invalid }))
  }
  assert.deepEqual(await loadThumbnailSettings(filename), saved)
  await writeFile(filename, 'invalid')
  assert.deepEqual(await loadThumbnailSettings(filename), defaults)
})
