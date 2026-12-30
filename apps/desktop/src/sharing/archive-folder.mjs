import { constants } from 'node:fs'
import { open, realpath, stat } from 'node:fs/promises'
import { hash } from 'node:crypto'
import { crc32 } from 'node:zlib'
import { Reader, ZipReader } from '@zip.js/zip.js'
import { archiveJob, wasmBackend } from './archive-backend.mjs'
import { childName } from './directory.mjs'
import { isAudio, isRaster, isVideo, thumbnailOptions, mediaHeaders } from './thumbnail-types.mjs'
import { documentType, isDocument } from './document-types.mjs'
import { byteRange } from './byte-range.mjs'
import { coverCandidates } from './cover-rules.mjs'

const MiB = 1024 * 1024
const streamChunk = MiB
const maxMember = 64 * MiB
const maxEntries = 10000
const order = new Intl.Collator('zh-CN', { numeric: true, sensitivity: 'base' })
// Every desktop and HTTP entry point uses this versioned, in-memory catalog.
// The native backend handles only header enumeration and individual members.
const catalogs = new Map()
let nativeArchives
let readerId = 0
export function setArchiveBackend(service) {
  if (nativeArchives !== service) catalogs.clear()
  nativeArchives = service
}
const memberId = (file, path) => hash('sha256', JSON.stringify([file, path]))

const isZip = (name) => /\.(?:cbz|zip)$/i.test(name)
export const isArchiveFile = (name) => isZip(name) || documentType(name) === 'archiveCover'
export const archiveImage = isRaster
const documentLimit = 16 * MiB
function canRenderDocument(item, name) {
  const type = documentType(name)
  return !!type && type !== 'archiveCover' && item && !item.encrypted &&
    (item.compressionMethod === 0 || (item.uncompressedSize <= documentLimit &&
      (item.ordinal !== undefined || (item.compressionMethod === 8 && item.compressedSize <= documentLimit + MiB))))
}

// Resolve the physical prefix with the caller's normal grant checks. Real folders
// can themselves be named "Series.zip". Never resolve member names on disk.
export async function resolveArchiveLocation(parts, directory, resolve) {
  for (let i = 0; i < parts.length - (directory ? 0 : 1); i++) {
    if (!isArchiveFile(parts[i])) continue
    const file = await resolve(parts.slice(0, i + 1))
    if (!(await stat(file)).isFile()) continue
    const members = parts.slice(i + 1)
    if (!isArchiveFile(file) || !members.every(childName)) throw new Error('压缩包路径无效')
    return { file, path: members.join('/') }
  }
  return null
}

function stamp(info) {
  return [info.dev, info.ino, info.size, info.mtimeNs, info.ctimeNs].join(':')
}

// Concurrent operations on this version share one descriptor. All reads are
// positional. Close it as soon as the last operation settles, even on abort.
class ArchiveFileReader extends Reader {
  #handle
  #users = 0

