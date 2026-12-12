import { ChevronDown, ChevronRight, Folder, Play } from 'lucide-react'
import { captureVideoFrame } from './captureVideoFrame'
import SetiIcon from './SetiIcon'
import {
  useEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type MouseEvent,
  type RefObject,
} from 'react'
import { useFileWindow } from './useFileWindow'
import type { ZoomAnchor } from './ThumbnailZoom'
import type { FileLayout } from './Panes'
import { MasonryBlock, masonryNeighbor } from './Masonry'
import type { Entry } from '../sources'
import type { TreeRow } from './useTree'

import { mediaKind, fields, type FileOrder, type SortField } from '../sources/fileQuery'
export { mediaKind, type MediaKind } from '../sources/fileQuery'

export function readableSize(size?: number) {
  if (size == null) return '—'
  if (size < 1024) return size + ' B'
  if (size < 1024 * 1024) return (size / 1024).toFixed(1) + ' KB'
  if (size < 1024 ** 3) return (size / 1024 ** 2).toFixed(1) + ' MB'
  return (size / 1024 ** 3).toFixed(1) + ' GB'
}

export function FileIcon({ entry }: { entry: Entry }) {
  const kind = entry.directory ? 'folder' : mediaKind(entry.name)
  return (
    <span className={'file-icon ' + kind}>
      {entry.directory ? <Folder size={22} /> : <SetiIcon name={entry.name} />}
    </span>
  )
}

const frameQueue = new Set<() => void>()
let decoding = 0
function decodeNext() {
  while (decoding < 2 && frameQueue.size) {
    const next = frameQueue.values().next().value!
    frameQueue.delete(next)
    decoding++
    next()
  }
}

function VideoBadge() {
  return <Play aria-hidden className="video-badge" fill="currentColor" size={20} />
}

function RemoteFrame({ entry, onRatio }: { entry: Entry; onRatio?: (ratio: number) => void }) {
  const [src, setSrc] = useState<string>()
  useEffect(() => {
    const controller = new AbortController()
    const start = () => {
      void captureVideoFrame(entry.url, 320, 'image/webp', controller.signal)
        .then((data) => {
          if (data && !controller.signal.aborted) setSrc(data)
        })
        .finally(() => {
          decoding--
          decodeNext()
        })
    }
    frameQueue.add(start)
    decodeNext()
    return () => {
      frameQueue.delete(start)
      controller.abort()
    }
  }, [entry.url])
  if (!src) return <FileIcon entry={entry} />
  return (
    <>
      <img
        alt=""
        src={src}
        onLoad={({ currentTarget }) =>
          onRatio?.(currentTarget.naturalHeight / currentTarget.naturalWidth)
        }
      />
      <VideoBadge />
    </>
  )
}

function Thumbnail({
  entry,
  nearby,
  allowOriginal,
  thumbnailVersion,
  onRatio,
}: {
  entry: Entry
  nearby: boolean
  allowOriginal: boolean
  thumbnailVersion?: string
  onRatio?: (ratio: number) => void
}) {
  const [failedSource, setFailedSource] = useState<string>()
  if (!nearby || entry.directory) return <FileIcon entry={entry} />

  let source: string
  if (entry.thumbnailUrl) {
    const thumbnail = new URL(entry.thumbnailUrl)
    if (thumbnailVersion) thumbnail.searchParams.set('profile', thumbnailVersion)
    if (entry.size !== undefined || entry.modified !== undefined) {
      thumbnail.searchParams.set('v', (entry.size ?? '') + ':' + (entry.modified ?? ''))
    }
    source = thumbnail.href
  } else if (allowOriginal && mediaKind(entry.name) === 'video') {
    return <RemoteFrame key={entry.url + entry.modified} entry={entry} onRatio={onRatio} />
  } else if (allowOriginal && mediaKind(entry.name) === 'image') {
    source = entry.url
  } else {
    return <FileIcon entry={entry} />
  }
  if (failedSource === source) return <FileIcon entry={entry} />
  return (
    <>
      <img
        alt=""
        key={source}
        decoding="async"
        src={source}
        onLoad={
          onRatio &&
          ((event) => {
            const { naturalWidth, naturalHeight } = event.currentTarget
            if (naturalWidth && naturalHeight) onRatio(naturalHeight / naturalWidth)
          })
        }
        onError={() => setFailedSource(source)}
      />
      {mediaKind(entry.name) === 'video' && <VideoBadge />}
    </>
  )
}

