// Run with the packaged Electron executable in Node mode so module resolution
// and native addons come from the downloadable app on the runner's architecture.
import assert from 'node:assert/strict'
import { access, mkdtemp, realpath, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

assert.ok(process.versions.electron, 'Run this check with the packaged Electron runtime')
const resources = process.resourcesPath
await access(join(resources, 'dist', 'index.html'))
await access(join(resources, 'dist', 'video-frame.html'))
const main = join(resources, 'app', 'src', 'main')
const { openLibrary } = await import(pathToFileURL(join(main, 'library.mjs')))
const { createThumbnailCache } = await import(pathToFileURL(join(main, 'thumbnail-cache.mjs')))
const { renderThumbnail } = await import(pathToFileURL(join(main, 'render-thumbnail.mjs')))
const input = await realpath(
  fileURLToPath(new URL('../../tests/browser/fixtures/magika/magika_test.png', import.meta.url)),
)
const directory = await mkdtemp(join(tmpdir(), 'view-ci-thumbnails-'))
let cache
try {
  cache = createThumbnailCache({ directory, generate: renderThumbnail })
  const library = await openLibrary(join(directory, 'locations.json'))
  const album = await library.select(dirname(input))
  const names = await library.index(album.url)
  assert.ok(names.some(([name, type]) => name === basename(input) && type === 2))
  const [details] = await library.details(album.url, [basename(input)])
  assert.ok(details?.size > 0)
  const cover = await cache.cover(dirname(input), dirname(input))
  assert.ok(cover?.images > 0)
  const sizes = await cache.dimensions(dirname(input), [input])
  assert.deepEqual(sizes, [{ width: 960, height: 540 }], 'Packaged sharp must read image headers')
  assert.equal(cache.info().count, 0, 'Reading dimensions must not render thumbnails')
  const thumbnail = await cache.get(dirname(input), input)
  assert.equal(thumbnail?.mime, 'image/avif', 'Packaged sharp must render the sample')
  assert.equal(thumbnail.data.toString('ascii', 4, 12), 'ftypavif')
  const preview = await cache.get(dirname(input), input, undefined, { preview: 1280, priority: 0 })
  assert.equal(preview?.mime, 'image/webp')
  assert.equal(cache.info().count, 1)
  cache.close()

  cache = createThumbnailCache({ directory, generate: async () => null, probe: async () => null })
  assert.deepEqual(await cache.dimensions(dirname(input), [input]), sizes)
  const restored = await cache.get(dirname(input), input)
  assert.deepEqual(
    restored?.data,
    thumbnail.data,
    'SQLite must retain the thumbnail across cache restarts',
  )
  console.log(
    `Verified packaged Electron ${process.versions.electron} on ${process.platform}-${process.arch}`,
  )
} finally {
  cache?.close()
  await rm(directory, { recursive: true, force: true })
}