  constructor(file, info) {
    super()
    this.file = file
    this.id = ++readerId
    this.backend = nativeArchives ?? wasmBackend
    this.info = info
    this.size = Number(info.size)
    this.version = stamp(info)
  }
  async acquire(signal) {
    signal?.throwIfAborted()
    this.#handle ??= open(
      this.file,
      constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0),
    )
    this.#users++
    try {
      const handle = await this.#handle
      if (
        stamp(await handle.stat({ bigint: true })) !== this.version ||
        (await realpath(this.file)) !== this.file
      ) throw new Error('压缩包已变化，请刷新。')
      signal?.throwIfAborted()
    } catch (error) {
      await this.release()
      throw error
    }
  }

  async release() {
    if (--this.#users === 0) {
      const pending = this.#handle
      this.#handle = undefined
      const handle = await pending.catch(() => null)
      await handle?.close()
    }
  }

  async checkCurrent(signal) {
    // Detect replacement at the same path while the old handle is still open.
    if (
      stamp(await stat(this.file, { bigint: true })) !== this.version ||
      (await realpath(this.file)) !== this.file
    ) throw new Error('压缩包已变化，请刷新。')
    signal?.throwIfAborted()
  }

  async withHandle(action, signal) {
    await this.acquire(signal)
    try {
      const value = await action(await this.#handle)
      await this.checkCurrent(signal)
      return value
    } finally {
      await this.release()
    }
  }

  async readAt(offset, size, signal) {
    signal?.throwIfAborted()
    if (!Number.isSafeInteger(offset) || offset < 0 || !Number.isSafeInteger(size) ||
        size < 0 || size > maxMember || offset > this.size - size)
      throw new Error('压缩包数据范围无效')
    const handle = await this.#handle
    const bytes = Buffer.allocUnsafe(size)
    let n = 0
    while (n < size) {
      signal?.throwIfAborted()
      const { bytesRead } = await handle.read(bytes, n, Math.min(size - n, 4 * MiB), offset + n)
      if (!bytesRead) throw new Error('压缩包内容不完整')
      n += bytesRead
    }
    return bytes
  }

  async readUint8Array(offset, length) {
    const size = Math.min(length, this.size - offset)
    if (size > 16 * MiB) throw new Error('压缩包目录过大或数据无效')
    const bytes = await this.readAt(offset, size)
    return new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.length)
  }
}

async function readCatalog(reader, info) {
  const zip = isZip(reader.file) ? new ZipReader(reader, { useWebWorkers: false }) : undefined
  const items = new Map()
  const folders = new Map([['', []]])
  const methods = new Set()
  let unpackedSize = 0
  let count = 0
  try {
    const native = zip ? undefined : await archiveJob(reader.id, () => reader.backend.archiveIndex(reader))
    const members = zip ? zip.getEntriesGenerator() : native.items
    for await (const item of members) {
      if (++count > maxEntries) throw new Error('压缩包内条目超过 10,000 个')
      const name = item.filename.replaceAll('\\', '/').replace(/^(\.\/)+/, '').replace(/\/+$/, '')
      if (item.directory && (name === '.' || !name) && /^\.(?:\/\.)*\/?$/.test(item.filename)) continue
      const parts = name.split('/')
      if (parts.length > 80 || name.length > 4096 || /^[a-z]:/i.test(name) ||
          parts.some((part) => !childName(part) || /[\u0000-\u001f]/.test(part))) throw new Error('压缩包包含不安全的路径')
      // Include hidden members in the byte totals, even if omitted from the browser.
      if (!item.directory) {
        if (!Number.isSafeInteger(item.uncompressedSize) || item.uncompressedSize < 0 ||
            !Number.isSafeInteger(unpackedSize + item.uncompressedSize)) throw new Error('压缩包文件大小无效')
        unpackedSize += item.uncompressedSize
        if (zip) methods.add(item.compressionMethod)
      }
      if (parts.some((part) => part === '__MACOSX' || part.startsWith('._'))) continue
      let parent = ''
      for (const [i, segment] of parts.entries()) {
        const path = parent ? parent + '/' + segment : segment
        const directory = i < parts.length - 1 || item.directory
        if (!items.has(path)) {
          if (items.size >= maxEntries) throw new Error('压缩包内条目超过 10,000 个')
          const entry = { name: segment, path, directory, item: directory ? undefined : item }
          if (directory) folders.set(path, [])
          folders.get(parent).push(entry)
          items.set(path, entry)
        } else if (directory !== items.get(path).directory) {
          throw new Error('压缩包内存在同名文件和文件夹')
        }
        parent = path
      }
    }
    const stats = { size: Number(info.size), unpackedSize,
      ...(zip ? { methods: [...methods] } : { format: native.format }) }
    return { reader, items, folders, stats, modified: info.mtime.toISOString() }
  } catch (error) {
    if (/unsafe filename/i.test(error.message)) throw new Error('压缩包包含不安全的路径')
    if (error.message.startsWith('压缩包')) throw error
    throw new Error('无法打开压缩包，请检查文件格式或完整性。')
  } finally {
    await zip?.close()
  }
}

