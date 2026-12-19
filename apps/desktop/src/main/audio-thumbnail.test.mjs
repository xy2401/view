import assert from 'node:assert/strict'
import { mkdir, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import test from 'node:test'
import sharp from 'sharp'
import { silentFlac, silentOpus } from '../../../../tests/audio-fixture.mjs'
import { testDirectory } from '../../../../tests/paths.mjs'
import { mediaHeaders, thumbnailOptions } from '../sharing/thumbnail-types.mjs'
import { archiveImage } from '../sharing/archive-folder.mjs'
import { renderThumbnail } from './render-thumbnail.mjs'
import { createThumbnailCache } from './thumbnail-cache.mjs'

async function setup(t) {
  const base = await testDirectory('audio')
  const root = join(base, 'album')
  await mkdir(root)
  const cache = createThumbnailCache({ directory: join(base, 'cache'), generate: renderThumbnail })
  t.after(async () => {
    cache.close()
    await rm(base, { recursive: true, force: true, maxRetries: 5 })
  })
  return { cache, root }
}

test('FLAC artwork shares the thumbnail cache and returns UTF-8 tags only for a large preview', async (t) => {
  const { root, cache } = await setup(t)
  const track = join(root, '01.FLAC')
  const png = await sharp({ create: { width: 1500, height: 1500, channels: 3, background: 'navy' } })
    .png().toBuffer()
  await writeFile(track, silentFlac(png))
  const thumbnail = await cache.get(root, track)
  assert.equal((await sharp(thumbnail.data).metadata()).width, 320)
  assert.deepEqual(mediaHeaders(track, thumbnail), { 'X-Audio-Duration': '2' })
  assert.deepEqual(await cache.dimensions(root, [track]), [{ width: 1500, height: 1500 }])
  assert.equal(await cache.get(root, track, undefined, { warm: true }), 'skipped')
  const preview = await cache.get(root, track, undefined, thumbnailOptions('?thumbnail=1&preview=1280', track))
  assert.equal((await sharp(preview.data).metadata()).width, 1280)
  const tags = JSON.parse(decodeURIComponent(mediaHeaders(track, preview)['X-Audio-Tags']))
  assert.deepEqual([tags.title, tags.artist, tags.album], ['Demo', '演奏者', '试音'])
  assert.deepEqual([tags.codec, tags.sampleRate, tags.channels, tags.bits, tags.lossless], ['FLAC', 8000, 1, 16, true])
  assert.equal(cache.info().writes, 1)
  assert.equal(archiveImage('audio.flac'), false)
  assert.deepEqual(await cache.cover(root, root), { images: 0, videos: 0, audio: 1, names: ['01.FLAC'] })
  await writeFile(join(root, 'CoVeR.PNG'), png)
  assert.deepEqual(await cache.cover(root, root), { images: 1, videos: 0, audio: 1, names: ['CoVeR.PNG', '01.FLAC'] })
})

test('Opus previews expose audio and track details without embedded artwork', async (t) => {
  const { root, cache } = await setup(t)
  const track = join(root, 'test.opus')
  await writeFile(track, silentOpus)
  const preview = await cache.get(root, track, undefined, { preview: 1280 })
  assert.equal(preview.data.length, 0)
  const tags = JSON.parse(decodeURIComponent(mediaHeaders(track, preview)['X-Audio-Tags']))
  assert.deepEqual([tags.container, tags.codec, tags.sampleRate, tags.channels], ['Ogg', 'Opus', 48000, 2])
  assert.deepEqual([tags.title, tags.artist, tags.track, tags.year, tags.genre], ['声道测试', '音乐人', '3 / 12', 2026, 'Pop'])
  assert.equal(tags.lossless, false)
  assert(tags.bitrate > 0)
  assert.equal(tags.bits, undefined)
})

test('absent or broken embedded artwork keeps duration and is not reparsed until the track changes', async (t) => {
  const { root, cache } = await setup(t)
  const track = join(root, '02.flac')
  for (const picture of [undefined, Buffer.from('invalid')]) {
    await writeFile(track, silentFlac(picture))
    assert.equal(await cache.get(root, track, undefined, { warm: true }), 'skipped')
    const hit = await cache.get(root, track)
    assert.equal(hit.duration, 2)
    assert.equal(hit.data.length, 0)
    assert.equal(await cache.get(root, track, undefined, { warm: true }), 'skipped')
  }
  assert.equal(cache.info().hits, 2)
  assert.equal(cache.info().writes, 2)
  assert.equal(cache.info().count, 0)
})