function useNearbyEntries(
  container: RefObject<HTMLDivElement | null>,
  entries: unknown[],
  layout: FileLayout,
) {
  const [nearby, setNearby] = useState<Set<string>>(() => new Set())
  useEffect(() => {
    const parent = container.current
    if (layout === 'list' || !parent) return
    let active = true
    let observer: IntersectionObserver
    function observe() {
      observer?.disconnect()
      const tiles = parent!.querySelectorAll<HTMLElement>('[data-entry-url]')
      const mounted = new Set(Array.from(tiles, (tile) => tile.dataset.entryUrl))
      setNearby((previous) => new Set([...previous].filter((url) => mounted.has(url))))
      observer = new IntersectionObserver(
        (changes, current) => {
          if (!active || current !== observer) return
          setNearby((previous) => {
            const next = new Set(previous)
            for (const change of changes) {
              const url = (change.target as HTMLElement).dataset.entryUrl!
              if (change.isIntersecting) next.add(url)
              else next.delete(url)
            }
            return next
          })
        },
        { root: parent!.closest('.file-scroll'), rootMargin: window.innerHeight + 'px 0px' },
      )
      tiles.forEach((tile) => observer.observe(tile))
    }
    observe()
    window.addEventListener('resize', observe)
    return () => {
      active = false
      observer.disconnect()
      window.removeEventListener('resize', observe)
    }
  }, [container, entries, layout])
  return nearby
}

const dateFormat = new Intl.DateTimeFormat('zh-CN', {
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
})
function modified(value?: string) {
  const time = value ? Date.parse(value) : NaN
  return Number.isFinite(time) ? dateFormat.format(time) : '—'
}

function typeName(entry: Entry) {
  if (entry.directory) return '文件夹'
  const ext = entry.name.match(/\.([a-z0-9]{1,9})$/i)?.[1]
  return ext?.toUpperCase() ?? '文件'
}

type Gallery = { parent?: string; photos: TreeRow[]; other: TreeRow[] }

// Keep each folder's files together, including when several branches are expanded.
export function groupForMasonry(rows: TreeRow[], allowOriginal: boolean) {
  const groups: (TreeRow | Gallery)[] = []
  let group: Gallery | undefined
  let largestAlbum = 0
  for (const row of rows) {
    if (row.entry.directory) {
      groups.push(row)
      group = undefined
      continue
    }
    const parent = row.parents.at(-1)?.url
    if (!group || group.parent !== parent) {
      group = { parent, photos: [], other: [] }
      groups.push(group)
    }
    const kind = allowOriginal && mediaKind(row.entry.name)
    if (row.entry.thumbnailUrl || kind === 'image' || kind === 'video') {
      group.photos.push(row)
      largestAlbum = Math.max(largestAlbum, group.photos.length)
    } else group.other.push(row)
  }
  return { groups, largestAlbum }
}

