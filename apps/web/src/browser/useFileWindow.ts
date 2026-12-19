import { useLayoutEffect, useMemo, useRef, useState, type RefObject } from 'react'
import type { groupForMasonry } from './Files'
import type { FileLayout } from './Panes'
import type { TreeRow } from './useTree'
import { captureAnchor, type ZoomAnchor } from './ThumbnailZoom'
import { packPhotos } from './packPhotos'
import type { Entry } from '../sources'
import { knownRatio } from '../sources/imageDimensions'

// A saved listing keeps its photo geometry, without retaining evicted folders.
const savedBlocks = new WeakMap<Entry, { entries: Entry[]; ratios: number[] }>()

type Band = {
  type: 'row' | 'grid' | 'section' | 'photos' | 'other'
  items: TreeRow[]
  height: number
  maxHeight?: number
  parent?: TreeRow
}

// A band is the smallest independent chunk of layout. Never break a grid row
// or a packed masonry block at a viewport boundary.
function makeBands(
  rows: TreeRow[],
  galleries: ReturnType<typeof groupForMasonry> | null,
  layout: FileLayout,
  width: number,
  viewportHeight: number,
  zoom: number,
  columns: number,
  coarse: boolean,
  layouts: WeakMap<TreeRow[], number[]>,
) {
  const bands: Band[] = []
  const location = new Map<string, number>()
  let last: TreeRow | undefined
  const add = (band: Band) => {
    for (const row of band.items) location.set(row.entry.url, bands.length)
    if (band.items.length) last = band.items.at(-1)
    bands.push(band)
  }
  if (layout === 'list') {
    for (const row of rows) {
      const status = row.branch?.open && !row.branch.children?.length
      add({ type: 'row', items: [row], height: (coarse ? 43 : 36) + (status ? 32 : 0) })
    }
    return { bands, location, count: 1, last, thumbnailHeight: 0 }
  }

  const count = galleries
    ? columns
    : Math.max(1, Math.floor((width - 20 + 7) / ((120 * zoom) / 100 + 7)))
  // Folder cards follow the masonry slider, independently of photo aspect ratios.
  const thumbnailHeight = galleries
    ? Math.min(312, Math.max(52, Math.round(((width / count) * 104) / 150)))
    : (104 * zoom) / 100
  const icons = Math.max(1, Math.floor((width - 6) / 46))
  const root: TreeRow[] = []
  const children = new Map<string, TreeRow[]>()
  for (const row of galleries?.folders ?? rows) {
    const parent = !row.result && row.parents.at(-1)
    if (!parent) root.push(row)
    else {
      const group = children.get(parent.url)
      if (group) group.push(row)
      else children.set(parent.url, [row])
    }
  }

  // Insert each expanded folder below its complete row. Keep the section
  // heading separate so it never participates in photo height measurements.
  function addFolder(group: TreeRow[], parent?: TreeRow) {
    if (parent) add({ type: 'section', items: [], parent, height: 32 })
    for (let i = 0; i < group.length; i += count) {
      const items = group.slice(i, i + count)
      add({ type: 'grid', items, parent, height: thumbnailHeight + 45 })
      for (const row of items) {
        if (row.branch?.open) addFolder(children.get(row.entry.url) ?? [], row)
      }
    }
    const albums = galleries?.albums.get(parent?.entry.url)
    if (!albums) return
    for (const { blocks, other } of albums) {
      for (const items of blocks) {
        const count = Math.min(columns, items.length)
        let known = layouts.get(items)
        if (!known) {
          const saved = savedBlocks.get(items[0].entry)
          if (
            saved &&
            saved.entries.length === items.length &&
            items.every((r, i) => r.entry === saved.entries[i])
          ) {
            known = saved.ratios.map((v, i) => v || knownRatio(items[i].entry) || 0)
            layouts.set(items, known)
          }
        }
        const height = known
          ? width / packPhotos(known, count).width
          : (width * items.length) / (count * count)
        // A single row can fit entirely in the pane. Keep the same limit for
        // placeholders, restored layouts and later thumbnail corrections.
        const maxHeight = count === items.length && viewportHeight > 0 ? viewportHeight : undefined
        add({
          type: 'photos', items, parent, maxHeight,
          height: Math.min(height, maxHeight ?? Infinity),
        })
      }
      for (let i = 0; i < other.length; i += icons)
        add({ type: 'other', items: other.slice(i, i + icons), height: 52, parent })
    }
  }
  addFolder(root)
  return { bands, location, count, last, thumbnailHeight }
}

