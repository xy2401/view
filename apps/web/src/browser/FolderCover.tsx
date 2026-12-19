import { memo, useEffect, useMemo, useState, useSyncExternalStore } from 'react'
import { Folder, Images } from 'lucide-react'
import { listEntries, type Entry, type Place } from '../sources'
import { mediaKind } from '../sources/fileQuery'
import { coverCandidates, defaultCoverRules } from '../../../desktop/src/sharing/cover-rules.mjs'
import { documentType, isDocument } from '../../../desktop/src/sharing/document-types.mjs'
import { parseAutoindex } from '../sources/remote'
import { archiveFolder } from '../sources/archive'
import { hasThumbnail, photoKey } from '../viewers/photoCache'
import { CachedThumbnail } from './CachedThumbnail'
import type { Proximity } from './useThumbnailWindow'

type Summary = {
  images: number; videos: number; audio?: number; documents?: number; archives?: number
  urls: string[]; picked?: Entry[]; books?: Entry[]
}
const saved = new WeakMap<Entry, { until: number; value: Summary; choice?: string; rules: string }>()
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

function urlsFromNames(entry: Entry, summary: { images: number; videos: number; audio?: number; documents?: number; archives?: number; names: string[]; original?: boolean }) {
  return {
    images: summary.images,
    videos: summary.videos,
    audio: summary.audio,
    documents: summary.documents,
    archives: summary.archives,
    urls: summary.names
      .slice(0, 4)
      .filter((name) => name.split('/').every((part) => part && part !== '.' && part !== '..' && !part.includes('\\')))
      .map((name) => entry.url + name.split('/').map(encodeURIComponent).join('/') + (summary.original ? '' : '?thumbnail=1')),
  }
}

async function readCover(place: Place, entry: Entry, signal: AbortSignal, rules: string, choice?: string) {
  if (place.kind === 'local' && window.viewDesktop?.folderCover) {
    const summary = await window.viewDesktop.folderCover(entry.url, rules)
    if (!summary) throw new Error('封面不可用')
    return urlsFromNames(entry, summary)
  }
  let entries: Entry[]
  if (place.kind === 'hosted') {
    const res = await fetch(new URL('?cover=1', entry.url), {
      signal,
      headers: rules === defaultCoverRules ? undefined : { 'X-View-Cover-Rules': encodeURIComponent(rules) },
      redirect: 'error',
      cache: 'no-store',
    })
    if (!res.ok) throw new Error('封面不可用')
    if (res.headers.get('content-type')?.includes('application/json'))
      return urlsFromNames(entry, await res.json())
    entries = parseAutoindex(await res.text(), new URL(entry.url), true)
  } else entries = await listEntries(place, entry.url, signal)
  const files = entries.filter((e) => !e.directory)
  const photos = files.filter((e) => {
    const type = documentType(e.name)
    return mediaKind(e) === 'image' || (type !== 'archiveCover' && !isDocument(e.name) &&
      ((e.thumbnailUrl && mediaKind(e) === 'other') || (type && e.url.startsWith('blob:'))))
  })
  const archives = files.filter((e) => (e.thumbnailUrl || e.url.startsWith('blob:')) && documentType(e.name) === 'archiveCover')
  const documents = files.filter((e) => (e.thumbnailUrl || e.url.startsWith('blob:')) && isDocument(e.name))
  const videos = files.filter((e) => mediaKind(e) === 'video')
  const tracks = files.filter((e) => mediaKind(e) === 'audio')
  const available = tracks.filter((e) => e.thumbnailUrl || e.url.startsWith('blob:')).slice(0, 3)
  const fallback = tracks.length && !videos.length ? available
    : photos.length ? [] : videos.filter((e) => e.thumbnailUrl)
  const books = !photos.length && !videos.length && !tracks.length
  const candidates = coverCandidates(books ? [...documents, ...archives] : photos, rules, fallback, (item) => item.name)
  const pinned =
    choice &&
    photos.find((e) => new URL(e.sourceUrl ?? e.url).pathname.split('/').at(-1) === choice)
  return {
    images: photos.length,
    videos: videos.length,
    audio: tracks.length,
    documents: documents.length,
    archives: archives.length,
    books: candidates.filter((e) => !e.thumbnailUrl && documentType(e.name) && mediaKind(e) !== 'image'),
    picked: available.filter((e) => !e.thumbnailUrl),
    urls: (pinned ? [pinned] : candidates).map((e) => e.thumbnailUrl ?? e.url),
  }
}

const foreground = new Set<() => void>()
const background = new Set<() => void>()
let active = 0
function pump() {
  while (active < 2 && (foreground.size || background.size)) {
    const queue = foreground.size ? foreground : background
    const next = queue.values().next().value!
    queue.delete(next)
    active++
    next()
  }
}