async function catalog(file) {
  const info = await stat(file, { bigint: true })
  if (!info.isFile() || (await realpath(file)) !== file) throw new Error('压缩包不可用')
  const version = stamp(info)
  const old = catalogs.get(file)
  catalogs.delete(file)
  if (old?.version === version) {
    catalogs.set(file, old)
    return old.promise
  }
  const reader = new ArchiveFileReader(file, info)
  const promise = isZip(file) ? reader.withHandle(() => readCatalog(reader, info)) : readCatalog(reader, info)
  catalogs.set(file, { version, promise })
  promise.catch(() => {
    if (catalogs.get(file)?.promise === promise) catalogs.delete(file)
  })
  if (catalogs.size > 16) catalogs.delete(catalogs.keys().next().value)
  return promise
}

export async function archiveEntries({ file, path }, base, thumbnails = true) {
  const { folders, modified } = await catalog(file)
  const members = folders.get(path)
  if (!members) throw new Error('压缩包内没有此目录')
  return members.map(({ name, path, directory, item }) => {
    const url = base + encodeURIComponent(name) + (directory ? '/' : '')
    return {
      name, directory, url, archiveMember: true, modified,
      archiveStored: item?.compressionMethod === 0 && !item.encrypted || undefined,
      size: item?.uncompressedSize,
      fileId: !directory ? memberId(file, path) : undefined,
      thumbnailUrl: thumbnails && !directory && !item.encrypted &&
        (archiveImage(name) || storedVideo(item, name) || canRenderDocument(item, name)) ? url + '?thumbnail=1' : undefined,
    }
  })
}

// A comic may have a wrapper directory or several chapters. Use the first
// natural page(s) across those chapters without extracting any image here.
export async function archiveImages({ file, path }, recursive, includeMedia = false) {
  return listImages(await catalog(file), path, recursive, includeMedia)
}

function listImages({ items, folders }, path, recursive, includeMedia = false) {
  if (!folders.has(path)) throw new Error('压缩包内没有此目录')
  const prefix = path ? path + '/' : ''
  const names = []
  const documents = []
  let videos = 0
  for (const entry of items.values()) {
    if (entry.directory || !entry.path.startsWith(prefix) || entry.item.encrypted) continue
    if (!recursive && entry.path.includes('/', prefix.length)) continue
    if (isVideo(entry.name)) videos++
    if (canRenderDocument(entry.item, entry.name)) {
      if (includeMedia || !isDocument(entry.name)) names.push(entry.path)
      else documents.push(entry.path)
      continue
    }
    if ((archiveImage(entry.name) && entry.item.uncompressedSize <= maxMember) ||
        (includeMedia && storedVideo(entry.item, entry.name)))
      names.push(entry.path)
  }
  return { names: names.sort(order.compare), videos, documents: documents.sort(order.compare) }
}

export async function archiveCover(location, rules) {
  const index = await catalog(location.file)
  const { names, videos, documents } = listImages(index, location.path, true)
  // Even the smallest supported raster needs at least eight bytes. Don't
  // spend a cover slot or decode a truncated member. Keep it in page counts
  // and the directory, where the user can still open or extract the file.
  const candidates = names.filter((name) =>
    !archiveImage(name) || index.items.get(name).item.uncompressedSize >= 8)
  const offset = location.path ? location.path.length + 1 : 0
  return {
    images: names.length, videos, ...(documents.length ? { documents: documents.length } : {}),
    names: coverCandidates(candidates.length ? candidates : documents, rules).map((name) => name.slice(offset)),
  }
}

