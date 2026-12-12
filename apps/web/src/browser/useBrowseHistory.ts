import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { Entry } from '../sources'
import { restoreOrder, type FileOrder, type FileQuery } from '../sources/fileQuery'
import type { FileLayout } from './Panes'
import { isVirtual } from '../sources/browserFiles'
import { addressOf, type Directory } from './navigation'

export type Section = 'home' | 'sharing' | 'favorites' | 'history'
type Page = { directory: Directory | null; section: Section; query: FileQuery; layout: FileLayout }
export type Visit = Page & { top: number; selected?: string }
type View = { top: number; layout: FileLayout; order: FileOrder }
const viewKey = 'view.directory-positions.v1'

function key(directory: Directory) {
  if (isVirtual(directory.place)) return null
  const address = addressOf(directory)
  if (directory.place.kind !== 'local' && new URL(address).search) return null
  return directory.place.kind + ':' + address
}

function readViews(): Map<string, View> {
  try {
    return new Map(JSON.parse(localStorage.getItem(viewKey) ?? '[]'))
  } catch {
    return new Map()
  }
}

function savedView(dir: Directory) {
  const id = key(dir)
  const view = id && readViews().get(id)
  if (
    !view ||
    !Number.isFinite(view.top) ||
    view.top < 0 ||
    !['list', 'grid', 'masonry'].includes(view.layout)
  )
    return
  return { top: view.top, layout: view.layout, ...restoreOrder(view) }
}

function persist(visit: Visit) {
  if (!visit.directory) return
  const id = key(visit.directory)
  if (!id) return
  const { text, kind, recursive, sort, descending } = visit.query
  const views = readViews()
  const top = text || kind !== 'all' || recursive ? 0 : visit.top
  views.delete(id)
  views.set(id, { top, layout: visit.layout, order: { sort, descending } })
  try {
    localStorage.setItem(viewKey, JSON.stringify([...views].slice(-100)))
  } catch {
    /* Storage is optional. */
  }
}

// The two navigation stacks are tab-local. Never persist an entry's transient
// DAV handle, an Electron grant, a recursive query or the directory contents.
export function useBrowseHistory(page: Page, selected: Entry | null, ready: boolean) {
  const current = useRef({ page, selected, ready })
  const back = useRef<Visit[]>([])
  const forward = useRef<Visit[]>([])
  const returning = useRef<{ top: number; selected?: string } | null>(null)
  const [, update] = useState(0)
  useLayoutEffect(() => {
    current.current = { page, selected, ready }
  })
  const capture = useCallback(() => {
    const { page, selected, ready } = current.current
    const visit = {
      ...page,
      selected: selected?.sourceUrl ?? selected?.url,
      top: document.querySelector('.file-scroll')?.scrollTop ?? 0,
    }
    if (ready) persist(visit)
    return visit
  }, [])
  useEffect(() => {
    const save = () => capture()
    window.addEventListener('pagehide', save)
    return () => window.removeEventListener('pagehide', save)
  }, [capture])
  const leave = useCallback(
    (dir: Directory | null, section: Section, visit?: Visit) => {
      if (!visit) {
        const old = capture()
        if (
          old.section !== section ||
          old.directory?.trail.at(-1)?.url !== dir?.trail.at(-1)?.url ||
          old.directory?.place.kind !== dir?.place.kind
        ) {
          back.current.push(old)
          if (back.current.length > 100) back.current.shift()
          forward.current = []
          update((n) => n + 1)
        }
      }
      const view = dir && !visit ? savedView(dir) : undefined
      // Filters and selected files stay in this tab. A return via the
      // address bar or the parent button should work like Back.
      const previous =
        dir && !visit
          ? [...back.current]
              .reverse()
              .find(
                (item) =>
                  item.directory?.place.kind === dir.place.kind &&
                  item.directory.trail.at(-1)?.url === dir.trail.at(-1)?.url,
              )
          : undefined
      returning.current = visit ?? previous ?? view ?? null
      return previous
        ? { ...view, query: previous.query, layout: previous.layout }
        : { ...view, query: undefined }
    },
    [capture],
  )
  function move(direction: 'back' | 'forward') {
    const from = direction === 'back' ? back : forward
    const to = direction === 'back' ? forward : back
    const visit = from.current.pop()
    if (!visit) return
    to.current.push(capture())
    update((n) => n + 1)
    return visit
  }
  const reset = useCallback(() => {
    back.current = []
    forward.current = []
    returning.current = null
    update((n) => n + 1)
  }, [])
  return {
    canBack: !!back.current.length,
    canForward: !!forward.current.length,
    leave,
    move,
    returning,
    reset,
  }
}

export function clearViews() {
  try {
    localStorage.removeItem(viewKey)
  } catch {
    /* unavailable */
  }
}