export const FolderCover = memo(function FolderCover({
  place,
  entry: source,
  priority,
  mode,
  rules,
  profile,
}: {
  place: Place
  entry: Entry
  priority?: Proximity | 'cached'
  mode: 'first' | 'four'
  rules: string
  profile?: string
}) {
  const entry = useMemo(() => source.directory ? source : archiveFolder(source), [source])
  const choice = useChoice(place, entry.url)
  const local = place.kind === 'local' || place.kind === 'hosted'
  const listingChoice = local ? undefined : choice
  // Expiry schedules a background refresh. Keep showing the previous cover in
  // the meantime, including on the first render after a virtual row remounts.
  const [result, setResult] = useState(() => {
    const hit = saved.get(source)
    return hit?.rules === rules && hit.choice === listingChoice ? hit.value : undefined
  })
  const [failed, setFailed] = useState<Set<string>>(() => new Set())
  useEffect(() => {
    if (!priority || priority === 'cached') return
    const hit = saved.get(source)
    if (hit && hit.until > Date.now() && hit.choice === listingChoice && hit.rules === rules) {
      setResult(hit.value)
      return
    }
    const queue = priority === 'visible' ? foreground : background
    const controller = new AbortController()
    const start = () => {
      void readCover(place, entry, controller.signal, rules, listingChoice)
        .then((value) => {
          if (controller.signal.aborted) return
          saved.set(source, { until: Date.now() + 30000, value, choice: listingChoice, rules })
          setFailed((old) => old.size ? new Set() : old)
          setResult(value)
        })
        .catch(() => {})
        .finally(() => {
          active--
          pump()
        })
    }
    // Give newly visible rows first access to the two directory readers.
    const delay = priority === 'visible' ? 0 : priority === 'near' ? 180 : 360
    const timer = setTimeout(() => {
      queue.add(start)
      pump()
    }, delay)
    return () => {
      clearTimeout(timer)
      queue.delete(start)
      controller.abort()
    }
  }, [priority, source, entry, place, listingChoice, rules])
  const pinned =
    local && choice && /^(?!\.{1,2}$)[^/\\?#]+$/.test(choice)
      ? entry.url + choice + '?thumbnail=1'
      : undefined
  const images = useMemo(() => {
    const candidates = pinned && !failed.has(pinned) ? [pinned] : result?.urls ?? []
    const version = photoKey(source)
    return candidates
      .filter((url) => !failed.has(url))
      .slice(0, mode === 'four' && !(result?.audio && !result.videos) ? 4 : 1)
      .map((url) => {
        const base = profile && local && url.includes('?')
          ? url + '&profile=' + encodeURIComponent(profile)
          : url
        const archive = documentType(new URL(url).pathname) === 'archiveCover'
          || result?.books?.some((e) => e.url === url && documentType(e.name) === 'archiveCover')
        const src = archive && local && base.includes('?') ? base + '&rules=' + encodeURIComponent(rules) : base
        return { url, src, key: JSON.stringify([version, src, archive ? rules : undefined]) }
      })
  }, [source, pinned, failed, result, mode, profile, local, rules])
  // Keep the mosaic geometry if only some of its images survived memory eviction.
  const show = priority && images.length > 0 &&
    (priority !== 'cached' || images.some(({ key }) => hasThumbnail(key)))
  return (
    <>
      <span className="folder-art" data-count={show ? images.length : 0}>
        {show ? (
          images.map(({ url, src, key }) => (
            priority === 'cached' && !hasThumbnail(key) ? (
              <span key={key} />
            ) : (
              <CachedThumbnail
                key={key}
                source={src}
                audio={result?.picked?.find((e) => e.url === url)}
                documentEntry={result?.books?.find((e) => e.url === url)}
                rules={rules}
                cacheKey={key}
                priority={priority === 'cached' ? 'visible' : priority}
                failed={() => setFailed((current) => new Set(current).add(url))}
              />
            )
          ))
        ) : (
          <Folder />
        )}
      </span>
      <span className="folder-caption">
        {show && <Folder aria-hidden="true" />}
        <span>{entry.name}</span>
        <small>
          {result?.documents || result?.audio || result?.archives
            ? [result.audio && result.audio + ' 首音频', result.videos && result.videos + ' 个视频',
                result.images && result.images + ' 张图片', result.documents && result.documents + ' 个文档',
                result.archives && result.archives + ' 个压缩包'].filter(Boolean).join(' · ')
            : entry.archiveRoot
              ? result?.images ? result.images + ' 张图片' : '压缩包'
              : result ? result.images + ' 张图片 · ' + result.videos + ' 个视频' : '文件夹'}
        </small>
      </span>
    </>
  )
})
