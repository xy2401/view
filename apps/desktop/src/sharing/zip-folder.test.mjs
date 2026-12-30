import assert from 'node:assert/strict'
import { open, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { test } from 'node:test'
import { Uint8ArrayReader, Uint8ArrayWriter, ZipWriter } from '@zip.js/zip.js'
import { zipSync } from 'fflate'
import { testDirectory } from '../../../../tests/paths.mjs'
import { mediaSize, storeMovie } from '../../../../tests/store-fixture.mjs'
import { archiveBytes, archiveCover, archiveDocument, archiveEntries, archiveImage, archiveImageHeader, archiveImages, archiveResponse } from './archive-folder.mjs'

const page = Buffer.alloc(2 * 1024 * 1024 + 25)
for (let i = 0; i < page.length; i++) page[i] = i % 251

async function archive(t, data, path = '照片/001.jpg') {
  const file = join(await testDirectory('zip-reader', t), 'album.cbz')
  await writeFile(file, data)
  return { file, path }
}

function request(location, range, method = 'GET', signal) {
  const headers = range ? { Range: range } : {}
  return archiveResponse(location, new Request('https://view.test/album.cbz/page.jpg', {
    method, headers, signal,
  }), { jpg: 'image/jpeg' })
}

async function trackReads(t, file) {
  const handle = await open(file)
  const read = t.mock.method(Object.getPrototypeOf(handle), 'read')
  await handle.close()
  return {
    bytes: () => read.mock.calls.reduce((n, call) => n + call.arguments[2], 0),
    handles: () => new Set(read.mock.calls.map((call) => call.this)),
    reset: () => read.mock.resetCalls(),
  }
}

test('archive covers skip truncated entries before ranking, keeping counts and member access', async (t) => {
  const location = await archive(t, zipSync({
    'vol/cover.jpg': Buffer.alloc(0),
    'vol/01.png': Buffer.from('broken'),
    'vol/02.webp': Buffer.alloc(3),
    'vol/03.gif': Buffer.alloc(7),
    'vol/04.jpg': page.subarray(0, 256),
  }), 'vol')
  assert.deepEqual(await archiveCover(location, 'cover, 01'), { images: 5, videos: 0, names: ['04.jpg'] })
  assert.deepEqual((await archiveCover({ ...location, path: '' }, '001')).names, ['vol/04.jpg'])
  assert.equal((await archiveEntries(location, '/')).length, 5)
  assert.equal((await archiveBytes({ ...location, path: 'vol/01.png' })).toString(), 'broken')
})

test('an unavailable archive image thumbnail is empty only for an accessible member', async (t) => {
  const location = await archive(t, zipSync({ 'bad.jpg': Buffer.alloc(512), 'note.txt': page.subarray(0, 40) }), '')
  const get = (path, thumbnail, method = 'GET') => archiveResponse({ ...location, path },
    new Request('https://view.test/album.cbz/' + path + '?thumbnail=1', { method }), {}, thumbnail)
  for (const method of ['GET', 'HEAD']) {
    const response = await get('bad.jpg', () => null, method)
    assert.equal(response.status, 204)
    assert.equal(response.body, null)
    assert.equal((await get('missing.jpg', () => null, method)).status, 404)
    assert.equal((await get('bad.jpg', undefined, method)).status, 404)
    assert.equal((await get('note.txt', () => null, method)).status, 404)
  }
})

test('documents inside ZIP use the existing catalog without turning books into comic pages', async (t) => {
  const location = await archive(t, zipSync({
    'paper.pdf': [page, { level: 0 }],
    'novel.epub': page,
    'photo.jpg': page.subarray(0, 40),
    'notes.txt': page.subarray(0, 40),
  }), '')
  const rows = await archiveEntries(location, '/')
  assert.equal(rows.find((e) => e.name === 'paper.pdf').thumbnailUrl, '/paper.pdf?thumbnail=1')
  assert.equal(rows.find((e) => e.name === 'novel.epub').thumbnailUrl, '/novel.epub?thumbnail=1')
  assert.equal(rows.find((e) => e.name === 'notes.txt').thumbnailUrl, undefined)
  assert.equal(archiveImage('paper.pdf'), false)
  assert.deepEqual(await archiveCover(location), { names: ['photo.jpg'], images: 1, videos: 0, documents: 2 })
  assert.deepEqual((await archiveImages(location, true, true)).names, ['novel.epub', 'paper.pdf', 'photo.jpg'])
  const reads = await trackReads(t, location.file)
  const pdf = await archiveDocument({ ...location, path: 'paper.pdf' })
  assert.equal(pdf.size, page.length)
  assert.deepEqual(await pdf.read(65536, 4096), page.subarray(65536, 65536 + 4096))
  assert(reads.bytes() < 8192)
  const epub = await archiveDocument({ ...location, path: 'novel.epub' })
  reads.reset()
  assert.deepEqual(await epub.read(12, 128), page.subarray(12, 140))
  assert.deepEqual(await epub.read(10000, 32), page.subarray(10000, 10032))
  assert.equal(reads.bytes(), 0)
})

test('Store uses validated offsets and reads only requested bytes, including suffixes and HEAD', async (t) => {
  const source = await archive(t, zipSync({
    '照片/001.jpg': [page, { level: 0, extra: { 12345: Uint8Array.of(1, 2, 3, 4) } }],
    '照片/002.jpg': page,
  }))
  const rows = await archiveEntries({ file: source.file, path: '照片' }, '/')
  assert.equal(rows[0].archiveStored, true)
  assert.equal(rows[1].archiveStored, undefined)
  const reads = await trackReads(t, source.file)
  const head = await request(source, null, 'HEAD')
  assert.equal(head.headers.get('content-length'), String(page.length))
  assert.equal(head.body, null)
  const rangeHead = await request(source, 'bytes=10-19', 'HEAD')
  assert.equal(rangeHead.status, 206)
  assert.equal(rangeHead.headers.get('content-length'), '10')
  assert.equal(rangeHead.body, null)
  const invalid = await request(source, 'bytes=' + page.length + '-')
  assert.equal(invalid.status, 416)
  assert.equal(invalid.headers.get('content-range'), 'bytes */' + page.length)
  assert.equal(reads.bytes(), 0)

  const first = await request(source, 'bytes=0-1023')
  assert.equal(first.status, 206)
  assert.deepEqual(Buffer.from(await first.arrayBuffer()), page.subarray(0, 1024))
  assert(reads.bytes() > 1024 && reads.bytes() < 1200, 'only the local header and 1 KiB of payload')
  reads.reset()
  const suffix = await request(source, 'bytes=-77')
  assert.equal(suffix.headers.get('content-length'), '77')
  assert.deepEqual(Buffer.from(await suffix.arrayBuffer()), page.subarray(-77))
  assert.equal(reads.bytes(), 77)
  reads.reset()
  assert.deepEqual(await archiveImageHeader(source), page.subarray(0, 65536))
  assert.equal(await archiveImageHeader({ ...source, path: '照片/002.jpg' }), null)
  assert.equal(reads.bytes(), 65536)
  assert.deepEqual(await archiveBytes(source), page)
})

test('Store handles ZIP64, local extra fields and streaming data descriptors', async (t) => {
  const writer = new ZipWriter(new Uint8ArrayWriter(), { useWebWorkers: false, zip64: true })
  await writer.add('照片/001.jpg', new Uint8ArrayReader(page), { level: 0, dataDescriptor: true, zip64: true })
  const source = await archive(t, await writer.close())
  const part = await request(source, 'bytes=7345-7372')
  assert.deepEqual(Buffer.from(await part.arrayBuffer()), page.subarray(7345, 7373))
  assert.deepEqual(await archiveBytes(source), page)
  assert.deepEqual(Buffer.from(await (await request(source)).arrayBuffer()), page)
  assert.deepEqual(Buffer.from(await (await request(source, 'bytes=17-')).arrayBuffer()), page.subarray(17))
})

test('Store movies above 64 MiB stream on demand, seek directly and close on cancel or abort', async (t) => {
  const file = join(await testDirectory('store-movie', t), 'album.zip')
  const tail = await storeMovie(file)
  const source = { file, path: 'movie.mov' }
  const root = { file, path: '' }
  const [entry] = await archiveEntries(root, '/')
  assert.equal(entry.size, mediaSize)
  assert.equal(entry.archiveStored, true)
  const index = await (await archiveResponse(root,
    new Request('view-file://local/album.zip/?archive-index=1'), {})).json()
  assert.equal(index.modified, entry.modified)
  assert.equal(index.items[0].fileId, entry.fileId)
  assert.equal(index.items[0].stored, true)
  await assert.rejects(archiveBytes(source), /预览上限/)
  const reads = await trackReads(t, file)
  const head = await request(source, null, 'HEAD')
  assert.equal(head.headers.get('content-length'), String(mediaSize))
  assert.equal(head.body, null)
  assert.equal(reads.bytes(), 0)
  const end = await request(source, 'bytes=-' + tail.length)
  assert.deepEqual(Buffer.from(await end.arrayBuffer()), tail)
  assert(reads.bytes() < tail.length + 128)
  reads.reset()
  for (const range of [null, 'bytes=0-', 'bytes=3145728-']) {
    const response = await request(source, range)
    assert.equal(response.status, range ? 206 : 200)
    assert.equal(reads.bytes(), 0)
    const reader = response.body.getReader()
    const { value } = await reader.read()
    assert.equal(value.length, 1024 * 1024)
    assert.equal(reads.bytes(), value.length)
    const [handle] = reads.handles()
    assert.notEqual(handle.fd, -1)
    // Another range can be served while the original request is paused.
    const suffix = await request(source, 'bytes=-20')
    assert.deepEqual(Buffer.from(await suffix.arrayBuffer()), tail.subarray(-20))
    assert.equal(reads.handles().size, 1)
    await reader.cancel()
    assert.equal(reads.bytes(), value.length + 20)
    assert.equal(handle.fd, -1)
    reads.reset()
  }
  const stop = new AbortController()
  const stream = (await request(source, 'bytes=0-', 'GET', stop.signal)).body.getReader()
  await stream.read()
  stop.abort()
  await assert.rejects(stream.read(), { name: 'AbortError' })
  const [handle] = reads.handles()
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(handle.fd, -1)
})

test('Store stops a running stream if its archive changes and keeps Deflate size limits', async (t) => {
  const data = Buffer.from(zipSync({ '001.jpg': [page, { level: 0 }], '002.jpg': page }))
  data.writeUInt32LE(mediaSize, data.lastIndexOf('PK\x01\x02') + 24)
  const source = await archive(t, data, '001.jpg')
  await assert.rejects(request({ ...source, path: '002.jpg' }, 'bytes=0-10'), /预览上限/)
  const reader = (await request(source)).body.getReader()
  await reader.read()
  await writeFile(source.file, 'replacement')
  await assert.rejects(reader.read(), /不完整|已变化/)
})

test('full Store reads verify CRC and reject damaged local headers, even on partial requests', async (t) => {
  const data = Buffer.from(zipSync({ '001.jpg': page }, { level: 0 }))
  const offset = data.indexOf(page)
  assert(offset > 0)
  data[offset + 89] ^= 1
  const source = await archive(t, data, '001.jpg')
  await assert.rejects(archiveBytes(source), /校验/)
  await assert.rejects((await request(source, 'bytes=0-')).arrayBuffer(), /校验/)
  data[0] = 0
  const damaged = await archive(t, data, '001.jpg')
  await assert.rejects(request(damaged, 'bytes=0-8'))
})

test('concurrent Store and Deflate reads use positional I/O, release handles and honor cancellation', async (t) => {
  const source = await archive(t, zipSync({
    '001.jpg': [page, { level: 0 }],
    '002.jpg': page,
  }), '001.jpg')
  const compressed = { ...source, path: '002.jpg' }
  const reads = await trackReads(t, source.file)
  const root = { file: source.file, path: '' }
  await archiveEntries(root, '/')
  assert.equal(reads.handles().size, 1)
  reads.reset()
  const [a, b, c] = await Promise.all([
    request(source, 'bytes=125-128'), request(source, 'bytes=6801-7134'), archiveBytes(compressed),
  ])
  assert.deepEqual(Buffer.from(await a.arrayBuffer()), page.subarray(125, 129))
  assert.deepEqual(Buffer.from(await b.arrayBuffer()), page.subarray(6801, 7135))
  assert.deepEqual(c, page)
  for (const handle of reads.handles()) assert.equal(handle.fd, -1)
  reads.reset()
  await archiveBytes(compressed)
  assert.equal(reads.handles().size, 1, 'all zip.js reads use the same descriptor')
  const signal = AbortSignal.abort()
  await assert.rejects(archiveBytes(source, signal), { name: 'AbortError' })
  await writeFile(source.file, zipSync({ '001.jpg': Buffer.from('new') }, { level: 0 }))
  assert.equal(await (await request(source, 'bytes=-2')).text(), 'ew')
})
