import { listEntries, SourceError, type Entry, type Place } from './index'
import { compareEntries, initialQuery } from './fileQuery'
import { parseAutoindex } from './remote'
import { archiveName, treeFolders } from './archive'

const defaultOrder = compareEntries(initialQuery)
type Detail = Pick<Entry, 'size' | 'modified' | 'fileId' | 'transportStream'> & { directory?: boolean }
type Name = [string, number]
type Catalog = { names: Name[]; dimensions?: boolean }
type Progress = (entries: Entry[], count: number) => void
const folders = new Map<string, Entry[]>()
const maxItems = 150000
let items = 0
let generation = 0

export function folderError(error: unknown) {
  if (!(error instanceof Error)) return '读取失败，请重试。'
  const detail = error.message.replace(
    /^Error invoking remote method 'view:(?:directoryIndex|directoryDetails|list)': Error: /,
    '',
  )
  if (/^(?:ENOENT|ENOTDIR):/.test(detail)) return '找不到该文件夹，请检查路径或磁盘连接。'
  if (/^(?:EACCES|EPERM):/.test(detail)) return '没有权限访问该文件夹。'
  return detail
}

function cacheKey(place: Place, url: string) {
  return JSON.stringify([place.kind, place.url, url])
}
export function savedFolder(place: Place, url: string) {
  const key = cacheKey(place, url)
  const list = folders.get(key)
  if (list) {
    folders.delete(key)
    folders.set(key, list)
  }
  return list
}
export function clearFolders() {
  folders.clear()
  items = 0
}
export function forgetFolder(place: Place, url: string) {
  const key = cacheKey(place, url)
  items -= folders.get(key)?.length ?? 0
  folders.delete(key)
}
export function saveFolder(place: Place, url: string, entries: Entry[]) {
  forgetFolder(place, url)
  if (entries.length > maxItems) return
  while (folders.size >= 12 || items + entries.length > maxItems) {
    const oldest = folders.keys().next().value!
    items -= folders.get(oldest)!.length
    folders.delete(oldest)
  }
  folders.set(cacheKey(place, url), entries)
  items += entries.length
}

function merge(old: Entry[] | undefined, next: Entry[]) {
  if (!old) return next
  const previous = new Map(old.map((e) => [e.url, e]))
  let same = old.length === next.length
  for (let i = 0; i < next.length; i++) {
    const item = next[i],
      prior = previous.get(item.url)
    if (
      prior &&
      prior.name === item.name &&
      prior.directory === item.directory &&
      prior.archiveMember === item.archiveMember &&
      prior.archiveStored === item.archiveStored &&
      prior.modified === item.modified &&
      prior.size === item.size &&
      prior.thumbnailUrl === item.thumbnailUrl &&
      prior.transportStream === item.transportStream &&
      prior.fileId === item.fileId &&
      prior.hasDimensionsApi === item.hasDimensionsApi
    )
      next[i] = prior
    if (next[i] !== old[i]) same = false
  }
  return same ? old : next
}

async function hosted(url: string, signal: AbortSignal, names?: string[]) {
  const response = await fetch(names ? new URL('?details=1', url) : url, {
    signal,
    cache: 'no-store',
    redirect: 'error',
    ...(names
      ? {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(names),
        }
      : { headers: { 'X-View-Index': '1' } }),
  })
  if (!response.ok)
    throw new SourceError('读取目录失败（HTTP ' + response.status + '）。', response.status)
  return response
}

function expand(catalog: Catalog, base: string, foldersOnly = false) {
  const scan = ++generation
  const result: Entry[] = []
  for (const [name, kind] of catalog.names) {
    if (foldersOnly && kind !== 1 && !archiveName(name)) continue
    if (!name || name === '.' || name === '..' || /[\/\0]/.test(name)) continue
    const directory = kind === 1
    const url = base + encodeURIComponent(name) + (directory ? '/' : '')
    const entry: Entry = { name, url, directory, scan }
    if (kind === 2) {
      entry.thumbnailUrl = url + '?thumbnail=1'
      if (catalog.dimensions) entry.hasDimensionsApi = true
    }
    result.push(entry)
  }
  return result.sort(defaultOrder)
}

async function hostedIndex(
  url: string,
  signal: AbortSignal,
  accepted?: () => void,
): Promise<Catalog | Entry[]> {
  const response = await hosted(url, signal)
  accepted?.()
  if (response.headers.get('content-type')?.startsWith('application/json')) return response.json()
  return parseAutoindex(await response.text(), new URL(url), true).sort(defaultOrder)
}

