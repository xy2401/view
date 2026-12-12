import { useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from 'react'
import { Minus, Plus } from 'lucide-react'
import type { FileLayout } from './Panes'

const minGrid = 50
const maxGrid = 300
const defaultWidth = 150
const maxColumns = 24
const clamp = (n: number, min: number, max: number) => Math.max(min, Math.min(n, max))

export const defaultSizes = { grid: 100, masonry: defaultWidth }
type Sizes = typeof defaultSizes

export function savedSizes(value?: Partial<Sizes>): Sizes {
  const grid = value?.grid
  const masonry = value?.masonry
  return {
    grid:
      typeof grid === 'number' && Number.isFinite(grid)
        ? clamp(Math.round(grid / 5) * 5, minGrid, maxGrid)
        : defaultSizes.grid,
    masonry:
      typeof masonry === 'number' && Number.isFinite(masonry) && masonry > 0
        ? masonry
        : defaultWidth,
  }
}

// Preserve the position of the photo under the pointer, or a visible photo when
// using the slider. Reflow changes both the row number and the height of the tile.
function zoomAnchor(scroll: HTMLDivElement, event?: WheelEvent) {
  const bounds = scroll.getBoundingClientRect()
  const pointed = (event?.target as Element | null)?.closest<HTMLElement>('[data-entry-url]')
  if (!pointed && scroll.scrollTop === 0) return null
  const selected = scroll.querySelector<HTMLElement>('[data-entry-url].selected')
  const visible = (node: HTMLElement) => {
    const rect = node.getBoundingClientRect()
    return rect.bottom > bounds.top && rect.top < bounds.bottom
  }
  const tile =
    pointed ??
    (selected && visible(selected)
      ? selected
      : Array.from(scroll.querySelectorAll<HTMLElement>('[data-entry-url]')).find(visible))
  if (!tile) return null
  const rect = tile.getBoundingClientRect()
  const y = pointed && event ? event.clientY : Math.max(bounds.top, rect.top)
  const fraction = (y - rect.top) / rect.height
  return () => {
    if (!scroll.contains(tile)) return
    const next = tile.getBoundingClientRect()
    scroll.scrollTop += next.top + next.height * fraction - y
  }
}

export function useThumbnailZoom(
  layout: FileLayout,
  largestAlbum: number,
  sizes: Sizes,
  update: (change: (previous: Sizes) => Sizes) => void,
) {
  const [scroll, setScroll] = useState<HTMLDivElement | null>(null)
  const [width, setWidth] = useState(450)
  const restore = useRef<(() => void) | null>(null)
  const masonry = layout === 'masonry'
  const enabled = layout !== 'list'
  useLayoutEffect(() => {
    if (!masonry || !scroll) return
    const measure = () => {
      // Include the scrollbar so appearing or disappearing scrollbars cannot flip the column count.
      if (scroll.offsetWidth) setWidth(scroll.offsetWidth)
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(scroll)
    return () => observer.disconnect()
  }, [masonry, scroll])

  const limit = Math.max(1, Math.min(Math.floor(width / 60), maxColumns, largestAlbum))
  const count = (target: number) => clamp(Math.round(width / target), 1, limit)
  const columns = count(sizes.masonry)
  // Moving right always enlarges photos. Store the preferred width, so resizing
  // a pane can still add or remove entire columns without leaving empty space.
  const min = masonry ? 1 : minGrid
  const max = masonry ? limit : maxGrid
  const value = masonry ? limit + 1 - columns : sizes.grid
  const label = masonry ? columns + ' 列' : value + '%'

  function change(next: number | 'reset' | 'larger' | 'smaller', event?: WheelEvent) {
    restore.current = scroll ? zoomAnchor(scroll, event) : null
    update((previous) => {
      const key = masonry ? 'masonry' : 'grid'
      if (next === 'reset') return { ...previous, [key]: defaultSizes[key] }
      const current = masonry ? limit + 1 - count(previous.masonry) : previous.grid
      const step = masonry ? 1 : 10
      const target = clamp(
        typeof next === 'number' ? next : current + (next === 'larger' ? step : -step),
        min,
        max,
      )
      if (target === current) return previous
      return { ...previous, [key]: masonry ? width / (limit + 1 - target) : target }
    })
  }
  useLayoutEffect(() => {
    restore.current?.()
    restore.current = null
  }, [sizes])

  const wheelStep = useEffectEvent((event: WheelEvent) =>
    change(event.deltaY < 0 ? 'larger' : 'smaller', event),
  )
  useEffect(() => {
    const pane = scroll?.closest('main')
    if (!enabled || !pane) return
    let last = -Infinity,
      direction = 0,
      pending = 0
    function wheel(event: WheelEvent) {
      if (!event.ctrlKey || !event.deltaY) return
      // The listener must be non-passive to cancel browser page zoom, even at the limits.
      event.preventDefault()
      const sign = Math.sign(event.deltaY)
      const first = event.timeStamp - last > 180 || direction !== sign
      last = event.timeStamp
      direction = sign
      pending += Math.abs(event.deltaY)
      if (!first && event.deltaMode === 0 && pending < 50) return
      pending = 0
      wheelStep(event)
    }
    pane.addEventListener('wheel', wheel, { passive: false })
    return () => pane.removeEventListener('wheel', wheel)
  }, [scroll, enabled])

  const controls = enabled && (
    <div className="thumbnail-zoom" role="group" aria-label="缩略图缩放">
      <button
        type="button"
        title="缩小缩略图"
        aria-label="缩小缩略图"
        disabled={value <= min}
        onClick={() => change('smaller')}
      >
        <Minus />
      </button>
      <input
        type="range"
        aria-label="缩略图大小"
        title="缩略图大小（Ctrl + 滚轮）"
        min={min}
        max={max}
        disabled={min === max}
        step={masonry ? 1 : 5}
        value={value}
        aria-valuetext={label}
        onChange={(e) => change(e.currentTarget.valueAsNumber)}
      />
      <button
        type="button"
        title="放大缩略图"
        aria-label="放大缩略图"
        disabled={value >= max}
        onClick={() => change('larger')}
      >
        <Plus />
      </button>
      <button
        type="button"
        className="zoom-value"
        title="恢复默认缩略图大小"
        aria-label="恢复默认缩略图大小"
        onClick={() => change('reset')}
      >
        {label}
      </button>
    </div>
  )
  return { setScroll, columns, controls }
}
