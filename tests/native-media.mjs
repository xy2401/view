import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { open, readFile, realpath, writeFile, rm } from 'node:fs/promises'
import { basename, dirname, join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { setTimeout as wait } from 'node:timers/promises'
import { zipSync } from 'fflate'
import { silentFlac } from './audio-fixture.mjs'
import { paddedRar, rarFixture } from './cover-fixtures.mjs'
import { testDirectory, fixturePath } from './paths.mjs'

// Exercise the code inside the app when called by the packaged Electron, and
// the staged native binaries under Node for local development.
export async function checkMedia(resources) {
  const main = resources ? join(resources, 'app/src/main') : resolve('apps/desktop/src/main')
  const load = (name) => import(pathToFileURL(join(main, name)))
  const { createMediaService, runtimePath, localDecoder } = await load('native-media.mjs')
  const { openLibrary } = await load('library.mjs')
  const { archiveEntries, archiveResponse, archiveBytes, archiveArtwork, archiveImages, setArchiveBackend } = await load('../sharing/archive-folder.mjs')
  const { encodeVideoFrame, readImageDimensions, encodeThumbnail, renderThumbnail } = await load('render-thumbnail.mjs')
  const { createThumbnailCache } = await load('thumbnail-cache.mjs')
  const addon = runtimePath(!!resources)
  const manifest = JSON.parse(await readFile(join(dirname(addon), 'manifest.json'), 'utf8'))
  assert.equal(manifest.platform, process.platform)
  assert.equal(manifest.arch, process.arch)
  for (const [name, hash] of Object.entries(manifest.files)) {
    const bytes = await readFile(join(dirname(addon), name))
    assert.equal(createHash('sha256').update(bytes).digest('hex'), hash, name)
    assert.doesNotMatch(name, /^(ffmpeg|ffprobe|mpv)(\.exe)?$/i)
  }
  const dir = await testDirectory('native')
  const oldPath = process.env.PATH
  process.env.PATH = ''
  const events = []
  const media = createMediaService(addon, { silent: true, report: (type) => events.push(type) })
  const builds = new Map()
  setArchiveBackend({
    archiveIndex(reader) {
      builds.set(reader.file, (builds.get(reader.file) ?? 0) + 1)
      return media.archiveIndex(reader)
    },
    archiveRead: media.archiveRead,
  })
  let cache
  try {
    if (process.platform === 'win32') {
      // Reproduce the original crash without the pool protecting us. There
      // must be a point with zero workers between each load of the addon.
      assert.equal(process.env.GGML_NO_BACKTRACE, '1')
      for (let i = 0; i < 8; ++i) {
        const worker = localDecoder(addon)
        try {
          await worker.call('version')
        } finally {
          await worker.stop()
        }
        const loaded = process.report.getReport().sharedObjects
        assert.ok(loaded.some((file) => basename(file).toLowerCase() === 'view-media.node'))
      }
    }
    // Inspect the same worker used for playback, including Linux's private host.
    const { version, loaded } = await media.inspect()
    for (const name of ['mpv', 'avcodec', 'avformat', 'avutil', 'swscale', 'archive']) {
      const match = loaded.filter((file) => new RegExp('^(lib)?' + name + '[-.]', 'i').test(basename(file)))
      assert.equal(match.length, 1, 'expected one loaded ' + name + ': ' + match)
      assert.equal(await realpath(dirname(match[0])), await realpath(dirname(addon)))
    }
    const sample = await readFile(fixturePath('sample.png'))
    const sevenZip = await realpath(join(import.meta.dirname, 'native-fixtures/pages.7z'))
    const cover = (filename, rules) => archiveArtwork(filename, rules, undefined, readImageDimensions)
    const base = 'view-file://test/book.7z/'
    const [firstCover, root, quick] = await Promise.all([
      cover(sevenZip),
      archiveEntries({ file: sevenZip, path: '' }, base),
      archiveResponse({ file: sevenZip, path: '' }, new Request(base + '?archive-index=1'), {}),
    ])
    assert.deepEqual(firstCover, { width: 288, height: 162 })
    assert.equal(root[0].name, '漫画')
    const info = await quick.json()
    assert.equal(info.stats.format, '7z')
    assert.equal(info.items.filter((item) => !item.directory).length, 2)
    const pages = await archiveEntries({ file: sevenZip, path: '漫画' }, root[0].url)
    assert.equal(pages.length, 2)
    assert(pages.every((page) => page.archiveMember && page.thumbnailUrl && !page.archiveStored))
    assert.deepEqual(await cover(sevenZip, '001'), { width: 112, height: 63 })
    // Read forward within a solid block and then backwards, including partial reads.
    const jpeg = await readFile(join(import.meta.dirname, 'native-fixtures/preview.jpg'))
    const current = { file: sevenZip, path: '漫画/p-cover.jpeg' }
    const part = await archiveResponse(current,
      new Request(pages.find((p) => p.name === 'p-cover.jpeg').url, { headers: { Range: 'bytes=71-110' } }), {})
    assert.equal(part.status, 206)
    assert.deepEqual(Buffer.from(await part.arrayBuffer()), jpeg.subarray(71, 111))
    assert.deepEqual(await cover(sevenZip, '001'), { width: 112, height: 63 })
    assert.deepEqual(await archiveBytes(current), jpeg)
    assert.equal(builds.get(sevenZip), 1)
    const rar5 = await realpath(join(import.meta.dirname, 'native-fixtures/cover-rar5.rar'))
    const rarIndex = await archiveResponse({ file: rar5, path: '' },
      new Request('view-file://test/cover.rar/?archive-index=1'), {})
    assert.equal((await rarIndex.json()).stats.format, 'RAR 5')
    assert.deepEqual(await archiveBytes({ file: rar5, path: '漫画/封面.jpg' }), jpeg)
    assert.equal(builds.get(rar5), 1)
    const comic = join(dir, '漫画.cbr')
    await writeFile(comic, rarFixture({ 'p-cover.jpeg': Buffer.from('corrupt'), '01.png': sample }))
    assert.deepEqual(await cover(comic), { width: 960, height: 540 })
    await writeFile(comic, rarFixture({ '__MACOSX/cover.jpg': sample, 'readme.txt': sample }))
    assert.equal(await cover(comic), null)
    assert.equal(builds.get(comic), 2)
    const large = join(dir, 'large.rar')
    const sparse = paddedRar({ 'part 1/p-cover.jpeg': jpeg })
    const fd = await open(large, 'w')
    try {
      await fd.write(sparse.first)
      await fd.write(sparse.last, 0, sparse.last.length, sparse.size - sparse.last.length)
    } finally {
      await fd.close()
    }
    const volume = { file: large, path: '' }
    assert.equal((await archiveEntries(volume, 'view-file://test/large.rar/'))[0].size, 320 * 1024 ** 2)
    assert.deepEqual((await archiveImages(volume, true)).names, ['part 1/p-cover.jpeg'])
    assert.deepEqual(await cover(large), { width: 288, height: 162 })
    await assert.rejects(archiveBytes({ ...volume, path: 'pad.bin' }), /单个文件/)
    const page = { ...volume, path: 'part 1/p-cover.jpeg' }
    await assert.rejects(archiveBytes(page, AbortSignal.abort()), { name: 'AbortError' })
    assert.deepEqual(await archiveBytes(page), jpeg)
    assert.equal(builds.get(large), 1)
    console.log('Verified shared RAR/CBR/solid 7z catalogs, 320 MiB archive, partial reads and invalidation.')
    const [size, thumbnail] = await Promise.all([
      readImageDimensions(sample), encodeThumbnail(sample, { size: 128, format: 'webp', quality: 75 }),
      assert.rejects(readImageDimensions(Buffer.from('not an image'))),
    ])
    assert.deepEqual(size, { width: 960, height: 540 })
    assert.equal(thumbnail.mime, 'image/webp')
    assert.deepEqual(await readImageDimensions(thumbnail.data), { width: 128, height: 72 })
    const proxy = await realpath(join(import.meta.dirname, 'native-fixtures/proxy.mov'))
    const prores = await media.capture(proxy, undefined, 320)
    assert.equal(prores.codec, 'prores')
    assert.equal(prores.width, 192)
    const file = await realpath(fixturePath('media/video.mov'))
    const bytes = new Uint8Array(await readFile(file))
    const archive = join(dir, '视频 #1.cbz')
    const member = 'movie.mov'
    const flac = join(dir, '歌曲.flac')
    await writeFile(flac, silentFlac())
    const tags = await renderThumbnail(flac)
    assert(Buffer.isBuffer(tags.data))
    assert.equal(tags.data.length, 0)
    assert.equal(tags.duration, 2)
    await writeFile(archive, zipSync({ 'start.txt': new Uint8Array(600), [member]: bytes, 'song.flac': silentFlac(),
      'deflated.mov': [bytes, { level: 6 }], 'tail.bin': new Uint8Array(800) }, { level: 0 }))
    const library = await openLibrary(join(dir, 'locations.json'))
    const { file: audio } = await library.openFile(flac)
    const { file: local } = await library.openFile(file)
    const { file: proresFile } = await library.openFile(proxy)
    const { file: zip } = await library.openFile(archive)
    const direct = await media.capture(file, undefined, 96)
    assert.equal(direct.width, 96)
    assert.equal(direct.height, 54)
    assert.equal(direct.pixels.byteLength, 96 * 54 * 3)
    assert(direct.duration > 3 && direct.duration < 5)
    const stored = await media.capture(archive, member, 96)
    assert.deepEqual(stored, direct)
    await assert.rejects(media.capture(archive, 'deflated.mov', 96))
    await assert.rejects(media.open(library, 'view-file://ungranted/secret.mov', true))
    await assert.rejects(media.open(library, 'https://example.org/test.mov', true))
    const entries = await archiveEntries({ file: archive, path: '' }, zip.url + '/')
    const movie = entries.find((item) => item.name === member)
    assert(movie.thumbnailUrl)
    let writes = 0
    cache = createThumbnailCache({
      directory: join(dir, 'cache'),
      async generate(filename, settings, path) {
        writes++
        return encodeVideoFrame(await media.capture(filename, path, settings.size), settings)
      },
    })
    for (let i = 0; i < 2; i++) {
      const response = await archiveResponse({ file: archive, path: member }, new Request(movie.thumbnailUrl),
        {}, (file, signal, options) => cache.get(dir, file, signal, options))
      assert.equal(response.status, 200)
      assert.equal(response.headers.get('Content-Type'), 'image/avif')
      assert(Number(response.headers.get('X-Video-Duration')) > 3)
      assert((await response.arrayBuffer()).byteLength)
    }
    assert.equal(writes, 1)
    const song = entries.find((item) => item.name === 'song.flac')
    for (const url of [local.url, movie.url, proresFile.url, audio.url, song.url]) {
      const isAudio = url === audio.url || url === song.url
      const id = await media.open(library, url, true)
      await assert.rejects(media.control(id, 'loadfile', 1))
      await assert.rejects(media.poll(id, 1e6, 1))
      async function until(predicate) {
        for (let i = 0; i < 200; i++) {
          const frame = await media.poll(id, 320, 200)
          if (predicate(frame)) return frame
          await wait(20)
        }
        assert.fail('libmpv did not return the expected frame')
      }
      if (isAudio) {
        await media.control(id, 'pause', 0)
        const frame = await until((frame) => frame.loaded && frame.time > 0.05)
        assert.equal(frame.pixels, undefined)
        assert(Math.abs(frame.duration - 2) < 0.1)
        await media.close(id)
        continue
      }
      const first = await until((frame) => frame.loaded && frame.pixels)
      assert.equal(first.hwdec, 'no', 'silent test sessions must report software decoding')
      if (url === proresFile.url) {
        assert.equal(first.sourceWidth, prores.sourceWidth)
        assert(first.pixels.byteLength > 0)
        await media.close(id)
        continue
      }
      assert.equal(first.sourceWidth, 160)
      assert.equal(first.pixels.byteLength, 160 * 90 * 4)
      await media.control(id, 'speed', 1.5)
      await media.control(id, 'pause', 0)
      await until((frame) => frame.time > 0.1 && frame.pixels)
      await media.control(id, 'pause', 1)
      await media.control(id, 'seek', 2)
      await until((frame) => frame.time >= 1.9)
      await media.close(id)
      await assert.rejects(media.poll(id, 320, 200))
    }
    for (let i = 0; i < 6; i++) {
      const id = await media.open(library, i % 2 ? movie.url : local.url, true)
      await media.close(id)
      assert.equal(media.status().active, 0)
    }
    const status = media.status()
    assert.equal(status.created, 1)
    assert.equal(status.idle, 1)
    assert.ok(status.reused >= 11)
    assert.ok(events.includes('worker-ready'))
    assert.ok(!events.includes('worker-error'))
    assert.equal(events.filter((e) => e === 'play-close').length, 11)
    console.log('Verified native FFmpeg', version, 'and libmpv: ProRes, FLAC, local + Store, capture, cache, play, pause, seek, worker reuse.')
  } finally {
    process.env.PATH = oldPath
    cache?.close()
    setArchiveBackend(undefined)
    await media.dispose()
    assert.equal(media.status().idle, 0)
    await rm(dir, { recursive: true, force: true })
  }
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) await checkMedia()
