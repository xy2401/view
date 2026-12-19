import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHlsSessions } from './hls.mjs'

const root = 'https://media.example/main.M3U8?token=a%2Bb'
function request(id, path, url, headers) {
  const route = new URL('view-hls://' + id + '/' + path)
  route.searchParams.set('url', url)
  return new Request(route, { headers })
}

test('playlist grants are limited to declared resources, do not send credentials and can be revoked', async () => {
  const calls = []
  const child = 'https://media.example/sub/list.m3u8'
  const key = 'https://media.example/key?sig=b%2Bc'
  const part = 'https://media.example/sub/1.ts'
  const sessions = createHlsSessions(async (url, options) => {
    calls.push(url)
    assert.equal(options.credentials, 'omit')
    assert.equal(options.redirect, 'manual')
    if (url === root) return new Response('#EXTM3U\nsub/list.m3u8\nhttps://other.example/track\n')
    if (url === child) return new Response('#EXTM3U\n#EXT-X-KEY:METHOD=AES-128,URI="../key?sig=b%2Bc"\n1.ts')
    if (url === key) return new Response('test key')
    assert.deepEqual(options.headers, { Range: 'bytes=0-3' })
    return new Response('data', { status: 206, headers: { 'Content-Range': 'bytes 0-3/10' } })
  })
  for (const bad of ['file:///tmp/test.m3u8', 'https://user:pass@media.example/a.m3u8', 'https://a.example/file'])
    assert.throws(() => sessions.open(bad))
  const id = sessions.open(root)
  const load = (path, url, headers) => sessions.handle(request(id, path, url, headers))
  assert.equal((await load('playlist', child)).status, 403)
  assert.equal((await load('playlist', root)).status, 200)
  assert.equal((await load('playlist', 'https://other.example/track')).status, 403)
  assert.equal((await load('playlist', child)).headers.get('X-Playlist-URL'), child)
  assert.equal((await load('part', key)).status, 200)
  assert.equal((await load('part', part + '?other')).status, 403)
  assert.equal((await load('part', part, { Range: 'bytes=1-2,4-5' })).status, 416)
  const res = await load('part', part, { Range: 'bytes=0-3', Cookie: 'blocked' })
  assert.equal(res.status, 206)
  assert.equal(res.headers.get('Content-Range'), 'bytes 0-3/10')
  assert.equal(await res.text(), 'data')
  sessions.close(id)
  assert.equal((await load('part', part)).status, 403)
  assert.deepEqual(calls, [root, child, key, part])
})

test('redirects resolve relative segments at the new path and cannot grant access to other hosts', async () => {
  const sessions = createHlsSessions(async (url) => {
    if (url === root) return Response.redirect('https://media.example/live/list.m3u8')
    if (url.endsWith('/list.m3u8')) return new Response('#EXTM3U\npart.ts')
    return Response.redirect('https://other.example/file')
  })
  const id = sessions.open(root)
  const res = await sessions.handle(request(id, 'playlist', root))
  assert.equal(res.headers.get('X-Playlist-URL'), 'https://media.example/live/list.m3u8')
  assert.equal((await sessions.handle(request(id, 'part', 'https://media.example/part.ts'))).status, 403)
  assert.equal((await sessions.handle(request(id, 'part', 'https://media.example/live/part.ts'))).status, 502)
  sessions.clear()
  assert.equal((await sessions.handle(request(id, 'playlist', root))).status, 403)
})
