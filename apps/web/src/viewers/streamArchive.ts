import type { StreamIndex, StreamItem } from '../../../desktop/src/sharing/seven-zip.mjs'
import { pickedFile } from '../sources/browserFiles'
import type { Entry } from '../sources/types'
import { encrypted, maxMember, safePath, tooLarge, type Package } from './packages'

function request(entry: Entry, signal: AbortSignal): Promise<StreamIndex>
function request(entry: Entry, signal: AbortSignal, item: StreamItem): Promise<Uint8Array<ArrayBuffer>>
function request(entry: Entry, signal: AbortSignal, item?: StreamItem) {
  signal.throwIfAborted()
  const worker = new Worker(new URL('./archive.worker.ts', import.meta.url), { type: 'module' })
  const stop = AbortSignal.any([signal, AbortSignal.timeout(30000)])
  let cancel: () => void
  return new Promise<StreamIndex | Uint8Array<ArrayBuffer>>((resolve, reject) => {
    cancel = () => reject(stop.reason)
    stop.addEventListener('abort', cancel, { once: true })
    worker.onerror = () => reject(new Error('压缩包读取失败'))
    worker.onmessage = ({ data }) => data.error ? reject(new Error(data.error)) : resolve(data.result)
    worker.postMessage({ entry, item, file: pickedFile(entry.url) })
  }).finally(() => {
    stop.removeEventListener('abort', cancel)
    worker.terminate()
  })
}

// Share the immutable listing between the cover and preview. Never cache a
// worker, a file buffer or a signal belonging to one particular consumer.
type Catalog = { pending: Promise<StreamIndex>; controller?: AbortController; users: number }
const catalogs = new Map<string, Catalog>()
async function index(entry: Entry, signal: AbortSignal) {
  signal.throwIfAborted()
  const key = JSON.stringify([entry.url, entry.size, entry.modified, entry.scan])
  let value = catalogs.get(key)
  if (!value) {
    const controller = new AbortController()
    const pending = request(entry, controller.signal)
    const listing: Catalog = { controller, pending, users: 0 }
    value = listing
    pending.then(() => {
      listing.controller = undefined
    }, () => {
      if (catalogs.get(key) === listing) catalogs.delete(key)
    })
  }
  catalogs.delete(key)
  catalogs.set(key, value)
  if (catalogs.size > 16) catalogs.delete(catalogs.keys().next().value!)
  value.users++
  const release = () => {
    if (!--value.users && value.controller) {
      value.controller.abort()
      if (catalogs.get(key) === value) catalogs.delete(key)
    }
  }
  signal.addEventListener('abort', release, { once: true })
  try {
    const result = await value.pending
    signal.throwIfAborted()
    return result
  } finally {
    signal.removeEventListener('abort', release)
    if (!signal.aborted) release()
  }
}

export async function openStreamArchive(entry: Entry, signal: AbortSignal): Promise<Package> {
  const { format, items } = await index(entry, signal)
  const seen = new Set<string>()
  const stats = { format, size: entry.size, unpackedSize: 0 }
  const result: Package = { items: [], stats, close() {} }
  for (const row of items) {
    const size = row.uncompressedSize
    if (!row.directory) stats.unpackedSize += size
    const path = safePath(row.filename)
    if (!path || seen.has(path)) continue
    seen.add(path)
    result.items.push({
      path, size, directory: row.directory, encrypted: row.encrypted,
      async read(abort, limit = maxMember) {
        if (row.encrypted) throw new Error(encrypted)
        if (size > Math.min(limit, maxMember)) throw new Error(tooLarge)
        return new Blob([await request(entry, abort, row)])
      },
    })
  }
  return result
}
