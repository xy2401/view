import { useEffect, useState, useSyncExternalStore } from 'react'
import { Folder, Images } from 'lucide-react'
import { listEntries, type Entry, type Place } from '../sources'
import { mediaKind } from '../sources/fileQuery'
import { parseAutoindex } from '../sources/remote'

type Summary = { images: number; videos: number; urls: string[] }
const saved = new WeakMap<Entry, { until: number; value: Summary }>()
const storage = 'view.folderCovers.v1'
const listeners = new Set<() => void>()
function subscribe(fn: () => void) {
  listeners.add(fn)
  return () => {
    listeners.delete(fn)
  }
}
function readChoices(): Map<string, string> {
  try {
    return new Map(JSON.parse(localStorage.getItem(storage) ?? '[]'))
  } catch {
    return new Map()
  }
}
let choices = readChoices()

// This choice belongs to the browsing device. Never put a DAV handle, an
// access token or a signed URL in persistent settings.
function folderKey(place: Place, folder: string) {
  const url = new URL(folder)
  if (url.search || url.hash || url.username || url.password) return ''
  if (place.kind === 'local') {
    const root = (place.localPath ?? place.name).replaceAll('\\', '/').replace(/\/+$/, '')
    const relative = url.pathname.slice(new URL(place.url).pathname.length)
    return 'local/' + root + '/' + decodeURIComponent(relative)
  }
  return place.kind + '/' + url.origin + url.pathname
}
function useChoice(place: Place, folder: string) {
  const key = folderKey(place, folder)
  return useSyncExternalStore(subscribe, () => choices.get(key))
}

export function ChooseCover({ place, entry }: { place: Place; entry: Entry }) {
  const url = new URL(entry.sourceUrl ?? entry.url)
  const folder = /^(https?|view-file):$/.test(url.protocol) ? new URL('.', url).href : place.url
  const name = url.pathname.split('/').at(-1)!
  const selected = useChoice(place, folder) === name
  if (
    !/^(https?|view-file):$/.test(url.protocol) ||
    !name ||
    url.search ||
    url.hash ||
    ((place.kind === 'local' || place.kind === 'hosted') && !entry.thumbnailUrl)
  )
    return null
  const label = selected ? '恢复自动封面' : '设为文件夹封面'
  return (
    <button
      className="icon-btn"
      title={label}
      aria-label={label}
      aria-pressed={selected}
      onClick={() => {
        const key = folderKey(place, folder)
        if (!key) return
        choices.delete(key)
        if (!selected) choices.set(key, name)
        if (choices.size > 500) choices.delete(choices.keys().next().value!)
        try {
          localStorage.setItem(storage, JSON.stringify([...choices]))
        } catch {
          /* keep this session */
        }
        for (const notify of listeners) notify()
      }}
    >
      <Images />
    </button>
  )
}

function urlsFromNames(entry: Entry, summary: { images: number; videos: number; names: string[] }) {
  return {
    images: summary.images,
    videos: summary.videos,
    urls: summary.names
      .slice(0, 4)
      .filter((n) => n !== '.' && n !== '..' && !n.includes('/'))
      .map((name) => entry.url + encodeURIComponent(name) + '?thumbnail=1'),
  }
}

async function readCover(place: Place, entry: Entry, signal: AbortSignal, choice?: string) {
  if (place.kind === 'local' && window.viewDesktop?.folderCover) {
    const summary = await window.viewDesktop.folderCover(entry.url)
    if (!summary) throw new Error('封面不可用')
    return urlsFromNames(entry, summary)
  }
  let entries: Entry[]
  if (place.kind === 'hosted') {
    const res = await fetch(new URL('?cover=1', entry.url), {
      signal,
      redirect: 'error',
      cache: 'no-store',
    })
    if (!res.ok) throw new Error('封面不可用')
    if (res.headers.get('content-type')?.includes('application/json'))
      return urlsFromNames(entry, await res.json())
    entries = parseAutoindex(await res.text(), new URL(entry.url), true)
  } else entries = await listEntries(place, entry.url, signal)
  const files = entries.filter((e) => !e.directory)
  const photos = files.filter(
    (e) => mediaKind(e.name) === 'image' || (e.thumbnailUrl && mediaKind(e.name) !== 'video'),
  )
  const videos = files.filter((e) => mediaKind(e.name) === 'video')
  const candidates = photos.length ? photos : videos.filter((e) => e.thumbnailUrl)
  const pinned =
    choice &&
    photos.find((e) => new URL(e.sourceUrl ?? e.url).pathname.split('/').at(-1) === choice)
  return {
    images: photos.length,
    videos: videos.length,
    urls: (pinned ? [pinned] : candidates.slice(0, 4)).map((e) => e.thumbnailUrl ?? e.url),
  }
}

const queue = new Set<() => void>()
let active = 0
function pump() {
  while (active < 2 && queue.size) {
    const next = queue.values().next().value!
    queue.delete(next)
    active++
    next()
  }
}

export function FolderCover({
  place,
  entry,
  visible,
  mode,
  profile,
}: {
  place: Place
  entry: Entry
  visible: boolean
  mode: 'first' | 'four'
  profile?: string
}) {
  const choice = useChoice(place, entry.url)
  const [result, setResult] = useState<Summary>()
  const [failed, setFailed] = useState<Set<string>>(() => new Set())
  const local = place.kind === 'local' || place.kind === 'hosted'
  useEffect(() => {
    if (!visible) return
    const hit = saved.get(entry)
    if (hit && hit.until > Date.now() && local) {
      setResult(hit.value)
      return
    }
    const controller = new AbortController()
    const start = () => {
      void readCover(place, entry, controller.signal, choice)
        .then((value) => {
          if (controller.signal.aborted) return
          if (local) saved.set(entry, { until: Date.now() + 30000, value })
          setResult(value)
        })
        .catch(() => {})
        .finally(() => {
          active--
          pump()
        })
    }
    const timer = setTimeout(() => {
      queue.add(start)
      pump()
    }, 100)
    return () => {
      clearTimeout(timer)
      queue.delete(start)
      controller.abort()
    }
  }, [visible, entry, place, choice, local])
  const pinned =
    local && choice && /^(?!\.{1,2}$)[^/\\?#]+$/.test(choice)
      ? entry.url + choice + '?thumbnail=1'
      : undefined
  const urls = !visible
    ? []
    : (pinned && !failed.has(pinned)
        ? [pinned]
        : (result?.urls ?? []).filter((url) => !failed.has(url))
      ).slice(0, mode === 'four' ? 4 : 1)
  return (
    <>
      <span className="folder-art" data-count={urls.length}>
        {urls.length ? (
          urls.map((url) => (
            <img
              key={url}
              alt=""
              decoding="async"
              loading="lazy"
              fetchPriority="low"
              src={profile && local ? url + '&profile=' + encodeURIComponent(profile) : url}
              onError={() => setFailed((current) => new Set(current).add(url))}
            />
          ))
        ) : (
          <Folder />
        )}
      </span>
      <span className="folder-caption">
        {urls.length > 0 && <Folder aria-hidden="true" />}
        <span>{entry.name}</span>
        <small>
          {result ? result.images + ' 张图片 · ' + result.videos + ' 个视频' : '文件夹'}
        </small>
      </span>
    </>
  )
}
