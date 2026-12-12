import assert from 'node:assert/strict'
import { access, mkdir, mkdtemp, readdir, realpath, rm, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import test from 'node:test'
import { createThumbnailCache } from './thumbnail-cache.mjs'

async function fixture(t) {
  const base = await realpath(await mkdtemp(path.join(tmpdir(), 'view-thumb-')))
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
  function openCache(generate, getSettings) {
    const cache = createThumbnailCache({ directory, generate, getSettings })
    caches.push(cache)
    return cache
  }
  return { directory, root, file, openCache }
}

function image(text) {
  return { data: Buffer.from(text), mime: 'image/jpeg' }
}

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

test('switching only the format replaces the old WebP row and reuses the new AVIF on restart', async (t) => {
  const { root, file, openCache, directory } = await fixture(t)
  const source = await file('photo.jpg')
  let format = 'webp'
  const settings = () => ({ format, size: 320, quality: 78 })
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
    assert.match(db.prepare('SELECT stamp FROM thumbnails').get().stamp, /^v1:/)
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
  let settings = { size: 320, quality: 78 }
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
  settings = { size: 512, quality: 78 }
  assert.deepEqual(await cache.get(root, source), image('512-78'))
  release.resolve()
  await slow
  assert.deepEqual(await cache.get(root, source), image('512-78'))
  settings = { size: 512, quality: 90 }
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