// The navigation tree only needs names. Never populate file metadata or replace
// a complete folder in the cache with a directory-only listing.
export async function listFolders(place: Place, url: string, signal: AbortSignal) {
  if (place.kind === 'local' && window.viewDesktop?.directoryIndex) {
    const names = await window.viewDesktop.directoryIndex(url)
    signal.throwIfAborted()
    return treeFolders(place, Array.isArray(names) ? expand({ names }, url, true) : names.members.sort(defaultOrder))
  }
  if (place.kind === 'hosted' && url.startsWith(location.origin + '/files/')) {
    const index = await hostedIndex(url, signal)
    signal.throwIfAborted()
    return treeFolders(place, Array.isArray(index) ? index : expand(index, url, true))
  }
  return (await listEntries(place, url, signal)).filter((e) => e.directory)
}

// Prefer newly mounted rows after a scroll. Keep one array for an in-progress
// scan so filling in size/date does not recreate 100,000 tree rows per batch.
async function populate(
  entries: Entry[],
  read: (names: string[]) => Promise<(Detail | null)[]>,
  signal: AbortSignal,
  progress?: Progress,
) {
  const pending = new Map(entries.map((entry) => [entry.url, entry]))
  const removed = new Set<Entry>()
  let hasStreams = false
  let notifyAt = 0,
    cursor = 0,
    lastScroll = -1
  if (progress && entries.length >= 192) progress(entries, 0)
  while (pending.size) {
    signal.throwIfAborted()
    const first = pending.size === entries.length
    const batch: Entry[] = []
    const limit = first ? 64 : 256
    const scroller = document.querySelector<HTMLElement>('.file-scroll')
    if (!first && scroller && scroller.scrollTop !== lastScroll) {
      lastScroll = scroller.scrollTop
      const viewport = scroller.getBoundingClientRect()
      for (const node of scroller.querySelectorAll<HTMLElement>('[data-entry-url]')) {
        const entry = pending.get(node.dataset.entryUrl!)
        if (!entry) continue
        const rect = node.getBoundingClientRect()
        if (rect.bottom <= viewport.top || rect.top >= viewport.bottom) continue
        pending.delete(entry.url)
        batch.push(entry)
        if (batch.length === limit) break
      }
    }
    while (cursor < entries.length && batch.length < limit) {
      const entry = entries[cursor++]
      if (pending.delete(entry.url)) batch.push(entry)
    }
    const details = await read(batch.map((item) => item.name))
    signal.throwIfAborted()
    if (details.length !== batch.length) throw new Error('文件夹信息不完整，请刷新。')
    details.forEach((info, i) => {
      const entry = batch[i]
      if (!info || (info.directory !== undefined && info.directory !== entry.directory))
        removed.add(entry)
      else {
        Object.assign(entry, { size: info.size, modified: info.modified, fileId: info.fileId })
        if (info.transportStream !== undefined) {
          entry.transportStream = info.transportStream
          if (info.transportStream) hasStreams = true
          else delete entry.thumbnailUrl
        }
      }
    })
    if (progress && entries.length >= 192 && pending.size && performance.now() >= notifyAt) {
      progress(entries, entries.length - pending.size)
      notifyAt = performance.now() + 100
    }
  }
  const result = removed.size ? entries.filter((e) => !removed.has(e)) : entries
  // The fast name index initially groups .ts with code. Metadata can move it to video.
  return hasStreams ? result.slice().sort(defaultOrder) : result
}

export async function readFolder(
  place: Place,
  url: string,
  signal: AbortSignal,
  progress?: Progress,
) {
  const old = savedFolder(place, url)
  const accepted = () => {
    if (old && !signal.aborted) progress?.(old, old.length)
  }
  const bridge = window.viewDesktop
  let next: Entry[]
  if (place.kind === 'local' && bridge?.directoryIndex && bridge.directoryDetails) {
    const names = await bridge.directoryIndex(url)
    signal.throwIfAborted()
    next = !Array.isArray(names) ? names.members.sort(defaultOrder) : await populate(
      expand({ names }, url),
      (batch) => bridge.directoryDetails!(url, batch),
      signal,
      old ? undefined : progress,
    )
  } else if (place.kind === 'hosted' && url.startsWith(location.origin + '/files/')) {
    const catalog = await hostedIndex(url, signal, accepted)
    if (!Array.isArray(catalog)) {
      signal.throwIfAborted()
      next = await populate(
        expand(catalog, url),
        async (batch) => (await hosted(url, signal, batch)).json(),
        signal,
        old ? undefined : progress,
      )
    } else next = catalog
  } else next = await listEntries(place, url, signal, accepted)
  signal.throwIfAborted()
  const result = merge(old, next)
  saveFolder(place, url, result)
  return result
}