// Direct thumbnail requests and a parent folder's mosaic must also use the
// shared catalog. Do not recursively enter the thumbnail queue from a job.
export async function archiveArtwork(file, rules, signal, encode) {
  signal?.throwIfAborted()
  const { items } = await catalog(file)
  const { names } = await archiveCover({ file, path: '' }, rules)
  for (const path of names) {
    signal?.throwIfAborted()
    const entry = items.get(path)
    if (!entry?.item || !archiveImage(path) || entry.item.uncompressedSize > 16 * MiB) continue
    try {
      const bytes = await archiveBytes({ file, path }, signal)
      signal?.throwIfAborted()
      const image = await encode(bytes)
      if (image) return image
    } catch {
      signal?.throwIfAborted()
    }
  }
  return null
}

async function member({ file, path }, signal) {
  signal?.throwIfAborted()
  const { items, reader } = await catalog(file)
  signal?.throwIfAborted()
  const entry = items.get(path)
  const item = entry?.item
  if (!item) throw new Error('压缩包内没有此文件')
  if (item.encrypted) throw new Error('暂不支持加密文件')
  if (item.ordinal === undefined && (!Number.isSafeInteger(item.compressedSize) || item.compressedSize < 0))
    throw new Error('压缩包文件大小无效')
  if (item.compressionMethod !== 0 &&
      (item.uncompressedSize > maxMember || (item.ordinal === undefined && item.compressedSize > maxMember + MiB)))
    throw new Error('单个文件超过预览上限')
  return { reader, entry }
}

// Let zip.js validate the local header, variable-length extra fields and ZIP64
// bounds. Only the verified data offset is cached, never the page contents.
async function storedOffset(reader, entry) {
  const { item } = entry
  if (item.compressedSize !== item.uncompressedSize) throw new Error('压缩包存储大小无效')
  await item.getData(undefined, { checkOverlappingEntryOnly: true })
  const offset = item.localDirectory?.dataOffset
  if (!Number.isSafeInteger(offset) || offset < 0 || offset > reader.size - item.uncompressedSize)
    throw new Error('压缩包数据位置无效')
  return offset
}

const storedVideo = (item, name) => item?.compressionMethod === 0 && !item.encrypted && isVideo(name)

async function dataOffset(reader, entry) {
  entry.offset ??= storedOffset(reader, entry).catch((error) => {
    delete entry.offset
    throw error
  })
  return entry.offset
}

// Reuse the catalog and zip.js local-header validation. Bind the returned
// span to the descriptor that the native decoder will actually read.
export async function zipMediaRange(location, info) {
  const { reader, entry } = await member(location)
  if (stamp(info) !== reader.version || entry.item.compressionMethod !== 0 ||
      !(isVideo(location.path) || isAudio(location.path))) throw new Error('仅支持未加密的 Store 媒体。')
  const offset = await reader.withHandle(() => dataOffset(reader, entry))
  return { offset, length: entry.item.uncompressedSize }
}

async function readStored(reader, entry, start, length, signal) {
  const offset = await dataOffset(reader, entry)
  const { item } = entry
  if (start < 0 || start > item.uncompressedSize - length) throw new Error('压缩包数据范围无效')
  const bytes = await reader.readAt(offset + start, length, signal)
  // A partial read cannot verify a whole-member CRC without fetching the rest.
  if (length === item.uncompressedSize && crc32(bytes) !== item.crc32)
    throw new Error('压缩包文件校验失败')
  return bytes
}

// Even a single "bytes=0-" request can span a multi-gigabyte movie. Keep
// the handle until the consumer finishes, seeks, disconnects or cancels.
async function* storedChunks({ reader, entry }, start, length, signal) {
  const verify = length === entry.item.uncompressedSize
  let checksum = 0
  await reader.acquire(signal)
  try {
    for (let done = 0; done < length;) {
      const count = Math.min(streamChunk, length - done)
      const bytes = await readStored(reader, entry, start + done, count, signal)
      await reader.checkCurrent(signal)
      done += count
      if (verify) {
        checksum = crc32(bytes, checksum)
        if (done === length && checksum !== entry.item.crc32) throw new Error('压缩包文件校验失败')
      }
      // Release the descriptor before delivering the last block. A player
      // can stop reading as soon as it has received Content-Length bytes.
      if (done === length) return bytes
      yield bytes
    }
  } finally {
    await reader.release()
  }
}

