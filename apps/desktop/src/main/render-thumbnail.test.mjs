import assert from 'node:assert/strict'
import { mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'
import sharp from 'sharp'
import { readImageDimensions, renderThumbnail } from './render-thumbnail.mjs'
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
  assert.deepEqual(await readImageDimensions(filename), { width: 400, height: 800 })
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
  assert.deepEqual(await readImageDimensions(filename), { width: 16, height: 8 })
  for (const format of ['avif', 'webp']) {
    const small = await sharp(
      (await renderThumbnail(filename, { format, size: 320, quality: 78 })).data,
    ).metadata()
    assert.deepEqual([small.width, small.height, small.hasAlpha], [16, 8, true])
  }
  await writeFile(filename, '<svg xmlns="http://www.w3.org/2000/svg" width="20" height="20"/>')
  await assert.rejects(renderThumbnail(filename))
  await assert.rejects(readImageDimensions(filename))
})

test('thumbnail settings use current defaults for incomplete data and validate the complete profile', async (t) => {
  const folder = await mkdtemp(path.join(tmpdir(), 'view-settings-'))
  t.after(() => rm(folder, { recursive: true, force: true }))
  const filename = path.join(folder, 'thumbnails.json')
  const defaults = { format: 'avif', size: 320, quality: 78, cacheLimitMB: 2048 }
  assert.deepEqual(await loadThumbnailSettings(filename), defaults)
  await writeFile(filename, JSON.stringify({ size: 768, quality: 88 }))
  assert.deepEqual(await loadThumbnailSettings(filename), defaults)
  const saved = { format: 'webp', size: 768, quality: 88, cacheLimitMB: 512 }
  await saveThumbnailSettings(filename, saved)
  for (const invalid of [
    { format: undefined },
    { format: 'png' },
    { cacheLimitMB: undefined },
    { size: 0 },
    { size: 2049 },
    { size: 95.5 },
    { quality: 101 },
    { quality: '80' },
    { cacheLimitMB: -1 },
    { cacheLimitMB: '512' },
    { rootLimitsMB: null },
    { rootLimitsMB: [] },
    { rootLimitsMB: { '../path': 512 } },
    { rootLimitsMB: { ['a'.repeat(64)]: '512' } },
    { rootLimitsMB: { ['a'.repeat(64)]: 42 } },
  ]) {
    await assert.rejects(saveThumbnailSettings(filename, { ...saved, ...invalid }))
  }
  assert.deepEqual(await loadThumbnailSettings(filename), saved)
  const overrides = { ['a'.repeat(64)]: 0, ['b'.repeat(64)]: 10240 }
  await saveThumbnailSettings(filename, { ...saved, rootLimitsMB: overrides })
  assert.deepEqual((await loadThumbnailSettings(filename)).rootLimitsMB, overrides)
  await saveThumbnailSettings(filename, { ...saved, rootLimitsMB: {} })
  assert.deepEqual(await loadThumbnailSettings(filename), saved)
  await writeFile(filename, 'invalid')
  assert.deepEqual(await loadThumbnailSettings(filename), defaults)
})