function findBand(offsets: number[], top: number) {
  let low = 0,
    high = offsets.length - 1
  while (low < high) {
    const mid = (low + high) >>> 1
    if (offsets[mid + 1] <= top) low = mid + 1
    else high = mid
  }
  return low
}

export function useFileWindow(
  container: RefObject<HTMLDivElement | null>,
  rows: TreeRow[],
  galleries: ReturnType<typeof groupForMasonry> | null,
  layout: FileLayout,
  zoom: number,
  columns: number,
  selected: string | null,
  zoomAnchor: RefObject<ZoomAnchor | null>,
  screens: number,
) {
  const [viewport, setViewport] = useState({ width: 450, height: 640, top: 0, forward: true })
  const [revision, setRevision] = useState(0)
  // Keep each decision through virtual unmounts and zoom changes. A new listing
  // or sort owns a new set of groups, even when the URLs happen to match.
  const [layouts] = useState(() => new WeakMap<TreeRow[], number[]>())
  const scrollTarget = useRef<number | null>(null)
  const focusAfterMove = useRef(false)
  const coarse = matchMedia('(pointer: coarse)').matches
  const { width, height, top } = viewport
  const photoHeight = galleries ? height : 0
  const plan = useMemo(
    () => makeBands(rows, galleries, layout, width, photoHeight, zoom, columns, coarse, layouts),
    [rows, galleries, layout, width, photoHeight, zoom, columns, coarse, layouts],
  )
  const measured = useMemo(() => new Map<number, number>(), [plan])
  const offsets = useMemo(() => {
    const result = [0]
    plan.bands.forEach((band, i) => result.push(result[i] + (measured.get(i) ?? band.height)))
    return result
  }, [plan, measured, revision])
  const total = offsets[offsets.length - 1]
  const buffer = height * (layout === 'list' ? 1 : screens)
  const start = rows.length <= 120 ? 0 : Math.max(0, findBand(offsets, top - buffer - 60) - 1)
  const end =
    rows.length <= 120 ? plan.bands.length : findBand(offsets, top + height + buffer + 60) + 2
  const visible = useMemo(() => plan.bands.slice(start, end), [plan, start, end])

  function priority(i: number) {
    if (offsets[i + 1] <= top - buffer || offsets[i] >= top + height + buffer) return -1
    if (offsets[i + 1] > top && offsets[i] < top + height) return 0
    const below = offsets[i] >= top + height
    return below === viewport.forward ? 1 : 2
  }
  function commitLayout(i: number, ratios: number[]) {
    const { items, maxHeight } = plan.bands[i]
    const previous = layouts.get(items)
    if (previous && !ratios.some((value, n) => value && !previous[n])) return
    layouts.set(items, ratios)
    savedBlocks.set(items[0].entry, { entries: items.map((r) => r.entry), ratios })
    const size = Math.min(width / packPhotos(ratios, columns).width, maxHeight ?? Infinity)
    measured.set(i, size)
    const scroller = container.current?.closest<HTMLDivElement>('.file-scroll')
    if (scroller && offsets[i + 1] <= scroller.scrollTop) {
      const delta = size - (offsets[i + 1] - offsets[i])
      scrollTarget.current = (scrollTarget.current ?? scroller.scrollTop) + delta
    } else if (scroller && previous && offsets[i] < scroller.scrollTop && !zoomAnchor.current) {
      // The viewport starts inside the corrected group. Keep the same point
      // of the selected (or first visible) photo at the same screen height.
      zoomAnchor.current = captureAnchor(scroller)
    }
    setRevision((n) => n + 1)
  }
  // Apply after the new total height is in the DOM, before the browser paints.
  // Otherwise a scroll near the end may be clamped against the previous height.
  useLayoutEffect(() => {
    if (scrollTarget.current === null) return
    const scroller = container.current!.closest<HTMLElement>('.file-scroll')!
    scroller.scrollTop = scrollTarget.current
    scrollTarget.current = null
  }, [container, offsets])

  useLayoutEffect(() => {
    const scroller = container.current!.closest<HTMLElement>('.file-scroll')!
    const measure = () => {
      if (!scroller.clientWidth) return
      const width = scroller.clientWidth,
        height = scroller.clientHeight,
        top = scroller.scrollTop
      setViewport((v) =>
        v.width === width && v.height === height && v.top === top
          ? v
          : { width, height, top, forward: top === v.top ? v.forward : top > v.top },
      )
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(scroller)
    let frame = 0
    const scroll = () => {
      if (frame) return
      frame = requestAnimationFrame(() => {
        frame = 0
        // The window has a 60px guard band, so pixel-level scroll changes
        // need no React work. Always measure at the boundaries.
        const next = scroller.scrollTop
        setViewport((v) => {
          if (
            v.top === next ||
            (screens > 0 &&
              next > 0 &&
              next + v.height < scroller.scrollHeight - 1 &&
              Math.abs(v.top - next) < 32)
          )
            return v
          return { ...v, top: next, forward: next > v.top }
        })
      })
    }
    scroller.addEventListener('scroll', scroll, { passive: true })
    return () => {
      observer.disconnect()
      cancelAnimationFrame(frame)
      scroller.removeEventListener('scroll', scroll)
    }
  }, [container, screens])

  // Only the blocks with unknown image proportions or status messages need measuring.
  useLayoutEffect(() => {
    const scroller = container.current!.closest<HTMLElement>('.file-scroll')!
    const observer = new ResizeObserver((changes) => {
      if (!scroller.clientWidth) return
      let changed = false,
        delta = 0
      for (const change of changes) {
        const i = Number((change.target as HTMLElement).dataset.measure)
        const previous = measured.get(i) ?? plan.bands[i].height
        const size =
          change.borderBoxSize?.[0]?.blockSize ?? change.target.getBoundingClientRect().height
        if (!size || Math.abs(previous - size) < 0.1) continue
        if (offsets[i + 1] <= scroller.scrollTop) delta += size - previous
        measured.set(i, size)
        changed = true
      }
      if (changed) {
        if (delta) scroller.scrollTop += delta
        setRevision((n) => n + 1)
      }
    })
    container.current!.querySelectorAll('[data-measure]').forEach((item) => observer.observe(item))
    return () => observer.disconnect()
  }, [visible, measured, offsets, plan, container])

  // Scroll an unmounted selection into the window before focusing its real button.
  const pending = useRef<string | null>(null)
  useLayoutEffect(() => {
    pending.current = selected
  }, [selected, layout])
  useLayoutEffect(() => {
    // Reflow can replace all mounted buttons. Locate the pointer's original
    // item by URL, materialize its band, then align the same point in the tile.
    const anchor = zoomAnchor.current
    const url = anchor?.url ?? pending.current
    if (!url) return
    const index = plan.location.get(url)
    if (index == null) {
      zoomAnchor.current = null
      return
    }
    const scroller = container.current!.closest<HTMLElement>('.file-scroll')!
    if (!scroller.clientWidth) return
    const button = container.current!.querySelector<HTMLButtonElement>(
      anchor ? '[data-entry-url="' + CSS.escape(url) + '"]' : '[data-entry-url].selected',
    )
    if (!button) {
      // A history restore can have already positioned the scroller before its scroll event.
      const pos = scroller.scrollTop
      if (anchor || offsets[index] > pos + height || offsets[index + 1] < pos)
        scroller.scrollTop = Math.max(0, offsets[index] - 10)
      const next = scroller.scrollTop
      setViewport((v) => (v.top === next ? v : { ...v, top: next }))
      return
    }
    if (anchor) {
      const rect = button.getBoundingClientRect()
      scroller.scrollTop += rect.top + rect.height * anchor.fraction - anchor.y
      zoomAnchor.current = null
      return
    }
    button.scrollIntoView({ block: 'nearest' })
    if (focusAfterMove.current) {
      button.focus({ preventScroll: true })
      focusAfterMove.current = false
    }
    pending.current = null
  }, [
    plan,
    offsets,
    visible,
    selected,
    container,
    width,
    height,
    layout,
    zoom,
    columns,
    zoomAnchor,
  ])

  return {
    start,
    visible,
    offsets,
    total,
    last: plan.last,
    gridColumns: plan.count,
    thumbnailHeight: plan.thumbnailHeight,
    layouts,
    priority,
    commitLayout,
    focusAfterMove,
  }
}
