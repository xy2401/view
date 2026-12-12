import { isVirtual } from '../sources/browserFiles'
import { useEffect, useRef } from 'react'
import { initialQuery, restoreOrder } from '../sources/fileQuery'
import type { Entry, Place } from '../sources'
import type { Visit } from './useBrowseHistory'
import { addressOf, findDirectory, type Directory } from './navigation'

const key = (mode: string) => 'view.workspace.v1.' + mode
export function clearWorkspace(mode: string) {
  try {
    localStorage.removeItem(key(mode))
  } catch {
    /* optional */
  }
  if (mode === 'desktop') void window.viewDesktop?.rememberWorkspace?.(null).catch(() => {})
}

export async function loadWorkspace(mode: string, places: Place[]): Promise<Visit | undefined> {
  try {
    const state = JSON.parse(localStorage.getItem(key(mode)) ?? 'null')
    if (
      !state ||
      typeof state.folder !== 'string' ||
      typeof state.root !== 'string' ||
      !['list', 'grid', 'masonry'].includes(state.layout)
    )
      return
    let place = places.find((p) => (p.localPath ?? p.url) === state.root && p.kind === state.kind)
    if (!place && mode === 'desktop' && state.kind === 'local') {
      const root = await window.viewDesktop?.restoreWorkspace?.()
      if (root && root.localPath === state.root) place = { ...root, kind: 'local' }
    }
    if (!place) return
    const directory = findDirectory(state.folder, [place])
    if (!directory) return
    const selected =
      typeof state.name === 'string' && !/[/\\]/.test(state.name)
        ? new URL(
            encodeURIComponent(state.name) + (state.directory ? '/' : ''),
            directory.trail.at(-1)!.url,
          ).href
        : undefined
    return {
      directory,
      selected,
      section: 'home',
      layout: state.layout,
      top: Number.isFinite(state.top) ? Math.max(state.top, 0) : 0,
      query: {
        ...initialQuery,
        ...restoreOrder(state),
      },
    }
  } catch {
    // Invalid or expired locations should not prevent startup.
  }
}

export function useWorkspace(
  mode: string | null,
  enabled: boolean,
  ready: boolean,
  { directory, layout, query }: Pick<Visit, 'directory' | 'layout' | 'query'>,
  selected: Entry | null,
  parents?: Directory['trail'],
) {
  const root = ready && directory?.place.kind === 'local' ? directory.place.url : null
  const last = useRef<string | null>(null)
  useEffect(() => {
    if (!mode) return
    if (!enabled) {
      clearWorkspace(mode)
      last.current = null
    } else if (root && root !== last.current) {
      last.current = root
      void window.viewDesktop?.rememberWorkspace?.(root).catch(() => {
        last.current = null
      })
    } else if (!ready) last.current = null
  }, [root, enabled, mode, ready])

  useEffect(() => {
    if (!enabled || !ready || !directory || !mode) return
    const { place, trail } = directory
    if (isVirtual(place) || (place.kind === 'local' && !place.localPath)) return
    const path = parents?.length ? [...trail, ...parents] : trail
    if (
      place.kind !== 'local' &&
      path.some(({ url }) => {
        const link = new URL(url)
        return (
          !/^https?:$/.test(link.protocol) ||
          link.search ||
          link.hash ||
          link.username ||
          link.password
        )
      })
    )
      return
    const list = document.querySelector('.file-scroll')
    const state = {
      root: place.localPath ?? place.url,
      kind: place.kind,
      folder: addressOf({ place, trail: path }),
      name: selected?.name,
      directory: selected?.directory,
      layout,
      order: { sort: query.sort, descending: query.descending },
    }
    let timer: number
    function save() {
      const top =
        parents?.length || query.text || query.kind !== 'all' || query.recursive
          ? 0
          : (list?.scrollTop ?? 0)
      try {
        localStorage.setItem(key(mode!), JSON.stringify({ ...state, top }))
      } catch {
        /* optional */
      }
    }
    function scroll() {
      clearTimeout(timer)
      timer = window.setTimeout(save, 150)
    }
    save()
    list?.addEventListener('scroll', scroll)
    window.addEventListener('pagehide', save)
    return () => {
      clearTimeout(timer)
      list?.removeEventListener('scroll', scroll)
      window.removeEventListener('pagehide', save)
    }
  }, [mode, enabled, directory, selected, parents, layout, query, ready])
}
