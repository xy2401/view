import type { Entry } from './types'
import { headerRatio } from './imageHeader'

const known = new WeakMap<Entry, number>()
export const imageSizes = new WeakMap<Entry, { width: number; height: number }>()
const storageKey = 'view.imageRatios.v1'
const limit = 1500
const remote = new Map<string, number>()
let loaded = false
let save: number | undefined

function valid(ratio: number) {
  return Number.isFinite(ratio) && ratio > 0 && ratio <= 128_000_000
}

// Use only a versioned fingerprint for persistence. Keep file names, signed
// URLs and temporary authenticated WebDAV playback handles out of storage.
const keys = new WeakMap<Entry, string>()
async function restore(entry: Entry) {
  if (entry.thumbnailUrl || !entry.modified || entry.size == null || !globalThis.crypto?.subtle)
    return
  const url = new URL(entry.sourceUrl ?? entry.url)
  if (url.username || url.password || url.search || url.hash || !/^https?:$/.test(url.protocol))
    return
  if (!loaded) {
    loaded = true
    try {
      const rows = JSON.parse(localStorage.getItem(storageKey) ?? '[]')
      for (const [key, value] of rows.slice(-limit))
        if (typeof key === 'string' && valid(value)) remote.set(key, value)
    } catch {
      /* storage is optional */
    }
  }
  const bytes = new TextEncoder().encode(JSON.stringify([url.href, entry.size, entry.modified]))
  const digest = await crypto.subtle.digest('SHA-256', bytes)
  const key = btoa(String.fromCharCode(...new Uint8Array(digest)))
  keys.set(entry, key)
  const ratio = remote.get(key)
  if (ratio && !known.has(entry)) known.set(entry, ratio)
}

export function clearImageRatios() {
  clearTimeout(save)
  save = undefined
  remote.clear()
  try {
    localStorage.removeItem(storageKey)
  } catch {
    /* storage is optional */
  }
}

export function knownRatio(entry: Entry) {
  const source = imageSizes.get(entry)
  return source ? source.height / source.width : known.get(entry)
}

export function rememberRatio(entry: Entry, ratio: number, authoritative = false) {
  if (!valid(ratio) || (!authoritative && entry.thumbnailUrl && known.has(entry))) return
  known.set(entry, ratio)
  const key = keys.get(entry)
  if (!key || remote.get(key) === ratio) return
  remote.delete(key)
  remote.set(key, ratio)
  if (remote.size > limit) remote.delete(remote.keys().next().value!)
  save ??= window.setTimeout(() => {
    save = undefined
    try {
      localStorage.setItem(storageKey, JSON.stringify([...remote]))
    } catch {
      /* storage is optional */
    }
  }, 250)
}

const prefix = 32 * 1024
async function requestHeader(entry: Entry, signal: AbortSignal) {
  const response = await fetch(entry.url, {
    headers: { Range: 'bytes=0-' + (prefix - 1) },
    credentials: 'omit',
    referrerPolicy: 'no-referrer',
    signal,
  })
  const reader = response.body?.getReader()
  if (!reader) return false
  try {
    // Do not download a second original from servers that ignore Range.
    if (response.status !== 206) return false
    const bytes = new Uint8Array(prefix)
    let length = 0
    while (length < prefix) {
      const { value, done } = await reader.read()
      if (done) break
      const chunk = value.subarray(0, prefix - length)
      bytes.set(chunk, length)
      length += chunk.length
      const ratio = headerRatio(bytes.subarray(0, length))
      if (ratio) {
        if (!signal.aborted) rememberRatio(entry, ratio)
        break
      }
    }
    return true
  } finally {
    void reader.cancel().catch(() => {})
  }
}

async function probeRemote(entries: Entry[], signal: AbortSignal) {
  const files = entries.filter(
    (entry) =>
      !entry.thumbnailUrl &&
      /\.(jpe?g|png|gif|webp)$/i.test(entry.name) &&
      (entry.size ?? Infinity) > prefix,
  )
  // Check support once before queuing a whole group on an unknown server.
  const first = files.shift()
  if (!first || !(await requestHeader(first, signal))) return
  async function read() {
    while (files.length && !signal.aborted) {
      const entry = files.shift()!
      if (!knownRatio(entry)) await requestHeader(entry, signal).catch(() => {})
    }
  }
  await Promise.all([read(), read(), read(), read()])
}

async function readGroup(entries: Entry[], signal: AbortSignal) {
  if (!entries[0].thumbnailUrl) await Promise.all(entries.map(restore)).catch(() => {})
  if (signal.aborted) return
  // A cached thumbnail may already supply a rounded aspect ratio. Only
  // source dimensions are authoritative for layout and full-size zoom.
  const missing = entries.filter((entry) =>
    entry.thumbnailUrl ? !imageSizes.has(entry) : !knownRatio(entry),
  )
  if (!missing.length) return
  let sizes: ({ width: number; height: number } | null)[]
  if (window.viewDesktop?.imageDimensions) {
    const id = crypto.randomUUID()
    const cancel = () => void window.viewDesktop?.cancelImageDimensions?.(id).catch(() => {})
    signal.addEventListener('abort', cancel, { once: true })
    try {
      sizes = await window.viewDesktop.imageDimensions(
        missing.map((entry) => entry.url),
        id,
      )
    } finally {
      signal.removeEventListener('abort', cancel)
    }
  } else if (missing[0].hasDimensionsApi) {
    const directory = new URL('.', missing[0].url)
    if (directory.origin !== location.origin || !directory.pathname.startsWith('/files/')) return
    const names = missing.map(({ url }) => new URL(url).pathname.slice(directory.pathname.length))
    if (
      !missing.every(
        (entry) => entry.hasDimensionsApi && new URL('.', entry.url).href === directory.href,
      )
    )
      return
    const response = await fetch(new URL('?dimensions=1', directory), {
      method: 'POST',
      signal,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(names),
    })
    if (!response.ok) return
    sizes = await response.json()
  } else {
    return probeRemote(missing, signal)
  }
  if (signal.aborted) return
  missing.forEach((entry, i) => {
    const size = sizes[i]
    if (size && size.width > 0 && size.height > 0) {
      imageSizes.set(entry, size)
      rememberRatio(entry, size.height / size.width, true)
    }
  })
}

// Even at the smallest zoom a screen may contain hundreds of photos. Only
// dispatch two groups at a time and drop queued work when it scrolls away.
const waiting = new Set<{ priority: number; start: () => void }>()
let active = 0
function dispatch() {
  while (active < 2 && waiting.size) {
    let next = waiting.values().next().value!
    for (const job of waiting) if (job.priority < next.priority) next = job
    waiting.delete(next)
    active++
    next.start()
  }
}

export function loadRatios(entries: Entry[], signal: AbortSignal, priority: number) {
  return new Promise<void>((resolve) => {
    if (signal.aborted) return resolve()
    let done = false
    const job = {
      priority,
      start: () => void readGroup(entries, signal).then(finish, finish),
    }
    function finish() {
      if (done) return
      done = true
      signal.removeEventListener('abort', finish)
      if (!waiting.delete(job)) active--
      resolve()
      dispatch()
    }
    signal.addEventListener('abort', finish, { once: true })
    waiting.add(job)
    dispatch()
  })
}
