import { useCallback, useEffect, useRef, useState } from 'react'
import { mediaKind, type ObservedKinds } from '../sources/fileQuery'
import { listEntries, type Entry, type LocationRef, type Place } from '../sources'

export type FeedKind = 'image' | 'video' | 'audio'
export type FeedStart = { entry: Entry; siblings: Entry[]; folder: string }
export type FeedItem = FeedStart & { kind: FeedKind }

export function asMedia(item: FeedStart, observed: ObservedKinds): FeedItem | null {
  const kind = observed.get(item.entry) ?? mediaKind(item.entry.name)
  return !item.entry.directory && (kind === 'image' || kind === 'video' || kind === 'audio')
    ? { ...item, kind }
    : null
}

// Keep this scan independent of the expanded tree. Only the active player reads subtitles.
export function useMediaFeed(
  place: Place,
  root: LocationRef,
  entries: Entry[],
  deep: boolean,
  observed: ObservedKinds,
  onUnauthorized: () => void,
) {
  const [result, setResult] = useState({
    items: [] as FeedItem[],
    loading: true,
    more: true,
    skipped: 0,
  })
  const read = useRef<(all: boolean) => void>(() => {})
  const readMore = useCallback((all = false) => read.current(all), [])
  useEffect(() => {
    const controller = new AbortController()
    const { signal } = controller
    const pending: { location: Entry; path: string }[] = []
    const seen = new Set([root.url])
    const items: FeedItem[] = []
    let skipped = 0
    function collect(siblings: Entry[], folder: string) {
      for (const entry of siblings) {
        if (seen.has(entry.url)) continue
        seen.add(entry.url)
        if (entry.directory) {
          if (deep) pending.push({ location: entry, path: folder + ' / ' + entry.name })
        } else {
          const item = asMedia({ entry, siblings, folder }, observed)
          if (item) items.push(item)
        }
      }
    }
    collect(entries, root.name)
    let offset = 0
    let scanning = false
    function publish() {
      setResult({ items: items.slice(), loading: scanning, more: offset < pending.length, skipped })
    }
    publish()
    // A normal request reads just one more folder. Explicit scans can fill
    // the whole queue, but publish at most once per frame on fast disks.
    read.current = async (all) => {
      if (scanning || signal.aborted || offset >= pending.length) return
      scanning = true
      setResult((prev) => ({ ...prev, loading: true }))
      const started = performance.now()
      do {
        const batch = pending.slice(offset, offset + (all ? 4 : 1))
        offset += batch.length
        const groups = await Promise.all(
          batch.map(async ({ location }) => {
            try {
              return await listEntries(place, location.url, signal)
            } catch (err) {
              if (
                !signal.aborted &&
                place.kind === 'hosted' &&
                err instanceof Error &&
                'status' in err &&
                err.status === 401
              ) {
                controller.abort()
                onUnauthorized()
              }
              skipped++
              return []
            }
          }),
        )
        if (signal.aborted) return
        groups.forEach((group, i) => collect(group, batch[i].path))
      } while (
        offset < pending.length &&
        performance.now() - started < 100 &&
        (all || items.length === 0)
      )
      scanning = false
      publish()
    }
    return () => controller.abort()
  }, [place, root, entries, deep, observed, onUnauthorized])
  return { ...result, readMore }
}
