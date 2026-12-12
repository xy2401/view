import { useLayoutEffect, useMemo, useRef, useState, type RefObject } from 'react'
import type { groupForMasonry } from './Files'
import type { FileLayout } from './Panes'
import type { TreeRow } from './useTree'
import type { ZoomAnchor } from './ThumbnailZoom'

type Band = {
  type: 'row' | 'grid' | 'photos' | 'other'
  items: TreeRow[]
  height: number
  label?: string
}

// A band is the smallest independent chunk of layout. Never break a grid row
// or a packed masonry block at a viewport boundary.
function makeBands(
  rows: TreeRow[],
  galleries: ReturnType<typeof groupForMasonry> | null,
  layout: FileLayout,
  width: number,
  zoom: number,
  columns: number,
  coarse: boolean,
) {
  const bands: Band[] = []
  const location = new Map<string, number>()
  const add = (band: Band) => {
    for (const row of band.items) location.set(row.entry.url, bands.length)
    bands.push(band)
  }
  const grid = layout === 'grid'
  const plain = (row: TreeRow) => {
    const status = row.branch?.open && !row.branch.children?.length
    add({
      type: 'row',
      items: [row],
      height: (coarse ? 43 : 36) + (status ? 32 : 0) + (grid ? 7 : 0),
    })
  }
  if (galleries) {
    const icons = Math.max(1, Math.floor((width - 6) / 46))
    for (const group of galleries.groups) {
      if (!('photos' in group)) {
        plain(group)
        continue
      }
      const { photos, other } = group
      // Distribute the tail evenly so a final single photo doesn't become huge.
      const blocks = Math.ceil(photos.length / 48)
      const boundary = (i: number) => Math.round((i * photos.length) / blocks)
      for (let i = 0; i < blocks; i++) {
        const items = photos.slice(boundary(i), boundary(i + 1))
        const count = Math.min(columns, items.length)
        add({ type: 'photos', items, height: (width * items.length) / (count * count) })
      }
      for (let i = 0; i < other.length; i += icons)
        add({ type: 'other', items: other.slice(i, i + icons), height: 52 })
    }
  } else if (grid) {
    const count = Math.max(1, Math.floor((width - 20 + 7) / ((120 * zoom) / 100 + 7)))
    for (let i = 0; i < rows.length; ) {
      const row = rows[i]
      if (row.entry.directory) {
        plain(row)
        i++
        continue
      }
      const previous = rows[i - 1]
      const label =
        previous &&
        (previous.parents.length > row.parents.length ||
          (previous.entry.directory && previous.parents.length === row.parents.length))
          ? (row.parents.at(-1)?.name ?? '当前目录') + '中的文件'
          : undefined
      const start = i++
      while (
        i < rows.length &&
        i - start < count &&
        !rows[i].entry.directory &&
        rows[i].parents === row.parents
      )
        i++
      add({
        type: 'grid',
        items: rows.slice(start, i),
        label,
        height: (104 * zoom) / 100 + 45 + (label ? 32 : 0),
      })
    }
    return { bands, location, count }
  } else {
    for (const row of rows) plain(row)
  }
  return { bands, location, count: 1 }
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
) {
  const [viewport, setViewport] = useState({ width: 450, height: 640, top: 0 })
  const [revision, setRevision] = useState(0)
  const ratios = useRef(new Map<string, number>())
  const focusAfterMove = useRef(false)
  const coarse = matchMedia('(pointer: coarse)').matches
  const { width, height, top } = viewport
  const plan = useMemo(
    () => makeBands(rows, galleries, layout, width, zoom, columns, coarse),
    [rows, galleries, layout, width, zoom, columns, coarse],
  )
  const measured = useMemo(() => new Map<number, number>(), [plan])
  const offsets = useMemo(() => {
    const result = [0]
    plan.bands.forEach((band, i) => result.push(result[i] + (measured.get(i) ?? band.height)))
    return result
  }, [plan, measured, revision])
  const total = offsets[offsets.length - 1]
  const start = rows.length <= 120 ? 0 : Math.max(0, findBand(offsets, top - height - 60) - 1)
  const end = rows.length <= 120 ? plan.bands.length : findBand(offsets, top + height * 2 + 60) + 2
  const visible = useMemo(() => plan.bands.slice(start, end), [plan, start, end])

  useLayoutEffect(() => {
    const scroller = container.current!.closest<HTMLElement>('.file-scroll')!
    const measure = () => {
      if (!scroller.clientWidth) return
      const width = scroller.clientWidth,
        height = scroller.clientHeight,
        top = scroller.scrollTop
      setViewport((v) =>
        v.width === width && v.height === height && v.top === top ? v : { width, height, top },
      )
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(scroller)
    scroller.addEventListener('scroll', measure, { passive: true })
    return () => {
      observer.disconnect()
      scroller.removeEventListener('scroll', measure)
    }
  }, [container])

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

  return { start, visible, offsets, total, gridColumns: plan.count, ratios, focusAfterMove }
}
