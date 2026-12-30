import type { Entry } from '../sources'
import { classifyPrefix, readPrefix } from '../sources/detect'
import { imageSizes, loadRatios } from '../sources/imageDimensions'

const MB = 1024 * 1024
export type Photo = {
  node: HTMLImageElement
  prefix?: Uint8Array
  width: number
  height: number
  reduced: boolean
  bytes: number
  key: string
}
type Job = { controller: AbortController; promise: Promise<Photo>; background: boolean }
const jobs = new Map<string, Job>()
const ready = new Map<string, Photo>()
const subscribers = new Set<() => void>()
let bytes = 0
let limit = 256 * MB
let current = ''
let facing = ''
function visible(key: string) {
  return key === current || key === facing
}
export function photoBusy() {
  return jobs.has(current) || jobs.has(facing)
}
let snapshot = { bytes, count: 0, limit }

export const photoStats = {
  snapshot: () => snapshot,
  subscribe(fn: () => void) {
    subscribers.add(fn)
    return () => {
      subscribers.delete(fn)
    }
  },
}
function publish() {
  snapshot = { bytes, count: ready.size, limit }
  for (const fn of subscribers) fn()
}
export function automaticMemory() {
  const ram = (navigator as Navigator & { deviceMemory?: number }).deviceMemory
  return ram && ram <= 2 ? 64 : ram && ram >= 8 ? 512 : 256
}
export function photoKey(e: Entry) {
  return e.scan === undefined
    ? JSON.stringify([e.url, e.size, e.modified])
    : JSON.stringify([e.url, e.scan])
}
function forget(key: string) {
  const item = ready.get(key)
  if (item) bytes -= item.bytes
  ready.delete(key)
}
function trim() {
  for (const key of ready.keys()) {
    if (bytes <= limit && ready.size <= 512) break
    if (!visible(key)) forget(key)
  }
  // The viewer still owns both pages even if their combined size exceeds the cache.
  if (bytes > limit && facing) forget(facing)
  publish()
}
export function setPhotoLimit(mb: number) {
  limit = (mb || automaticMemory()) * MB
  trim()
}
export function clearPhotoMemory() {
  for (const [key, job] of jobs)
    if (!visible(key)) {
      job.controller.abort()
      jobs.delete(key)
    }
  ready.clear()
  bytes = 0
  publish()
}
export function clearPhotos() {
  current = facing = ''
  clearPhotoMemory()
}
export function cachedPhoto(entry: Entry) {
  return ready.get(photoKey(entry))
}
// Keep the original signature probe only as long as the decoded photo lives.
export function rememberPhotoPrefix(entry: Entry, prefix?: Uint8Array) {
  if (!prefix) return
  const photo = cachedPhoto(entry)
  if (photo && !photo.prefix) photo.prefix = prefix
}
export function hasThumbnail(key: string) {
  return ready.has('thumb:' + key)
}
export function takeThumbnail(url: string) {
  const photo = ready.get('thumb:' + url)
  if (!photo || photo.node.isConnected) return
  ready.delete(photo.key)
  ready.set(photo.key, photo)
  return photo.node
}
export function rememberThumbnail(url: string, node: HTMLImageElement) {
  const key = 'thumb:' + url
  const { naturalWidth: width, naturalHeight: height } = node
  const memory = width * height * 4
  if (!memory || memory > limit / 4 || ready.get(key)?.node === node) return
  forget(key)
  ready.set(key, { key, node, width, height, bytes: memory, reduced: false })
  bytes += memory
  trim()
}

// The decoded image itself is attached to the canvas. This also reuses no-store
// responses from view-file, the sharing server and the authenticated DAV worker.
function decode(url: string, cors: 'anonymous' | undefined, signal: AbortSignal) {
  signal.throwIfAborted()
  const node = new Image()
  node.decoding = 'async'
  node.draggable = false
  // Desktop files, archive members and reduced previews are served from a
  // separate scheme that grants view-app access. Opt in before decode so
  // the same cached image is readable when white-margin cropping is enabled.
  if (cors || url.startsWith('view-file:')) node.crossOrigin = 'anonymous'
  const stop = () => node.removeAttribute('src')
  signal.addEventListener('abort', stop, { once: true })
  node.src = url
  return node
    .decode()
    .then(() => {
      signal.throwIfAborted()
      return node
    })
    .finally(() => signal.removeEventListener('abort', stop))
}

