import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { zipSync } from 'fflate'
import sharp from 'sharp'
import { openLibrary } from './library.mjs'
import { createThumbnailCache } from './thumbnail-cache.mjs'
import { startDesktopSharing } from './sharing-port.mjs'
import { startSharing } from '../sharing/server.mjs'
import { testDirectory } from '../../../../tests/paths.mjs'

test('five saved favorites and seven HTTP shares remain independent after restart', async (t) => {
  const dir = await testDirectory('locations', t)
  const config = path.join(dir, 'locations.json')
  const library = await openLibrary(config)
  for (const name of 'ABCDEFGHIJ') {
    const location = path.join(dir, name)
    await mkdir(location)
    const { url } = await library.select(location)
    if ('ABCDE'.includes(name)) await library.setFlag(url, 'favorite', true)
    if ('CDEFGHI'.includes(name)) await library.setFlag(url, 'shared', true)
  }
  await writeFile(path.join(dir, 'D', 'notes.txt'), 'shared')
  const restored = await openLibrary(config)
  const favorites = Object.fromEntries(
    restored.state().favorites.map(({ name, url }) => [name, url]),
  )
  assert.deepEqual(Object.keys(favorites).sort(), [...'ABCDE'])

  const webRoot = path.join(dir, 'web-dist')
  await mkdir(webRoot)
  const service = await startSharing({
    webRoot,
    getShares: restored.shares,
    accessKey: 'sample-key',
    host: '127.0.0.1',
  })
  t.after(() => service.stop())
  const origin = 'http://127.0.0.1:' + service.port
  const roots = origin + '/files/'
  assert.equal((await fetch(roots)).status, 401)
  const login = await fetch(origin + '/api/session', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ key: 'sample-key' }),
  })
  assert.equal(login.status, 204)
  const headers = { Cookie: login.headers.get('set-cookie').split(';')[0] }
  async function readRoots() {
    const response = await fetch(roots, { headers })
    assert.equal(response.status, 200)
    const links = (await response.text()).matchAll(/<a href="([^"]+)"[^>]*>([A-J])<\/a>/g)
    return Object.fromEntries(Array.from(links, ([, href, name]) => [name, new URL(href, roots)]))
  }
  const links = await readRoots()
  assert.deepEqual(Object.keys(links).sort(), [...'CDEFGHI'])
  const oldFile = new URL('notes.txt', links.D)
  assert.equal(await (await fetch(oldFile, { headers })).text(), 'shared')
  await restored.setFlag(favorites.C, 'favorite', false)
  assert.equal(restored.state().favorites.length, 4)
  assert.deepEqual(await readRoots(), links)
  await restored.setFlag(favorites.D, 'shared', false)
  assert.deepEqual(Object.keys(await readRoots()).sort(), [...'CEFGHI'])
  assert.deepEqual(
    restored
      .state()
      .favorites.map((p) => p.name)
      .sort(),
    [...'ABDE'],
  )
  assert.equal((await fetch(links.D, { headers })).status, 404)
  assert.equal((await fetch(oldFile, { headers: { ...headers, Range: 'bytes=0-2' } })).status, 404)
})

test('Store pages share bounded dimensions and byte ranges only while the grant is current', async (t) => {
  // Release the SQLite file before testDirectory's cleanup on Windows.
  let thumbnails
  t.after(() => thumbnails?.close())
  const dir = await testDirectory('sharing-archive', t)
  const root = path.join(dir, 'photos')
  await mkdir(root)
  const photo = await sharp({ create: { width: 72, height: 123, channels: 3, background: 'red' } })
    .png().toBuffer()
  const leaf = '照片 100%.png'
  const chapter = '卷 #1'
  await writeFile(path.join(root, 'album.zip'), zipSync({
    [chapter + '/' + leaf]: [photo, { level: 0 }],
    [chapter + '/compressed.png']: photo,
  }))
  thumbnails = createThumbnailCache({ directory: path.join(dir, 'cache') })
  let shares = [{ id: 'photos', name: 'Photos', path: root }]
  let revoke = false
  const server = await startSharing({
    host: '127.0.0.1', webRoot: root, accessKey: 'test', getShares: () => shares,
    getThumbnail: async () => null,
    async getDimensions(files, signal) {
      const result = await thumbnails.dimensions(root, files, signal)
      if (revoke) shares = []
      return result
    },
  })
  t.after(() => server.stop())
  const origin = 'http://127.0.0.1:' + server.port
  const login = await fetch(origin + '/api/session', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ key: 'test' }),
  })
  const cookie = login.headers.get('set-cookie').split(';')[0]
  const url = origin + '/files/photos/album.zip/' + encodeURIComponent(chapter) + '/'
  const listing = await (await fetch(url, { headers: { cookie } })).text()
  assert.match(listing, /view-image-dimensions/)
  assert.match(listing, /data-stored="1"/)
  const dimensions = (names) => fetch(url + '?dimensions=1', {
    method: 'POST', headers: { cookie, 'Content-Type': 'application/json' }, body: JSON.stringify(names),
  })
  const encoded = encodeURIComponent(leaf)
  assert.deepEqual(await (await dimensions([encoded, 'compressed.png', 'missing.png'])).json(), [
    { width: 72, height: 123 }, null, null,
  ])
  assert.equal((await dimensions(['..%2Foutside.png'])).status, 400)
  const part = await fetch(url + encoded, { headers: { cookie, Range: 'bytes=12-27' } })
  assert.equal(part.status, 206)
  assert.deepEqual(Buffer.from(await part.arrayBuffer()), photo.subarray(12, 28))
  revoke = true
  assert.equal((await dimensions([encoded])).status, 404)
})

test('desktop sharing reuses a free port, rejects old sessions and falls back when occupied', async (t) => {
  const dir = await testDirectory('port', t)
  const portFile = path.join(dir, 'port')
  const start = (accessKey) =>
    startDesktopSharing(portFile, {
      host: '127.0.0.1',
      webRoot: dir,
      getShares: () => [],
      accessKey,
    })
  const first = await start('one')
  const origin = 'http://127.0.0.1:' + first.port
  const login = await fetch(origin + '/api/session', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ key: 'one' }),
  })
  const Cookie = login.headers.get('set-cookie').split(';')[0]
  await first.stop()
  const second = await start('two')
  t.after(() => second.stop())
  assert.equal(second.port, first.port)
  assert.equal(second.portChanged, false)
  assert.equal((await fetch(origin + '/files/', { headers: { Cookie } })).status, 401)
  const third = await start('three')
  t.after(() => third.stop())
  assert.notEqual(third.port, first.port)
  assert.equal(third.portChanged, true)
})
