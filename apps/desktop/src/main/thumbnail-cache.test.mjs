import assert from 'node:assert/strict'
import { access, mkdir, readdir, rm, utimes, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import test from 'node:test'
import { zipSync } from 'fflate'
import sharp from 'sharp'
import { readImageDimensions } from './render-thumbnail.mjs'
import { createThumbnailCache } from './thumbnail-cache.mjs'
import { testDirectory } from '../../../../tests/paths.mjs'

async function fixture(t) {
  const base = await testDirectory('thumb')
  const caches = []
  t.after(async () => {
    for (const cache of caches) cache.close()
    await rm(base, { recursive: true, force: true })
  })
  const directory = path.join(base, 'cache')
  const root = path.join(base, 'photos')
  await mkdir(root)
  async function file(relative) {
    const filename = path.join(root, relative)
    await mkdir(path.dirname(filename), { recursive: true })
    await writeFile(filename, 'source')
    return filename
  }
  function openCache(generate, getSettings, probe) {
    const cache = createThumbnailCache({ directory, generate, getSettings, probe })
    caches.push(cache)
    return cache
  }
  return { directory, root, file, openCache }
}

function image(text) {
  return { data: Buffer.from(text), mime: 'image/jpeg' }
}

test('document covers supply layout dimensions, retain missing artwork and honor file changes', async (t) => {
  const { root, file, openCache } = await fixture(t)
  const pdf = await file('A.PDF')
  const book = await file('B.epub')
  let count = 0
  const cache = openCache(async () => ++count === 2
    ? { data: Buffer.alloc(0), mime: 'application/octet-stream' }
    : { ...image('cover'), width: 215, height: 320 }, undefined, () => assert.fail('wrong raster probe'))
  assert.deepEqual(await cache.cover(root, root), {
    names: ['A.PDF', 'B.epub'], images: 0, videos: 0, documents: 2,
  })
  assert.deepEqual(await cache.dimensions(root, [pdf, book]), [null, null])
  assert.equal(await cache.get(root, pdf, undefined, { warm: true }), 'generated')
  assert.deepEqual(await cache.dimensions(root, [pdf]), [{ width: 215, height: 320 }])
  assert.equal(await cache.get(root, book, undefined, { warm: true }), 'skipped')
  assert.equal((await cache.get(root, book)).data.length, 0)
  assert.equal(cache.info().roots[0].count, 1)
  assert.equal(count, 2)
  await writeFile(book, 'now has artwork')
  assert.equal((await cache.get(root, book)).data.toString(), 'cover')
  assert.equal(count, 3)
})

test('dimensions are independent of encoding, persist by file version and share cache cleanup', async (t) => {
  const { root, file, openCache } = await fixture(t)
  const photo = await file('album/a.jpg')
  const video = await file('clip.mp4')
  let probes = 0,
    renders = 0
  const generate = async () => ({ ...image('frame' + ++renders), width: 320, height: 180 })
  const probe = async () => ({ width: ++probes * 100, height: 120 })
  const first = openCache(generate, undefined, probe)
  assert.deepEqual(
    await first.dimensions(root, [photo, video, null, path.join(root, '..', 'out.jpg')]),
    [{ width: 100, height: 120 }, null, null, null],
  )
  assert.equal(renders, 0)
  await first.get(root, video)
  first.close()
  const second = openCache(generate, () => ({ format: 'webp', size: 128, quality: 75, cacheLimitMB: 2048 }), probe)
  assert.deepEqual(await second.dimensions(root, [photo, video]), [
    { width: 100, height: 120 },
    { width: 320, height: 180 },
  ])
  assert.equal(probes, 1)
  assert.equal(renders, 1)
  await writeFile(photo, 'changed contents')
  assert.deepEqual(await second.dimensions(root, [photo]), [{ width: 200, height: 120 }])
  second.clear()
  assert.deepEqual(await second.dimensions(root, [photo, video]), [
    { width: 300, height: 120 },
    null,
  ])
})

test('Store image dimensions are bounded, auto-oriented and reused only for the same archive version', async (t) => {
  const { root, file, openCache } = await fixture(t)
  const volume = await file('pictures.zip')
  const image = await sharp({ create: { width: 800, height: 400, channels: 3, background: 'navy' } })
    .withMetadata({ orientation: 6 }).jpeg().toBuffer()
  const stored = { file: volume, path: '第 1 卷/1.jpg' }
  const compressed = { file: volume, path: '第 1 卷/2.jpg' }
  await writeFile(volume, zipSync({
    [stored.path]: [Buffer.concat([image, Buffer.alloc(200000)]), { level: 0 }],
    [compressed.path]: image,
  }))
  const probes = []
  const cache = openCache(undefined, undefined, (bytes) => {
    probes.push(bytes.length)
    return readImageDimensions(bytes)
  })
  assert.deepEqual(await cache.dimensions(root, [stored, compressed]), [{ width: 400, height: 800 }, null])
  assert.deepEqual(probes, [65536])
  assert.deepEqual(await cache.dimensions(root, [stored]), [{ width: 400, height: 800 }])
  assert.deepEqual(probes, [65536])
  const replacement = await sharp(image).resize(120, 80).jpeg().toBuffer()
  await writeFile(volume, zipSync({ [stored.path]: replacement }, { level: 0 }))
  assert.deepEqual(await cache.dimensions(root, [stored]), [{ width: 120, height: 80 }])
  assert.deepEqual(probes, [65536, replacement.length])
})

test('clearing a cache while reading headers prevents late writes', async (t) => {
  const { root, file, openCache } = await fixture(t)
  const photo = await file('stale.png')
  const cache = openCache(undefined, undefined, async () => {
    cache.clear()
    return { width: 128, height: 64 }
  })
  assert.deepEqual(await cache.dimensions(root, [photo]), [null])
  assert.equal(cache.info().roots.length, 0)
})

test('creates one SQLite file per requested root and reuses only current thumbnails across restarts', async (t) => {
  const { root, directory, file, openCache } = await fixture(t)
  const first = await file('a/name.jpg')
  const second = await file('b/name.jpg')
  await file('a/unseen.jpg')
  let renders = 0
  const generate = async () => image('render-' + ++renders)
  const cache = openCache(generate)
  await assert.rejects(access(directory), { code: 'ENOENT' })
  assert.equal(await cache.get(root, path.join(root, '..', 'outside')), null)
  await assert.rejects(access(directory), { code: 'ENOENT' })
  assert.deepEqual(await cache.get(root, first), image('render-1'))
  assert.deepEqual(await cache.get(root, second), image('render-2'))
  cache.close()

  const [dbName] = await readdir(directory)
  assert.match(dbName, /^[a-f0-9]{64}\.sqlite$/)
  const db = new DatabaseSync(path.join(directory, dbName), { readOnly: true })
  try {
    assert.deepEqual(
      db
        .prepare('SELECT path FROM thumbnails ORDER BY path')
        .all()
        .map((r) => r.path),
      [path.join('a', 'name.jpg'), path.join('b', 'name.jpg')],
    )
  } finally {
    db.close()
  }
  const restored = openCache(generate)
  assert.deepEqual(await restored.get(root, first), image('render-1'))
  await utimes(first, new Date(1000), new Date(1000))
  assert.deepEqual(await restored.get(root, first), image('render-3'))
  assert.deepEqual(await restored.get(path.dirname(first), first), image('render-4'))
  assert.equal((await readdir(directory)).length, 2)
  assert.deepEqual((await readdir(path.dirname(first))).sort(), ['name.jpg', 'unseen.jpg'])
})

test('switching only the format replaces the current WebP row and reuses the new AVIF on restart', async (t) => {
  const { root, file, openCache, directory } = await fixture(t)
  const source = await file('photo.jpg')
  let format = 'webp'
  const settings = () => ({ format, size: 320, quality: 78, cacheLimitMB: 2048 })
  const renders = []
  const generate = async (_filename, options) => {
    renders.push(options.format)
    return { data: Buffer.from(options.format), mime: 'image/' + options.format }
  }
  const cache = openCache(generate, settings)
  assert.equal((await cache.get(root, source)).mime, 'image/webp')
  const db = new DatabaseSync(path.join(directory, (await readdir(directory))[0]), {
    readOnly: true,
  })
  try {
    assert.match(db.prepare('SELECT stamp FROM thumbnails').get().stamp, /^image:webp-320-78:/)
    format = 'avif'
    assert.equal((await cache.get(root, source)).mime, 'image/avif')
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM thumbnails').get().n, 1)
  } finally {
    db.close()
  }
  cache.close()
  const restored = openCache(generate, settings)
  assert.equal((await restored.get(root, source)).mime, 'image/avif')
  format = 'webp'
  assert.equal((await restored.get(root, source)).mime, 'image/webp')
  assert.deepEqual(renders, ['webp', 'avif', 'webp'])
})

test('resolution and quality refresh individual rows and late decodes cannot replace newer settings', async (t) => {
  const { root, file, openCache } = await fixture(t)
  const source = await file('photo.jpg')
  const entered = Promise.withResolvers()
  const release = Promise.withResolvers()
  let settings = { format: 'avif', size: 320, quality: 78, cacheLimitMB: 2048 }
  const renders = []
  const generate = async (_filename, { size, quality }) => {
    const label = size + '-' + quality
    renders.push(label)
    if (size === 320) {
      entered.resolve()
      await release.promise
    }
    return image(label)
  }
  const cache = openCache(generate, () => settings)
  const slow = cache.get(root, source)
  await entered.promise
  settings = { ...settings, size: 512 }
  assert.deepEqual(await cache.get(root, source), image('512-78'))
  release.resolve()
  await slow
  assert.deepEqual(await cache.get(root, source), image('512-78'))
  settings = { ...settings, quality: 90 }
  assert.deepEqual(await cache.get(root, source), image('512-90'))
  cache.close()
  const restored = openCache(generate, () => settings)
  assert.deepEqual(await restored.get(root, source), image('512-90'))
  assert.deepEqual(renders, ['320-78', '512-78', '512-90'])
})

test('shares generations, bounds active decoders, and drops queued work whose consumer left', async (t) => {
  const { root, file, openCache } = await fixture(t)
  const [a, b, c] = await Promise.all(['a.jpg', 'b.jpg', 'c.jpg'].map(file))
  const running = []
  const entered = [Promise.withResolvers(), Promise.withResolvers()]
  const release = Promise.withResolvers()
  const cache = openCache(async (filename) => {
    running.push(filename)
    entered[running.length - 1]?.resolve()
    await release.promise
    return image(path.basename(filename))
  })
  const first = cache.get(root, a)
  await entered[0].promise
  const duplicate = cache.get(root, a)
  const second = cache.get(root, b)
  await entered[1].promise
  const controller = new AbortController()
  const subscribed = Promise.withResolvers()
  t.mock.method(controller.signal, 'addEventListener', function (...args) {
    subscribed.resolve()
    return AbortSignal.prototype.addEventListener.apply(this, args)
  })
  const canceled = cache.get(root, c, controller.signal)
  await subscribed.promise
  controller.abort()
  assert.equal(await canceled, null)
  assert.deepEqual(running, [a, b])
  release.resolve()
  assert.deepEqual(await Promise.all([first, duplicate, second]), [
    image('a.jpg'),
    image('a.jpg'),
    image('b.jpg'),
  ])
  assert.deepEqual(running, [a, b])
})

test('discards a thumbnail if its source changed during decode and recovers from corrupt cache bytes', async (t) => {
  const { root, directory, file, openCache } = await fixture(t)
  const filename = await file('image.jpg')
  const unstable = openCache(async () => {
    await writeFile(filename, 'replaced during render')
    return image('stale')
  })
  assert.equal(await unstable.get(root, filename), null)
  unstable.close()
  const [name] = await readdir(directory)
  await writeFile(path.join(directory, name), 'invalid SQLite bytes')
  const cache = openCache(async () => image('new'))
  assert.deepEqual(await cache.get(root, filename), image('new'))
  cache.close()
  let calls = 0
  const restored = openCache(async () => {
    calls++
    return null
  })
  assert.deepEqual(await restored.get(root, filename), image('new'))
  assert.equal(calls, 0)
})

test('retiring a nested root removes only its database and prevents late requests from recreating it', async (t) => {
  const { root, directory, file, openCache } = await fixture(t)
  const first = await file('child/first.jpg')
  const second = await file('child/second.jpg')
  const untouched = await file('sibling/untouched.jpg')
  const child = path.dirname(first)
  const entered = Promise.withResolvers()
  const release = Promise.withResolvers()
  const cache = openCache(async (filename) => {
    if (filename === second) {
      entered.resolve()
      await release.promise
    }
    return image(path.basename(filename))
  })
  await cache.get(child, first)
  const [childDatabase] = await readdir(directory)
  await cache.get(path.dirname(untouched), untouched)
  const active = cache.get(child, second)
  await entered.promise
  const checkingStamp = cache.get(child, first)

  cache.discardRoot(child)
  assert.deepEqual(await Promise.all([active, checkingStamp]), [null, null])
  await assert.rejects(access(path.join(directory, childDatabase)), { code: 'ENOENT' })
  assert.equal((await readdir(directory)).length, 1)

  release.resolve()
  assert.deepEqual(await cache.get(root, second), image('second.jpg'))
  assert.equal(await cache.get(child, first), null)
  await assert.rejects(access(path.join(directory, childDatabase)), { code: 'ENOENT' })
  assert.equal((await readdir(directory)).length, 2)
})

test('inspect and clear only selected thumbnail databases, including inactive albums after restart', async (t) => {
  const { root, directory, file, openCache } = await fixture(t)
  const a = await file('a.jpg')
  const b = await file('videos/b.webm')
  const generate = async () => image('thumb')
  const cache = openCache(generate)
  await cache.get(root, a)
  await cache.get(root, a)
  await cache.get(path.dirname(b), b)
  const info = cache.info()
  assert.deepEqual([info.count, info.hits, info.misses, info.writes], [2, 1, 2, 2])
  assert(info.bytes > 0 && info.writeMs >= 0)
  assert.deepEqual(info.roots.map((r) => r.name).sort(), ['photos', 'videos'])
  cache.close()
  const restored = openCache(generate)
  await writeFile(path.join(directory, 'other.sqlite'), 'unrelated')
  const unrelated = path.join(directory, 'f'.repeat(64) + '.sqlite')
  await writeFile(unrelated, 'not a thumbnail database')
  assert.throws(() => restored.clear('../photos/a.jpg'))
  assert.throws(() => restored.clear('f'.repeat(64)))
  const selected = info.roots.find((r) => r.name === 'photos')
  restored.clear(selected.id)
  assert.equal(restored.info().count, 1)
  assert.equal(restored.info().bytes, info.bytes - selected.bytes)
  await restored.get(path.dirname(b), b)
  assert.equal(restored.info().hits, 1)
  await restored.get(root, a)
  assert.equal(restored.info().misses, 1)
  restored.clear()
  assert.equal(restored.info().bytes, 0)
  assert.deepEqual((await readdir(directory)).sort(), [path.basename(unrelated), 'other.sqlite'])
  await Promise.all([access(a), access(b)])
})

test('unmarked SQLite files are never listed, upgraded or cleared as thumbnail caches', async (t) => {
  const { directory, openCache } = await fixture(t)
  await mkdir(directory)
  const filename = path.join(directory, 'b'.repeat(64) + '.sqlite')
  const db = new DatabaseSync(filename)
  db.exec('CREATE TABLE thumbnails (path TEXT PRIMARY KEY, stamp TEXT, mime TEXT, data BLOB)')
  db.close()
  const cache = openCache(async () => image('unused'))
  assert.deepEqual(cache.info().roots, [])
  cache.clear()
  await access(filename)
  const untouched = new DatabaseSync(filename, { readOnly: true })
  try {
    assert.equal(untouched.prepare('PRAGMA table_info(thumbnails)').all().length, 4)
  } finally {
    untouched.close()
  }
})

test('clearing cancels older decodes and in-flight stat calls but permits fresh work on the same file', async (t) => {
  const { root, file, openCache } = await fixture(t)
  const a = await file('a.jpg')
  const started = Promise.withResolvers()
  const finish = Promise.withResolvers()
  let calls = 0
  const cache = openCache(async () => {
    calls++
    if (calls > 1) return image('after')
    started.resolve()
    await finish.promise
    return image('before')
  })
  const first = cache.get(root, a)
  await started.promise
  const checking = cache.get(root, a)
  cache.clear(cache.info().roots[0].id)
  assert.deepEqual(await Promise.all([first, checking]), [null, null])
  assert.equal(cache.info().count, 0)
  assert.deepEqual(await cache.get(root, a), image('after'))
  finish.resolve()
  assert.deepEqual(await cache.get(root, a), image('after'))
  assert.equal(calls, 2)
})

test('disk limit evicts older entries, leaves newer ones and works when lowered after restart', async (t) => {
  const { root, file, openCache } = await fixture(t)
  const paths = await Promise.all(['1.jpg', '2.jpg', '3.jpg'].map(file))
  let limit = 0
  const open = () =>
    openCache(
      async () => image(Buffer.alloc(400 * 1024, 1)),
      () => ({
        format: 'webp',
        size: 320,
        quality: 78,
        cacheLimitMB: limit,
      }),
    )
  const cache = open()
  for (const file of paths) await cache.get(root, file)
  assert(cache.info().bytes > 1024 ** 2)
  cache.close()
  limit = 1
  const restored = open()
  restored.enforceLimit()
  assert(restored.info().bytes <= 1024 ** 2)
  assert.equal(restored.info().count, 2)
  await restored.get(root, paths[2])
  assert.equal(restored.info().hits, 1)
  await restored.get(root, paths[0])
  assert.equal(restored.info().misses, 1)
  assert(restored.info().bytes <= 1024 ** 2)
  assert.equal(restored.info().count, 2)
})

test('separate databases can fill their own limits without evicting other albums', async (t) => {
  const { file, openCache } = await fixture(t)
  const [a, b] = await Promise.all(
    ['a', 'b'].map((name) => Promise.all([1, 2, 3].map((i) => file(name + '/' + i + '.jpg')))),
  )
  const settings = { format: 'webp', size: 320, quality: 78, cacheLimitMB: 1 }
  const cache = openCache(async () => image(Buffer.alloc(400 * 1024, 1)), () => settings)
  const album = (name) => cache.info().roots.find((r) => r.name === name)
  for (const pathName of [b[0], b[1], a[0], a[1]]) await cache.get(path.dirname(pathName), pathName)
  const other = album('b')
  assert.equal(cache.info().count, 4)
  assert(cache.info().bytes > 1024 ** 2)
  cache.enforceLimit()
  assert.equal(cache.info().count, 4)
  await cache.get(path.dirname(a[2]), a[2], undefined, { priority: 3, warm: true })
  assert.equal(album('a').count, 2)
  assert(album('a').bytes <= 1024 ** 2)
  assert.deepEqual(album('b'), other)
  await cache.get(path.dirname(b[0]), b[0])
  await cache.get(path.dirname(a[2]), a[2])
  assert.equal(cache.info().hits, 2)
})

test('album overrides work with unlimited defaults, inactive databases and changes to the default', async (t) => {
  const { file, openCache } = await fixture(t)
  const settings = { format: 'avif', size: 320, quality: 78, cacheLimitMB: 0 }
  const open = () => openCache(async () => image(Buffer.alloc(400 * 1024)), () => settings)
  const cache = open()
  for (const name of ['a', 'b', 'c']) {
    for (const i of [1, 2, 3]) {
      const item = await file(name + '/' + i + '.jpg')
      await cache.get(path.dirname(item), item)
    }
  }
  const ids = Object.fromEntries(cache.info().roots.map((r) => [r.name, r.id]))
  cache.close()
  settings.rootLimitsMB = { [ids.a]: 1, [ids.b]: 0 }
  const restored = open()
  const counts = () => Object.fromEntries(restored.info().roots.map((r) => [r.name, r.count]))
  restored.enforceLimit()
  assert.deepEqual(counts(), { a: 2, b: 3, c: 3 })
  settings.cacheLimitMB = 1
  restored.enforceLimit()
  assert.deepEqual(counts(), { a: 2, b: 3, c: 2 })
  const extra = await file('b/4.jpg')
  await restored.get(path.dirname(extra), extra)
  assert.deepEqual(counts(), { a: 2, b: 4, c: 2 })
  delete settings.rootLimitsMB[ids.b]
  restored.enforceLimit()
  assert.deepEqual(counts(), { a: 2, b: 2, c: 2 })
})

test('a folder cover stores ordered choices and counts and invalidates after changes', async (t) => {
  const { root, directory, file, openCache } = await fixture(t)
  await Promise.all(
    ['10.jpg', '3.png', '2.webp', '7.jpeg', '4.avif', '1.mp4', 'note.txt', 'nested/0.png'].map(
      file,
    ),
  )
  const first = openCache()
  const expected = { names: ['2.webp', '3.png', '4.avif', '7.jpeg'], images: 5, videos: 1 }
  assert.deepEqual(await first.cover(root, root), expected)
  first.close()
  const db = new DatabaseSync(
    path.join(
      directory,
      (await readdir(directory)).find((f) => f.endsWith('.sqlite')),
    ),
    { readOnly: true },
  )
  try {
    assert.deepEqual(JSON.parse(db.prepare('SELECT summary FROM covers').get().summary), expected)
  } finally {
    db.close()
  }
  const second = openCache()
  assert.deepEqual(await second.cover(root, root), expected)
  await file('1.jpg')
  await utimes(root, new Date(), new Date(Date.now() + 2000))
  assert.deepEqual(await second.cover(root, root), {
    names: ['1.jpg', '2.webp', '3.png', '4.avif'],
    images: 6,
    videos: 1,
  })
  assert.equal(await second.cover(root, path.dirname(root)), null)
  assert.equal(await second.cover(root, root, AbortSignal.abort()), null)
})

test('cover preferences search past the first four images and invalidate only the saved choices', async (t) => {
  const { root, file, openCache } = await fixture(t)
  await Promise.all([
    '10.jpg', '1.jpg', '2.jpg', '3.jpg', '4.jpg', 'Cover.PNG', 'P-CoVeR.JPEG',
    '5-back-COVER.png', '封面[1].png', 'cover.mp4',
  ].map(file))
  const cache = openCache()
  let reads = 0
  const readDirectory = () => {
    reads++
    return readdir(root, { withFileTypes: true })
  }
  const cover = (rules) => cache.cover(root, root, undefined, { rules, readDirectory })
  const initial = await cover()
  assert.deepEqual(initial, {
    images: 9, videos: 1, names: ['P-CoVeR.JPEG', 'Cover.PNG', '5-back-COVER.png', '1.jpg'],
  })
  const custom = '封面[1]，*BACK-*.png, 10.jpg'
  assert.deepEqual((await cover(custom)).names, ['封面[1].png', '5-back-COVER.png', '10.jpg', '1.jpg'])
  await cover(custom)
  assert.equal(reads, 2)
  assert.deepEqual((await cover('')).names, ['1.jpg', '2.jpg', '3.jpg', '4.jpg'])
  assert.deepEqual(await cover(), initial)
})

test('preview and visible requests overtake idle jobs without overwriting the disk thumbnail', async (t) => {
  const { root, file, openCache } = await fixture(t)
  const [busy, idle, near, visible] = await Promise.all(
    ['busy.jpg', 'idle.jpg', 'near.jpg', 'visible.jpg'].map(file),
  )
  const started = Promise.withResolvers(),
    release = Promise.withResolvers()
  const order = []
  const cache = openCache(async (filename, settings) => {
    order.push(path.basename(filename) + '-' + settings.size)
    if (filename === busy) {
      started.resolve()
      await release.promise
    }
    return image(String(settings.size))
  })
  cache.setWorkers(1)
  const running = cache.get(root, busy)
  await started.promise
  const { signal } = new AbortController()
  const jobs = [
    cache.get(root, idle, signal, { priority: 3 }),
    cache.get(root, near, signal, { priority: 2 }),
    cache.get(root, visible, signal),
    cache.get(root, visible, signal, { priority: 0, preview: 2048 }),
  ]
  // Each job probes the source asynchronously before it can enter the queue.
  const { getEventListeners } = await import('node:events')
  for (let i = 0; i < 100 && getEventListeners(signal, 'abort').length < 4; i++)
    await new Promise((resolve) => setTimeout(resolve, 5))
  release.resolve()
  const results = await Promise.all([running, ...jobs])
  assert.deepEqual(order, [
    'busy.jpg-320',
    'visible.jpg-2048',
    'visible.jpg-320',
    'near.jpg-320',
    'idle.jpg-320',
  ])
  assert.equal(results.at(-1).data.toString(), '2048')
  assert.equal((await cache.get(root, visible)).data.toString(), '320')
  assert.equal(cache.info().writes, 4)
  assert.equal(cache.info().hits, 1)
})
