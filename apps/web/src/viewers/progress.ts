import type { Entry } from '../sources'

const storage = 'view.reading.v1'
type Kind = 'pdf' | 'media' | 'text' | 'markdown' | 'comic' | 'epub'
type Record = { id: string; value: number }

function records(): Record[] {
  try {
    const value = JSON.parse(localStorage.getItem(storage) ?? '[]')
    return Array.isArray(value)
      ? value.filter((r) => typeof r?.id === 'string' && Number.isFinite(r.value))
      : []
  } catch {
    return []
  }
}

export function progressId(entry: Entry, kind: Kind) {
  if (entry.directMedia) return ''
  const url = new URL(entry.sourceUrl ?? entry.url)
  // Local IDs survive a fresh grant. Never persist a signed URL or DAV playback handle.
  if (!entry.fileId && (url.search || url.protocol === 'view-file:' || url.protocol === 'blob:')) return ''
  return JSON.stringify([kind, entry.fileId ?? url.href, entry.size, entry.modified])
}

export function readProgress(id: string) {
  return id ? (records().find((r) => r.id === id)?.value ?? 0) : 0
}

export function saveProgress(id: string, value: number) {
  if (!id || !Number.isFinite(value)) return
  const next = records().filter((r) => r.id !== id)
  if (value > 0) next.unshift({ id, value })
  try {
    localStorage.setItem(storage, JSON.stringify(next.slice(0, 300)))
  } catch {
    /* Storage may be unavailable. */
  }
}

export function clearProgress() {
  try {
    localStorage.removeItem(storage)
  } catch {
    /* Storage may be unavailable. */
  }
}
