import {
  useEffectEvent,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from 'react'
import type { TreeRow } from './useTree'
import { knownRatio, loadRatios, rememberRatio } from '../sources/imageDimensions'
import { packPhotos } from './packPhotos'

// Show the first layout promptly. Only unresolved slots may change later,
// and the thumbnails currently being fetched should settle as a batch.
export function MasonryBlock({
  rows,
  columns,
  maxHeight,
  ratios,
  nearby,
  priority,
  waitForPrevious,
  onReady,
  render,
}: {
  rows: TreeRow[]
  columns: number
  maxHeight?: number
  ratios?: number[]
  nearby: ReadonlyMap<string, unknown>
  priority: number
  waitForPrevious: boolean
  onReady: (ratios: number[]) => void
  render: (
    row: TreeRow,
    style: CSSProperties,
    onRatio: (heightOverWidth: number) => void,
    fallback: boolean,
  ) => ReactNode
}) {
  const failed = useRef(new WeakSet<TreeRow>())
  const loading = useRef(true)
  const correction = useRef<number | undefined>(undefined)
  const pending = !ratios
  const active = priority >= 0 && (pending || ratios.includes(0))
  function finish(force = false) {
    if (!active) return
    const values = rows.map(({ entry }, i) => ratios?.[i] || knownRatio(entry) || 0)
    if (ratios && !values.some((value, i) => value && !ratios[i])) return
    const waiting = values.some(
      (value, i) =>
        !value && !failed.current.has(rows[i]) && (pending || nearby.has(rows[i].entry.url)),
    )
    clearTimeout(correction.current)
    if (force || !waiting) onReady(values)
    else if (ratios) {
      // An unresponsive image must not hold the other decoded sizes indefinitely.
      correction.current = window.setTimeout(() => settle(true), 700)
    }
  }
  const settle = useEffectEvent(finish)
  const getPriority = useEffectEvent(() => priority)
  const probeMissing = useEffectEvent(async (signal: AbortSignal) => {
    const missing = rows.filter((row, i) => !ratios?.[i] && !failed.current.has(row))
    if (missing.length) await loadRatios(missing.map((row) => row.entry), signal, priority)
  })
  useLayoutEffect(() => {
    if (!active) return
    const controller = new AbortController()
    const { signal } = controller
    loading.current = true
    // Give the viewport a head start, then the next screen in the direction
    // of travel. A slow device or one broken file must not hide a whole wall.
    const start = () => {
      if (signal.aborted) return
      void probeMissing(signal).finally(() => {
        if (signal.aborted) return
        loading.current = false
        settle()
      })
    }
    const wait = getPriority() * 45
    const timer = wait ? window.setTimeout(start, wait) : undefined
    if (!wait) queueMicrotask(start)
    return () => {
      clearTimeout(timer)
      controller.abort()
      loading.current = false
    }
  }, [rows, active])

  // Revealing placeholders must not abort a slow metadata request. After that
  // first paint, off-screen tiles that were never requested cannot block a fit.
  useLayoutEffect(() => {
    if (!active || !pending) return
    const deadline = window.setTimeout(() => settle(true), 300)
    return () => clearTimeout(deadline)
  }, [rows, active, pending])
  useLayoutEffect(() => {
    if (!active || pending) return
    settle()
    return () => clearTimeout(correction.current)
  }, [rows, active, pending, nearby])

  // Small tiles can fit several groups on screen. Resolve them concurrently
  // but only reveal new ones once the top edge above them has settled.
  const [shown, setShown] = useState<TreeRow[]>()
  const hidden = pending || (waitForPrevious && shown !== rows)
  useLayoutEffect(() => {
    if (!hidden) setShown(rows)
  }, [hidden, rows])

  const count = Math.min(columns, rows.length)
  const { tiles, heights, edges, width } = useMemo(
    () => packPhotos(ratios ?? Array(rows.length).fill(1), count),
    [ratios, rows.length, count],
  )
  const aspectRatio = pending ? (count * count) / rows.length : width
  return (
    <div
      className="masonry-block"
      data-pending={hidden || undefined}
      style={{ aspectRatio, maxWidth: maxHeight ? maxHeight * aspectRatio : undefined }}
    >
      {tiles.map(({ column, top, height }, i) => {
        const row = rows[i]
        const style = {
          left: (100 * edges[column]) / width + '%',
          right: 100 * (1 - edges[column + 1] / width) + '%',
          top: (100 * top) / heights[column] + '%',
          bottom: 100 * (1 - (top + height) / heights[column]) + '%',
        }
        return render(
          row,
          style,
          (ratio) => {
            if (ratio) rememberRatio(row.entry, ratio)
            else failed.current.add(row)
            if (ratios ? !ratios[i] : !loading.current) finish()
          },
          ratios?.[i] === 0,
        )
      })}
    </div>
  )
}

// Rows have different heights, so moving by a fixed number of items can skip
// the photo directly above or below. Prefer the closest edge in the key direction.
export function masonryNeighbor(
  buttons: HTMLButtonElement[],
  current: HTMLButtonElement,
  key: string,
) {
  const vertical = key === 'ArrowUp' || key === 'ArrowDown'
  const forward = key === 'ArrowRight' || key === 'ArrowDown'
  const start = vertical ? 'top' : 'left'
  const end = vertical ? 'bottom' : 'right'
  const crossStart = vertical ? 'left' : 'top'
  const crossEnd = vertical ? 'right' : 'bottom'
  const origin = current.getBoundingClientRect()
  const center = (origin[crossStart] + origin[crossEnd]) / 2
  let best: HTMLButtonElement | undefined
  let distance = Infinity
  for (const button of buttons) {
    if (button === current) continue
    const rect = button.getBoundingClientRect()
    const gap = forward ? rect[start] - origin[end] : origin[start] - rect[end]
    if (gap < -1) continue
    const offset = Math.max(0, rect[crossStart] - center, center - rect[crossEnd])
    const score = gap + 2 * offset
    if (score < distance) {
      distance = score
      best = button
    }
  }
  return best
}
