import { useEffect, useState } from 'react'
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
  const [result, setResult] = useState<{ items: FeedItem[]; loading: boolean; skipped: number }>({
    items: [],
    loading: true,
    skipped: 0,
  })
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
    async function scan() {
      collect(entries, root.name)
      let offset = 0
      let lastUpdate = -Infinity
      while (!signal.aborted) {
        // Fast local trees can finish hundreds of directories in a single frame.
        const now = performance.now()
        if (offset >= pending.length || now - lastUpdate >= 120) {
          setResult({ items: items.slice(), loading: offset < pending.length, skipped })
          lastUpdate = now
        }
        if (offset >= pending.length) return
        const batch = pending.slice(offset, offset + 4)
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
      }
    }
    void scan()
    return () => controller.abort()
  }, [place, root, entries, deep, observed, onUnauthorized])
  return result
}
