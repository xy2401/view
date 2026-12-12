import { useLayoutEffect, useRef, useState, type RefObject } from 'react'
import type { FileLayout } from './Panes'

export type Proximity = 'visible' | 'near' | 'distant'
export function useThumbnailWindow(
  container: RefObject<HTMLDivElement | null>,
  bands: unknown[],
  layout: FileLayout,
  screens: number,
) {
  const [nearby, setNearby] = useState(new Map<string, Proximity>())
  const refresh = useRef<() => void>(() => {})
  useLayoutEffect(() => {
    const element = container.current
    const root = element?.closest<HTMLElement>('.file-scroll')
    if (!element || !root || layout === 'list') {
      setNearby(new Map())
      return
    }
    const mounted = new Map<HTMLElement, string>()
    const candidates = new Set<HTMLElement>()
    let observer: IntersectionObserver
    let timer = 0,
      frame = 0,
      lastTop = root.scrollTop,
      lastTime = performance.now(),
      fast = false
    function publish() {
      frame = 0
      const box = root!.getBoundingClientRect()
      const next = new Map<string, Proximity>()
      for (const tile of candidates) {
        const key = mounted.get(tile)
        if (!key) continue
        const rect = tile.getBoundingClientRect()
        const distance = Math.max(rect.top - box.bottom, box.top - rect.bottom)
        next.set(key, distance < 0 ? 'visible' : distance < box.height ? 'near' : 'distant')
      }
      const defer = fast
      setNearby((old) => {
        if (defer) {
          for (const key of next.keys()) if (!old.has(key)) next.delete(key)
        }
        if (old.size === next.size && [...old].every(([k, v]) => next.get(k) === v)) return old
        return next
      })
    }
    function schedule() {
      if (!frame) frame = requestAnimationFrame(publish)
    }
    function scroll() {
      const now = performance.now()
      const delta = Math.abs(root!.scrollTop - lastTop)
      if (delta > root!.clientHeight / 2 || delta / Math.max(1, now - lastTime) > 2.5) fast = true
      lastTop = root!.scrollTop
      lastTime = now
      clearTimeout(timer)
      timer = window.setTimeout(() => {
        fast = false
        schedule()
      }, 85)
    }
    function reset() {
      observer?.disconnect()
      observer = new IntersectionObserver(
        (list, current) => {
          if (current !== observer) return
          for (const change of list) {
            const tile = change.target as HTMLElement
            if (change.isIntersecting && mounted.has(tile)) candidates.add(tile)
            else candidates.delete(tile)
          }
          schedule()
        },
        { root, rootMargin: Math.round(screens * root!.clientHeight) + 'px 0px' },
      )
      for (const tile of mounted.keys()) observer.observe(tile)
    }
    // Keep the observer and existing image nodes alive when a band enters
    // or leaves the virtual window. Only register new tiles.
    refresh.current = () => {
      const tiles = new Set(element.querySelectorAll<HTMLElement>('[data-entry-url]'))
      for (const tile of mounted.keys())
        if (!tiles.has(tile)) {
          mounted.delete(tile)
          candidates.delete(tile)
          observer.unobserve(tile)
        }
      for (const tile of tiles) {
        if (mounted.has(tile)) continue
        mounted.set(tile, tile.dataset.entryUrl!)
        observer.observe(tile)
      }
      schedule()
    }
    reset()
    const resize = new ResizeObserver(reset)
    resize.observe(root)
    root.addEventListener('scroll', scroll, { passive: true })
    return () => {
      refresh.current = () => {}
      clearTimeout(timer)
      cancelAnimationFrame(frame)
      resize.disconnect()
      observer.disconnect()
      root.removeEventListener('scroll', scroll)
    }
  }, [container, layout, screens])
  useLayoutEffect(() => refresh.current(), [bands, layout, screens])
  return nearby
}
