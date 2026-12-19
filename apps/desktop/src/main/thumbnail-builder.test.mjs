import assert from 'node:assert/strict'
import { mkdir, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import path from 'node:path'
import test from 'node:test'
import { setTimeout as delay } from 'node:timers/promises'
import { openLibrary } from './library.mjs'
import { createThumbnailCache } from './thumbnail-cache.mjs'
import { createThumbnailBuilder } from './thumbnail-builder.mjs'
import { rootId } from './thumbnail-storage.mjs'
import { zipSync, strToU8 } from 'fflate'
import { archiveBytes } from '../sharing/archive-folder.mjs'
import { thumbnailOptions } from '../sharing/thumbnail-types.mjs'
import { archiveCandidates } from '../sharing/cover-rules.mjs'
import { rarFixture } from '../../../../tests/cover-fixtures.mjs'
import { testDirectory } from '../../../../tests/paths.mjs'

async function fixture(t) {
  const base = await testDirectory('build')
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

test('camera and archive covers share the warm cache and only archives depend on name rules', async (t) => {
  const { album, makeFile, open } = await fixture(t)
  const books = ['comic.CBR', 'pages.7z', 'book.rar']
  const photos = ['camera.CR3', 'phone.HEIC', 'negative.DNG', 'photo.heif']
  for (const name of photos) await makeFile(name)
  for (const name of books) await makeFile(name, name.endsWith('.7z')
    ? await readFile(new URL('../../../../tests/native-fixtures/pages.7z', import.meta.url))
    : rarFixture({ 'vol/2.jpg': Buffer.from('page'), 'vol/info.txt': Buffer.from('note') }))
  await makeFile('nested.cbz', zipSync({ '01.arw': strToU8('preview'), 'photo.heic': strToU8('image'),
    'nested.7z': strToU8('skip nested archives') }))
  const { library, thumbnails, builder } = await open({
    async generate(filename, settings) {
      return { data: Buffer.from(settings.coverRules || 'default'), mime: 'image/webp', width: 120, height: 180 }
    },
  })
  const { url } = await library.select(album)
  const warm = (coverRules) => finish(builder, { url, recursive: true, coverRules })
  const summary = await thumbnails.cover(album, album)
  assert.equal(summary.images, 4)
  assert.equal(summary.archives, 3)
  assert(summary.names.every((name) => photos.includes(name)))
  const first = await warm('封面')
  assert.equal(first.unreadable, 0)
  assert.equal(first.generated, 13)
  assert.equal((await warm('封面')).skipped, 13)
  for (const name of books) {
    const progress = await finish(builder, { url: url + name + '/', recursive: true })
    assert.equal(progress.skipped, name.endsWith('.7z') ? 2 : 1)
  }
  const opts = thumbnailOptions('?thumbnail=1&rules=' + encodeURIComponent('封面'), 'pages.7z')
  assert.equal((await thumbnails.get(album, path.join(album, 'pages.7z'), undefined, opts)).data.toString(), '封面')
  assert.equal(thumbnails.info().writes, 13)
  assert.equal((await warm('')).generated, 3)
  assert.equal(thumbnails.info().writes, 16)
  const names = ['__MACOSX/cover.jpg', '10.jpg', '2.jpg', 'comic\\p-cover.jpeg', '封面.png', '._1.png']
  assert.deepEqual(archiveCandidates(names), [3, 2, 1, 4])
  assert.deepEqual(archiveCandidates(names, '封面')[0], 4)
})

test('archive pages share the folder cache and invalidate when a volume is replaced', async (t) => {
  const { album, makeFile, open } = await fixture(t)
  const source = await makeFile('1.cbz', zipSync({
    '1.jpg': strToU8('cover'),
    '2.jpg': strToU8('second'),
    'part/3.jpg': strToU8('third'),
    'info.txt': strToU8('note'),
  }))
  const { builder, library, thumbnails } = await open({
    async generate(file, settings, member) {
      const data = await archiveBytes({ file, path: member })
      return { data, mime: 'image/webp', width: 100, height: 200 }
    },
  })
  const { url } = await library.select(album)
  const cached = () => thumbnails.get(album, source, undefined, { member: '1.jpg', cachedOnly: true })
  assert.equal(await cached(), null)
  assert.equal(thumbnails.info().writes, 0)
  assert.equal((await finish(builder, { url, recursive: false })).total, 0)
  assert.equal((await finish(builder, { url, recursive: true })).generated, 3)
  assert.equal((await cached()).data.toString(), 'cover')
  assert.equal((await finish(builder, { url: url + '1.cbz/', recursive: false })).skipped, 2)
  assert.equal((await finish(builder, { url: url + '1.cbz/part/', recursive: true })).skipped, 1)
  assert.equal(thumbnails.info().count, 3)
  const page = async (member) => (await thumbnails.get(album, source, undefined, { member })).data.toString()
  assert.equal(await page('1.jpg'), 'cover')
  assert.equal(await page('2.jpg'), 'second')
  assert.deepEqual(await thumbnails.dimensions(album, [{ file: source, path: '1.jpg' }]), [
    { width: 100, height: 200 },
  ])
  await writeFile(source, zipSync({ '1.jpg': strToU8('new cover') }))
  assert.equal(await cached(), null)
  assert.equal(await page('1.jpg'), 'new cover')
})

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
  const all = await finish(builder, { id, recursive: true, coverRules: 'scan' })
  assert.equal(all.folders, 3)
  assert.equal(all.generated, 2)
  assert.equal(all.skipped, 1)
  assert.equal(all.total, 3)
  assert.equal(thumbnails.info().count, 3)
  const summary = await thumbnails.cover(album, path.dirname(scan), undefined, {
    rules: 'scan',
    readDirectory() { throw new Error('cover should already be stored') },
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
