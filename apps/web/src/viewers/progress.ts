import type { Entry } from '../sources'
import { readViewerSettings, saveViewerSettings } from './viewerSettings'

const storage = 'view.reading.v1'
type Kind = 'pdf' | 'media' | 'text' | 'markdown' | 'comic' | 'epub'
export type PageLayout = 'auto' | 'single' | 'double'
export type ReadingOptions = {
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

export function isPageLayout(value: unknown): value is PageLayout {
  return value === 'auto' || value === 'single' || value === 'double'
}

// Old progress entries are newest first. Move the most recent explicit choice
// for each setting before history can be cleared, even if no book is reopened.
function migrateReadingSettings() {
  const old: (Record & { layout?: PageLayout; fit?: 'width' | 'page'; flow?: 'paged' | 'scroll' })[] = records()
  if (!old.some((r) => 'layout' in r || 'fit' in r || 'flow' in r)) return
  for (const kind of ['pdf', 'epub'] as const) {
    const books = old.filter((r) => r.id.startsWith('["' + kind + '",'))
    const layout = books.find((r) => isPageLayout(r.layout))?.layout
    const fit = kind === 'pdf' && books.find((r) => r.fit === 'width' || r.fit === 'page')?.fit
    const flow = kind === 'epub' && books.find((r) => r.flow === 'paged' || r.flow === 'scroll')?.flow
    if (layout || fit || flow) {
      saveViewerSettings(kind, {
        ...(layout && { layout }), ...(fit && { fit }), ...(flow && { flow }),
        ...readViewerSettings(kind),
      })
    }
  }
  const positions = old.filter((r) => r.value > 0 || r.location).map(({ id, value, location }) => ({ id, value, location }))
  try {
    localStorage.setItem(storage, JSON.stringify(positions))
  } catch {
    /* Storage may be unavailable. */
  }
}
migrateReadingSettings()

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
  const { value, location } = saved
  return {
    value: Math.max(0, value),
    location: location && Number.isInteger(location.node) && Number.isInteger(location.offset) &&
      (location.inset === undefined || Number.isFinite(location.inset))
      ? location : undefined,
  }
}

export function saveProgress(id: string, value: number, options?: ReadingOptions) {
  if (!id || !Number.isFinite(value)) return
  const next = records().filter((r) => r.id !== id)
  if (value > 0 || options?.location) next.unshift({ id, value, location: options?.location })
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