function streamStored(source, start, length, signal) {
  const chunks = storedChunks(source, start, length, signal)
  let abort
  async function finish() {
    signal.removeEventListener('abort', abort)
    await chunks.return()
  }
  return new ReadableStream({
    start(controller) {
      abort = () => {
        controller.error(signal.reason)
        void finish().catch(() => {})
      }
      signal.addEventListener('abort', abort, { once: true })
      if (signal.aborted) abort()
    },
    async pull(controller) {
      try {
        const { done, value } = await chunks.next()
        if (value) controller.enqueue(value)
        if (done) {
          signal.removeEventListener('abort', abort)
          controller.close()
        }
      } catch (error) {
        signal.removeEventListener('abort', abort)
        controller.error(error)
      }
    },
    cancel: finish,
  }, { highWaterMark: 0 })
}

async function inflate(item, signal) {
  const result = Buffer.alloc(item.uncompressedSize)
  let written = 0
  await item.getData(new WritableStream({
    write(chunk) {
      signal?.throwIfAborted()
      if (written + chunk.length > result.length) throw new Error('解压大小无效')
      result.set(chunk, written)
      written += chunk.length
    },
  }), { signal, checkCrc32: true })
  if (written !== result.length) throw new Error('压缩包内容不完整')
  return result
}

function readMember({ reader, entry }, signal, start = 0, length = entry.item.uncompressedSize) {
  if (entry.item.ordinal !== undefined) {
    return archiveJob(reader.id, () => reader.backend.archiveRead(reader, entry.item, signal), signal).then((bytes) => {
      if (bytes.length !== entry.item.uncompressedSize) throw new Error('压缩包内容不完整')
      return bytes.subarray(start, start + length)
    })
  }
  return reader.withHandle(async () => {
    if (entry.item.compressionMethod === 0) return readStored(reader, entry, start, length, signal)
    const bytes = await inflate(entry.item, signal)
    return bytes.subarray(start, start + length)
  }, signal)
}

export async function archiveBytes(location, signal) {
  const source = await member(location, signal)
  // Thumbnail decoders still require a bounded, contiguous buffer.
  if (source.entry.item.uncompressedSize > maxMember) throw new Error('单个文件超过预览上限')
  return readMember(source, signal)
}

// Store can serve arbitrary offsets directly. Inflate a small Deflate member
// just once for all the range requests made while rendering its cover.
export async function archiveDocument(location, signal) {
  const source = await member(location, signal)
  const { item } = source.entry
  if (!canRenderDocument(item, location.path)) throw new Error('不支持此压缩包内文档的缩略图')
  const data = item.compressionMethod === 0 ? undefined : await readMember(source, signal)
  return {
    size: item.uncompressedSize,
    read: (offset, length) => data ? data.subarray(offset, offset + length)
      : readMember(source, signal, offset, length),
  }
}

export async function archiveImageHeader(location, signal) {
  if (!archiveImage(location.path)) return null
  const source = await member(location, signal)
  const { item } = source.entry
  // A compressed page supplies its dimensions with the thumbnail. Don't inflate it twice.
  if (item.compressionMethod !== 0) return null
  return readMember(source, signal, 0, Math.min(item.uncompressedSize, 64 * 1024))
}

