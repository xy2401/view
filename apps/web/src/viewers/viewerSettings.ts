// Keys identify viewers, never files. File positions live in progress.ts.
const prefix = 'view.viewer.v1.'
type Settings = Record<string, unknown>
const pending = new Map<string, { value: Settings; timer: number }>()
const fallback = new Map<string, Settings>()
type Listener = (viewer: string, changes: Settings) => void
const listeners = new Set<Listener>()

export function onViewerSettingsApplied(listener: Listener) {
  listeners.add(listener)
  return () => { listeners.delete(listener) }
}

// Broadcast committed settings and shared controls. High-frequency gestures
// update their local state and use saveViewerSettings directly.
export function applyViewerSettings(viewer: string, initial: Settings, draft: Settings) {
  const delta = Object.fromEntries(Object.entries(draft).filter(([key, value]) => !Object.is(initial[key], value)))
  if (!Object.keys(delta).length) return
  saveViewerSettings(viewer, delta)
  for (const listener of listeners) listener(viewer, delta)
}

export function readViewerSettings(viewer: string): Settings {
  const current = pending.get(viewer)?.value ?? fallback.get(viewer)
  if (current) return current
  try {
    const value = JSON.parse(localStorage.getItem(prefix + viewer) ?? '{}')
    if (value && typeof value === 'object' && !Array.isArray(value)) return value
  } catch {
    // Storage can be unavailable or contain invalid data.
  }
  return {}
}

function write(viewer: string, value: Settings) {
  try {
    localStorage.setItem(prefix + viewer, JSON.stringify(value))
    fallback.delete(viewer)
  } catch {
    fallback.set(viewer, value)
  }
}

function flush(viewer: string) {
  const task = pending.get(viewer)
  if (!task) return
  clearTimeout(task.timer)
  pending.delete(viewer)
  if (!pending.size) window.removeEventListener('pagehide', flushAll)
  write(viewer, task.value)
}

function flushAll() {
  for (const viewer of pending.keys()) flush(viewer)
}

// Make changes visible to the next file immediately, even during a zoom gesture.
export function saveViewerSettings(viewer: string, changes: object, delay = 0) {
  const value = { ...readViewerSettings(viewer), ...changes }
  const task = pending.get(viewer)
  if (task) clearTimeout(task.timer)
  if (delay > 0) {
    if (!pending.size) window.addEventListener('pagehide', flushAll)
    pending.set(viewer, { value, timer: window.setTimeout(() => flush(viewer), delay) })
  } else {
    if (pending.delete(viewer) && !pending.size) window.removeEventListener('pagehide', flushAll)
    write(viewer, value)
  }
}