async function load(
  entry: Entry,
  signal: AbortSignal,
  background: boolean,
  cors?: 'anonymous',
  original = false,
): Promise<Photo> {
  let prefix: Uint8Array | undefined
  if (background) {
    // Keep the same signature and CORS checks used by the foreground viewer.
    prefix = await readPrefix(entry.url, signal)
    if (classifyPrefix(prefix) !== 'image') throw new Error('非图片')
    const url = new URL(entry.url)
    if (/^https?:$/.test(url.protocol) && url.origin !== location.origin) cors = 'anonymous'
  }
  const scalable =
    entry.thumbnailUrl &&
    (entry.url.startsWith('view-file:') || entry.hasDimensionsApi) &&
    /\.(?:jpe?g|png)$/i.test(entry.name)
  if (!original && scalable && !imageSizes.has(entry))
    await loadRatios([entry], signal, background ? 2 : -1)
  signal.throwIfAborted()
  const source = imageSizes.get(entry)
  const edge = Math.max(innerWidth, innerHeight) * devicePixelRatio
  const target = edge <= 1280 ? 1280 : edge <= 2048 ? 2048 : 3072
  let reduced = !!(
    !original &&
    scalable &&
    source &&
    source.width * source.height >= 16000000 &&
    Math.max(source.width, source.height) > target
  )
  const expected = source && source.width * source.height * 4
  if (background && !reduced && expected && expected > limit / 2) throw new Error('超出预加载预算')
  let node: HTMLImageElement | undefined
  if (reduced) {
    const url = new URL(entry.thumbnailUrl!)
    url.searchParams.set('preview', String(target))
    try {
      node = await decode(url.href, undefined, signal)
    } catch {
      signal.throwIfAborted()
      reduced = false
    }
  }
  node ??= await decode(entry.url, cors, signal)
  const { naturalWidth: w, naturalHeight: h } = node
  const size = reduced && source ? source : { width: w, height: h }
  imageSizes.set(entry, size)
  return { node, ...size, reduced, bytes: w * h * 4, key: photoKey(entry), prefix }
}

export function requestPhoto(
  entry: Entry,
  background = false,
  cors?: 'anonymous',
  original = false,
): Promise<Photo> {
  const key = photoKey(entry)
  const hit = ready.get(key)
  if (hit && !(original && hit.reduced)) {
    ready.delete(key)
    ready.set(key, hit)
    return Promise.resolve(hit)
  }
  const pending = jobs.get(key)
  if (pending) {
    if (!background && pending.background)
      return pending.promise.catch((error) => {
        if (pending.controller.signal.aborted || !visible(key)) throw error
        return requestPhoto(entry, false, cors, original)
      })
    return pending.promise
  }
  const controller = new AbortController()
  const promise = load(entry, controller.signal, background, cors, original)
    .then((photo) => {
      controller.signal.throwIfAborted()
      forget(key)
      // An oversized current image is owned by the viewer alone.
      if (photo.bytes <= limit) {
        ready.set(key, photo)
        bytes += photo.bytes
      }
      trim()
      return photo
    })
    .finally(() => {
      if (jobs.get(key)?.controller === controller) jobs.delete(key)
    })
  jobs.set(key, { controller, promise, background })
  return promise
}

export function focusPhoto(entry?: Entry, companion?: Entry) {
  current = entry ? photoKey(entry) : ''
  facing = companion ? photoKey(companion) : ''
  for (const key of [current, facing]) {
    const hit = ready.get(key)
    if (hit) {
      ready.delete(key)
      ready.set(key, hit)
    }
  }
  for (const [key, job] of jobs)
    if (!visible(key)) {
      job.controller.abort()
      jobs.delete(key)
    }
}

export function prefetchPhotos(entries: Entry[]) {
  let stopped = false
  let pendingKey = ''
  const timer = window.setTimeout(async () => {
    for (const entry of entries) {
      if (stopped || document.hidden || !current) return
      if (cachedPhoto(entry)) continue
      if ((entry.size ?? 0) > 128 * MB) continue
      pendingKey = photoKey(entry)
      await requestPhoto(entry, true).catch(() => {})
      pendingKey = ''
    }
  }, 180)
  return () => {
    stopped = true
    clearTimeout(timer)
    const job = jobs.get(pendingKey)
    if (job?.background && !visible(pendingKey)) {
      job.controller.abort()
      jobs.delete(pendingKey)
    }
  }
}