// Quick preview, search and comic pagination share the explorer's catalog.
async function previewIndex(file, request, headers, thumbnails) {
  headers.set('Content-Type', 'application/json; charset=utf-8')
  const head = request.method === 'HEAD'
  let index
  try {
    index = await catalog(file)
  } catch (error) {
    const message = error.message.startsWith('压缩包') ? error.message : '请检查文件格式或完整性。'
    return new Response(head ? null : JSON.stringify({ error: message }), { status: 422, headers })
  }
  request.signal.throwIfAborted()
  const items = Array.from(index.items.values(), ({ path, directory, item }) => ({
    path, directory, size: item?.uncompressedSize ?? 0,
    encrypted: item?.encrypted || undefined,
    stored: (item?.compressionMethod === 0 && !item.encrypted) || undefined,
    fileId: request.url.startsWith('view-file:') && item?.compressionMethod === 0 &&
      !item.encrypted && (isAudio(path) || isVideo(path)) ? memberId(file, path) : undefined,
    thumbnail: (thumbnails && item && !item.encrypted && (archiveImage(path) || canRenderDocument(item, path))) || undefined,
  }))
  // Use the catalog timestamp for both entry points. Ordinary and bigint
  // stat calls can round the same mtime to different milliseconds.
  return new Response(head ? null : JSON.stringify({ items, stats: index.stats, modified: index.modified }), { headers })
}

export async function archiveResponse(location, request, types, getThumbnail) {
  const { path, file } = location
  const ext = path.split('.').at(-1).toLowerCase()
  const type = Object.hasOwn(types, ext) ? types[ext] : 'application/octet-stream'
  const headers = new Headers({
    'Content-Type': type,
    'Cache-Control': 'no-store',
    'Content-Security-Policy': "sandbox; default-src 'none'",
    'X-Content-Type-Options': 'nosniff',
    'Access-Control-Allow-Origin': 'view-app://app',
    'Access-Control-Expose-Headers': 'Accept-Ranges, Content-Range',
  })
  const head = request.method === 'HEAD'
  const url = new URL(request.url)
  if (!path && url.search === '?archive-index=1')
    return previewIndex(file, request, headers, !!getThumbnail)
  if (url.searchParams.get('thumbnail') === '1') {
    const cachedOnly = url.searchParams.get('cached') === '1'
    const supported = archiveImage(path) || ((isVideo(path) || documentType(path)) &&
      await member(location, request.signal).then(({ entry }) =>
        storedVideo(entry.item, path) || canRenderDocument(entry.item, path)))
    const thumb = supported && await getThumbnail?.(file, request.signal, {
      ...thumbnailOptions(request.url, path), member: path, cachedOnly,
    })
    if (!thumb) {
      // An existing image may be corrupt or undecodable. An empty thumbnail
      // lets the cover picker try the next candidate. A suffix alone does not
      // prove the member exists or is accessible.
      if (getThumbnail && archiveImage(path)) {
        const source = await member(location, request.signal).catch(() => null)
        request.signal.throwIfAborted()
        const available = source && source.entry.item.uncompressedSize <= maxMember
        return new Response(null, { status: available ? 204 : 404, headers })
      }
      return new Response(null, { status: cachedOnly ? 204 : 404, headers })
    }
    headers.set('Access-Control-Expose-Headers', 'X-Video-Duration')
    for (const [key, value] of Object.entries(mediaHeaders(path, thumb))) headers.set(key, value)
    headers.set('Content-Type', thumb.mime)
    headers.set('Content-Length', String(thumb.data.length))
    return new Response(head || !thumb.data.length ? null : thumb.data, { status: thumb.data.length ? 200 : 204, headers })
  }
  const source = await member(location, request.signal)
  const size = source.entry.item.uncompressedSize
  const range = request.headers.get('range')
  headers.set('Accept-Ranges', 'bytes')
  let start = 0, length = size
  if (range) {
    const bounds = byteRange(range, size)
    if (!bounds)
      return new Response(null, { status: 416, headers: { 'Content-Range': 'bytes */' + size } })
    start = bounds.start
    length = bounds.end - start + 1
    headers.set('Content-Range', 'bytes ' + start + '-' + bounds.end + '/' + size)
  }
  headers.set('Content-Length', String(length))
  const body = head ? null
    : source.entry.item.compressionMethod === 0 && length > streamChunk
      ? streamStored(source, start, length, request.signal)
      : await readMember(source, request.signal, start, length)
  return new Response(body, { headers, status: range ? 206 : 200 })
}
