import { Reader } from '@zip.js/zip.js'
import type { Entry } from '../sources'
import { archiveFolder } from '../sources/archive'
import { boundedFile, MiB, readRange } from '../sources/boundedFile'
import {
  encrypted, maxEntries, maxMember, openZip, safePath, tooLarge, tooMany,
  type ArchiveStats, type Member, type Package,
} from './packages'

type IndexItem = Pick<Member, 'path' | 'directory' | 'size' | 'encrypted'> & {
  thumbnail?: boolean
  stored?: boolean
  fileId?: string
}

// Desktop and View shares expose the folder browser's catalog for all five formats.
// Derive every URL from the granted root, never from a URL in the archive.
export async function openIndexedArchive(entry: Entry, signal: AbortSignal): Promise<Package> {
  const root = archiveFolder(entry).url
  const response = await fetch(root + '?archive-index=1', { signal, redirect: 'error', cache: 'no-store' })
  if (!response.headers.get('content-type')?.startsWith('application/json')) {
    await response.body?.cancel()
    throw new Error('无法读取压缩包目录，请检查访问权限。')
  }
  const index: {
    items?: IndexItem[]
    stats?: Partial<ArchiveStats>
    modified?: string
    error?: string
  } = await response.json()
  signal.throwIfAborted()
  if (!response.ok || !Array.isArray(index.items)) throw new Error(index.error || '目录无效')
  if (index.items.length > maxEntries) throw new Error(tooMany)
  const { format = 'ZIP', size, unpackedSize, methods } = index.stats ?? {}
  if (!['ZIP', '7z', 'RAR', 'RAR 5'].includes(format)) throw new Error('压缩包格式无效')
  const items = index.items.map((item): Member => {
    const { path, directory, size } = item
    if (
      typeof path !== 'string' || safePath(path) !== path || typeof directory !== 'boolean' ||
      !Number.isSafeInteger(size) || size < 0
    ) throw new Error('压缩包目录无效')
    const url = root + path.split('/').map(encodeURIComponent).join('/')
    return {
      path, directory, size, encrypted: item.encrypted,
      entry: directory || item.encrypted ? undefined : {
        name: path.split('/').at(-1)!, url, directory, size, modified: index.modified,
        archiveMember: true, archiveStored: format === 'ZIP' && item.stored === true,
        fileId: root.startsWith('view-file:') ? item.fileId : undefined,
        thumbnailUrl: item.thumbnail ? url + '?thumbnail=1' : undefined,
      },
      thumbnailUrl: item.thumbnail ? url + '?thumbnail=1&cached=1' : undefined,
      async read(signal, limit = maxMember) {
        signal.throwIfAborted()
        if (directory) throw new Error('请选择文件')
        if (item.encrypted) throw new Error(encrypted)
        if (size > limit) throw new Error(tooLarge)
        const file = await boundedFile({ name: path, url, directory, size }, signal, limit)
        if (file.size !== size) throw new Error('压缩包已变化，请刷新。')
        return file
      },
    }
  })
  const stats = {
    format,
    size: size ?? entry.size,
    unpackedSize,
    methods: format === 'ZIP' && Array.isArray(methods)
      ? methods.filter((code) => Number.isInteger(code) && code >= 0 && code <= 0xffff)
      : undefined,
  }
  return { items, stats, close() {} }
}

// A browser file, offline blob or third-party server has no View catalog.
// Only accept byte ranges. Never fall back to downloading the entire file.
class RangeReader extends Reader<Entry> {
  constructor(private entry: Entry, private signal: AbortSignal, private remaining: number) {
    super(entry)
    this.size = entry.size ?? 0
  }

  async readUint8Array(offset: number, length: number) {
    const size = this.size ? Math.min(length, this.size - offset) : length
    if (!size) return new Uint8Array()
    if (!Number.isSafeInteger(offset) || !Number.isSafeInteger(size) ||
        offset < 0 || size < 0 || size > 16 * MiB || (this.remaining -= size) < 0)
      throw new Error('压缩包目录过大或数据无效')
    const { bytes, total } = await readRange(this.entry, offset, size, this.signal, this.size)
    this.size = total
    return bytes
  }
}

export async function openRangeZip(entry: Entry, signal: AbortSignal, budget = Infinity) {
  const reader = new RangeReader(entry, signal, budget)
  if (!reader.size) await reader.readUint8Array(0, 1)
  return openZip(reader, signal)
}
