import type { Entry } from '../sources'

const storage = 'view.reading.v1'
type Kind = 'pdf' | 'media' | 'text' | 'markdown' | 'comic' | 'epub'
export type PageLayout = 'auto' | 'single' | 'double'
export type ReadingOptions = {
  layout?: PageLayout
  fit?: 'page' | 'width'
  flow?: 'scroll' | 'paged'
  // Index in the sanitized chapter's text/image sequence, then a UTF-16 offset.
  location?: { node: number; offset: number; inset?: number }
}
type Record = { id: string; value: number } & ReadingOptions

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

export function readBookProgress(id: string): ReadingOptions & { value: number } {
  const saved = id && records().find((record) => record.id === id)
  if (!saved) return { value: 0 }
  const { value, layout, fit, flow, location } = saved
  return {
    value: Math.max(0, value),
    layout: layout === 'auto' || layout === 'single' || layout === 'double' ? layout : undefined,
    fit: fit === 'page' || fit === 'width' ? fit : undefined,
    flow: flow === 'scroll' || flow === 'paged' ? flow : undefined,
    location: location && Number.isInteger(location.node) && Number.isInteger(location.offset) &&
      (location.inset === undefined || Number.isFinite(location.inset))
      ? location : undefined,
  }
}

export function saveProgress(id: string, value: number, options?: ReadingOptions) {
  if (!id || !Number.isFinite(value)) return
  const next = records().filter((r) => r.id !== id)
  // Page one has no numeric progress, but can still have a layout preference.
  if (value > 0 || options?.layout || options?.fit || options?.flow || options?.location)
    next.unshift({ id, value, ...options })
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