export function Files({
  order,
  sortBy,
  rows,
  layout,
  galleries,
  gridZoom,
  zoomAnchor,
  thumbnailVersion,
  columns,
  allowOriginalThumbnails,
  selected,
  onSelect,
  onOpen,
  onToggle,
  renderStar,
}: {
  order: FileOrder
  sortBy: (field: SortField) => void
  rows: TreeRow[]
  layout: FileLayout
  galleries: ReturnType<typeof groupForMasonry> | null
  gridZoom: number
  zoomAnchor: RefObject<ZoomAnchor | null>
  thumbnailVersion?: string
  columns: number
  allowOriginalThumbnails: boolean
  selected: string | null
  onSelect: (row: TreeRow) => void
  onOpen: (row: TreeRow) => void
  onToggle: (row: TreeRow) => void
  renderStar: (entry: Entry) => React.ReactNode
}) {
  const grid = layout === 'grid'
  const masonry = layout === 'masonry'
  const container = useRef<HTMLDivElement>(null)
  const view = useFileWindow(
    container,
    rows,
    galleries,
    layout,
    gridZoom,
    columns,
    selected,
    zoomAnchor,
  )
  const nearby = useNearbyEntries(container, view.visible, layout)
  function move(current: HTMLButtonElement, key: string) {
    const buttons = Array.from(
      container.current!.querySelectorAll<HTMLButtonElement>('[data-entry-url]'),
    )
    const index = buttons.indexOf(current)
    let next = index + (key === 'ArrowUp' || key === 'ArrowLeft' ? -1 : 1)
    if (grid && (key === 'ArrowUp' || key === 'ArrowDown')) {
      const origin = buttons[index].getBoundingClientRect()
      const step = key === 'ArrowUp' ? -1 : 1
      while (buttons[next] && buttons[next].getBoundingClientRect().top === origin.top) next += step
      if (buttons[next]) {
        const y = buttons[next].getBoundingClientRect().top
        while (
          buttons[next + step]?.getBoundingClientRect().top === y &&
          Math.abs(buttons[next + step].getBoundingClientRect().left - origin.left) <
            Math.abs(buttons[next].getBoundingClientRect().left - origin.left)
        )
          next += step
      }
    }
    const target = masonry ? masonryNeighbor(buttons, current, key) : buttons[next]
    if (!target) return
    const row = rows.find((item) => item.entry.url === target.dataset.entryUrl)
    if (!row) return
    target.focus({ preventScroll: true })
    target.scrollIntoView({ block: 'nearest' })
    onSelect(row)
  }

  function buttonProps(row: TreeRow) {
    const { entry, branch } = row
    return {
      type: 'button' as const,
      'data-entry-url': entry.url,
      'aria-pressed': selected === entry.url,
      title:
        row.result && row.parents.length
          ? [...row.parents, entry].map((p) => p.name).join(' / ')
          : entry.name,
      onClick: (event: MouseEvent<HTMLButtonElement>) =>
        event.detail > 1 ? onOpen(row) : onSelect(row),
      onKeyDown: (event: KeyboardEvent<HTMLButtonElement>) => {
        if (event.altKey || event.metaKey || event.ctrlKey) return
        const key = event.key
        if (key === 'Enter') {
          event.preventDefault()
          onOpen(row)
          return
        }
        if (key === 'Home' || key === 'End') {
          event.preventDefault()
          const next = rows[key === 'Home' ? 0 : rows.length - 1]
          if (next !== row) {
            view.focusAfterMove.current = true
            onSelect(next)
          }
          return
        }
        if (!['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(key)) return
        event.preventDefault()
        if (
          entry.directory &&
          !row.result &&
          (key === 'ArrowLeft' || key === 'ArrowRight') &&
          !!branch?.open !== (key === 'ArrowRight')
        )
          onToggle(row)
        else move(event.currentTarget, key)
      },
    }
  }

  function bandContents(band: (typeof view.visible)[number]) {
    if (band.type === 'photos')
      return (
        <MasonryBlock
          rows={band.items}
          columns={columns}
          ratios={view.ratios.current}
          render={(row, style, onRatio) => (
            <div key={row.entry.url} className="photo-wrap" style={style}>
              <button
                {...buttonProps(row)}
                aria-label={row.entry.name}
                className={'masonry-photo' + (selected === row.entry.url ? ' selected' : '')}
              >
                <Thumbnail
                  entry={row.entry}
                  thumbnailVersion={thumbnailVersion}
                  nearby={nearby.has(row.entry.url)}
                  allowOriginal={allowOriginalThumbnails}
                  onRatio={onRatio}
                />
              </button>
              {renderStar(row.entry)}
            </div>
          )}
        />
      )
    if (band.type === 'other')
      return (
        <div className="masonry-other">
          {band.items.map((row) => (
            <div key={row.entry.url} className="other-wrap">
              <button
                {...buttonProps(row)}
                aria-label={row.entry.name}
                className={selected === row.entry.url ? 'selected' : undefined}
              >
                <FileIcon entry={row.entry} />
              </button>
              {renderStar(row.entry)}
            </div>
          ))}
        </div>
      )
    if (band.type === 'grid')
      return (
        <>
          {band.label && <div className="group-label">{band.label}</div>}
          <div
            className="grid-band"
            style={{ gridTemplateColumns: 'repeat(' + view.gridColumns + ', minmax(0,1fr))' }}
          >
            {band.items.map(renderRow)}
          </div>
        </>
      )
    return renderRow(band.items[0])
  }
  function renderRow(row: TreeRow) {
    const { entry, parents, branch } = row
    const expanded = !!branch?.open
    const active = selected === entry.url
    const tile = grid && !entry.directory
    return (
      <div key={entry.url} className={tile ? 'tile-wrap' : 'tree-item'}>
        <div
          className={'entry-wrap' + (active ? ' selected' : '') + (tile ? ' tile' : '')}
          style={{ '--depth': row.result ? 0 : Math.min(parents.length, 9) } as React.CSSProperties}
        >
          {entry.directory && !row.result && (
            <button
              className="disclosure"
              aria-expanded={expanded}
              aria-label={(expanded ? '收起 ' : '展开 ') + entry.name}
              onClick={() => onToggle(row)}
            >
              {expanded ? <ChevronDown /> : <ChevronRight />}
            </button>
          )}
          <button
            {...buttonProps(row)}
            className={(tile ? 'entry-card' : 'entry-row') + (active ? ' selected' : '')}
          >
            {tile ? (
              <>
                <span className="thumbnail">
                  <Thumbnail
                    entry={entry}
                    thumbnailVersion={thumbnailVersion}
                    nearby={nearby.has(entry.url)}
                    allowOriginal={allowOriginalThumbnails}
                  />
                </span>
                <span className="entry-name">{entry.name}</span>
              </>
            ) : (
              <>
                <span className="entry-name">
                  <FileIcon entry={entry} />
                  <span>
                    {entry.name}
                    {row.result && parents.length > 0 && (
                      <small> · {parents.map((p) => p.name).join(' / ')}</small>
                    )}
                  </span>
                </span>
                <span className="entry-meta">
                  {entry.directory
                    ? expanded && branch?.children
                      ? branch.children.length + ' 项'
                      : '—'
                    : readableSize(entry.size)}
                </span>
                <span className="entry-meta date">{modified(entry.modified)}</span>
                <span className="entry-meta type">{typeName(entry)}</span>
              </>
            )}
          </button>
          {!entry.directory && renderStar(entry)}
        </div>
        {expanded && !branch?.children?.length && (
          <div className="branch-status" role="status">
            {branch?.error ? (
              <>
                {branch.error}{' '}
                <button className="text-btn" onClick={() => onOpen(row)}>
                  进入目录
                </button>
              </>
            ) : branch?.children ? (
              '空文件夹'
            ) : (
              '正在读取…'
            )}
          </div>
        )}
      </div>
    )
  }
  return (
    <div
      ref={container}
      className={'entry-' + layout}
      style={grid ? ({ '--thumbnail-scale': gridZoom / 100 } as React.CSSProperties) : undefined}
    >
      {layout === 'list' && (
        <div className="entry-row entry-header">
          {(Object.keys(fields) as SortField[]).map((field) => (
            <button
              key={field}
              className={field === 'modified' ? 'date' : field}
              aria-label={'按' + fields[field] + '排序'}
              title={'按' + fields[field] + '排序'}
              onClick={() => sortBy(field)}
            >
              {fields[field]}
              {field === order.sort && (order.descending ? ' ↓' : ' ↑')}
            </button>
          ))}
        </div>
      )}
      <div className="file-bands" style={{ height: view.total }}>
        {view.visible.map((band, n) => {
          const i = view.start + n
          const branch = band.items[0].branch
          const measure = band.type === 'photos' || (branch?.open && !branch.children?.length)
          return (
            <div
              className="file-band"
              key={band.items[0].entry.url}
              data-measure={measure ? i : undefined}
              style={{ top: view.offsets[i] }}
            >
              {bandContents(band)}
            </div>
          )
        })}
      </div>
    </div>
  )
}
