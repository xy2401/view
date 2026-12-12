import assert from 'node:assert/strict'
import { mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { openLibrary } from './library.mjs'
import { createThumbnailCache } from './thumbnail-cache.mjs'
import { createThumbnailBuilder } from './thumbnail-builder.mjs'
import { rootId } from './thumbnail-storage.mjs'

async function fixture(t) {
  const base = await realpath(await mkdtemp(path.join(tmpdir(), 'view-build-')))
  const album = path.join(base, 'album')
  const cache = path.join(base, 'cache')
  const config = path.join(base, 'locations.json')
  const calls = []
  const settings = { size: 320, quality: 78, format: 'avif', cacheLimitMB: 256 }
  const render = async (filename) => {
    calls.push(path.relative(album, filename))
    if (filename.endsWith('broken.png')) throw new Error('bad image')
    return { data: Buffer.from('image'), mime: 'image/avif', width: 800, height: 600 }
  }
  await mkdir(album)
  const sessions = []
  t.after(async () => {
    for (const { builder, thumbnails } of sessions) {
      builder.stop()
      thumbnails.close()
    }
    await rm(base, { recursive: true, force: true, maxRetries: 3 })
  })
  async function makeFile(name, content = 'source') {
    const filename = path.join(album, name)
    await mkdir(path.dirname(filename), { recursive: true })
    await writeFile(filename, content)
    return filename
  }
  async function open({ generate = render, chooseDirectory, exclude } = {}) {
    const library = await openLibrary(config)
    const thumbnails = createThumbnailCache({
      directory: cache,
      generate,
      getSettings: () => settings,
    })
    const builder = createThumbnailBuilder({ library, thumbnails, chooseDirectory, exclude })
    sessions.push({ builder, thumbnails })
    return { library, thumbnails, builder }
  }
  return { base, cache, album, settings, render, calls, makeFile, open }
}

async function finish(builder, options) {
  const initial = await builder.start(options)
  assert.equal(initial.state, 'running')
  const end = Date.now() + 4000
  while (builder.snapshot().state === 'running' && Date.now() < end) await delay(5)
  const progress = builder.snapshot()
  assert.equal(progress.state, 'complete')
  return progress
}

test('full tree builds reuse the browsing cache, validate versions and skip links and unrelated files', async (t) => {
  const { album, base, calls, makeFile, open, settings } = await fixture(t)
  const cover = await makeFile('cover.JPG')
  const scan = await makeFile('part/one/scan.png')
  await makeFile('part/movie.mp4')
  await makeFile('part/one/readme.txt')
  await makeFile('private/profile.jpg')
  const outside = path.join(base, 'outside')
  await mkdir(outside)
  await writeFile(path.join(outside, 'photo.jpg'), 'unrelated')
  await symlink(
    outside,
    path.join(album, 'link'),
    process.platform === 'win32' ? 'junction' : 'dir',
  )
  const { library, thumbnails, builder } = await open({ exclude: [path.join(album, 'private')] })
  const { url } = await library.select(album)
  const single = await finish(builder, { url, recursive: false })
  assert.equal(single.generated, 1)
  assert.deepEqual(calls, ['cover.JPG'])
  const { id } = thumbnails.info().roots[0]
  const all = await finish(builder, { id, recursive: true })
  assert.equal(all.folders, 3)
  assert.equal(all.generated, 2)
  assert.equal(all.skipped, 1)
  assert.equal(all.total, 3)
  assert.equal(thumbnails.info().count, 3)
  const summary = await thumbnails.cover(album, path.dirname(scan), undefined, () => {
    throw new Error('cover should already be stored')
  })
  assert.deepEqual(summary, { images: 1, videos: 0, names: ['scan.png'] })
  assert.equal(thumbnails.info().hits, 0)
  assert.equal(thumbnails.info().misses, 0)
  assert.equal((await thumbnails.get(album, scan)).mime, 'image/avif')
  assert.equal((await thumbnails.get(album, cover)).mime, 'image/avif')
  assert.deepEqual(await thumbnails.dimensions(album, [scan]), [{ width: 800, height: 600 }])
  assert.equal(thumbnails.info().hits, 2)
  assert.equal((await finish(builder, { id, recursive: true })).skipped, 3)
  assert.equal(calls.length, 3)
  await writeFile(scan, 'changed content')
  assert.equal((await finish(builder, { id, recursive: true })).generated, 1)
  assert.equal(calls.at(-1), path.relative(album, scan))
  settings.quality++
  assert.equal((await finish(builder, { id, recursive: true })).generated, 3)
})

test('an album id alone cannot grant access to a parent of a restored favorite', async (t) => {
  const { album, calls, makeFile, open } = await fixture(t)
  await makeFile('private/photo.jpg')
  await makeFile('allowed/photo.jpg')
  const first = await open()
  const { url } = await first.library.select(album)
  await first.library.setFlag(url + 'allowed/', 'favorite', true)
  let selected
  const { builder, library } = await open({ chooseDirectory: () => selected })
  assert.deepEqual(library.grantedThumbnailRoots(), [])
  const options = { id: rootId(album), recursive: true }
  assert.equal(await builder.start(options), null)
  selected = path.join(album, 'allowed')
  await assert.rejects(builder.start(options), /不匹配/)
  await assert.rejects(builder.start({ url: album, recursive: true }))
  assert.equal(calls.length, 0)
  selected = album
  assert.equal((await finish(builder, options)).generated, 2)
  assert.deepEqual(library.grantedThumbnailRoots(), [album])
})

test('stopping a build drops pending work, preserves completed rows and resumes incrementally', async (t) => {
  const { album, makeFile, open, render } = await fixture(t)
  for (let n = 0; n < 8; n++) await makeFile(n + '.jpg')
  const pending = Promise.withResolvers()
  const release = Promise.withResolvers()
  let n = 0
  const { thumbnails, builder } = await open({
    chooseDirectory: () => album,
    generate: async (file) => {
      if (++n === 2) {
        pending.resolve()
        await release.promise
      }
      return render(file)
    },
  })
  const options = { recursive: true }
  await builder.start(options)
  await pending.promise
  await assert.rejects(builder.start(options), /正在运行/)
  assert.equal(builder.stop().state, 'stopped')
  assert.equal(thumbnails.info().count, 1)
  release.resolve()
  const next = await finish(builder, options)
  assert.equal(next.generated, 7)
  assert.equal(next.skipped, 1)
  assert.equal(thumbnails.info().count, 8)
})

test('bad media and failed cache writes do not count as generated thumbnails', async (t) => {
  const { album, cache, makeFile, open } = await fixture(t)
  await makeFile('broken.png')
  await makeFile('valid.jpg')
  await writeFile(cache, 'not a directory')
  const { builder } = await open({ chooseDirectory: () => album })
  const result = await finish(builder, { recursive: true })
  assert.equal(result.generated, 0)
  assert.equal(result.failed, 2)
})
