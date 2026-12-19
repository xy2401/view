import { menuPosition, type FileMenuTarget } from './FileMenu'
import {
  BookOpen,
  Presentation,
  Layers,
  BookImage,
  ChevronDown,
  ChevronRight,
  CornerDownRight,
  Folder,
  Music2,
} from 'lucide-react'
import { clockTime, VideoBadge } from './VideoBadge'
import { audioCovers } from '../sources/audio'
import { captureVideoFrame } from './captureVideoFrame'
import SetiIcon from './SetiIcon'
import {
  useEffect,
  useEffectEvent,
  useRef,
  useState,
  type KeyboardEvent,
  type MouseEvent,
  type RefObject,
} from 'react'
import { useFileWindow } from './useFileWindow'
import { useThumbnailWindow, type Proximity } from './useThumbnailWindow'
import type { Browsing } from '../settings/browsing'
import { markThumbnail } from './usePreparation'
import { FolderCover } from './FolderCover'
import { isArchive } from '../sources/archive'
import { isPlaylist } from '../sources/hls'
import { CachedThumbnail } from './CachedThumbnail'
import { documentType } from '../../../desktop/src/sharing/document-types.mjs'
import { photoKey } from '../viewers/photoCache'
import type { ZoomAnchor } from './ThumbnailZoom'
import type { FileLayout } from './Panes'
import { MasonryBlock, masonryNeighbor } from './Masonry'
import { networkPlace, type Entry, type Place } from '../sources'
import type { TreeRow } from './useTree'

import { formatOf, mediaKind, fields, type FileOrder, type SortField } from '../sources/fileQuery'
export { mediaKind, type MediaKind } from '../sources/fileQuery'

export function readableSize(size?: number) {
  if (size == null) return '—'
  if (size < 1024) return size + ' B'
  if (size < 1024 * 1024) return (size / 1024).toFixed(1) + ' KB'
  if (size < 1024 ** 3) return (size / 1024 ** 2).toFixed(1) + ' MB'
  return (size / 1024 ** 3).toFixed(1) + ' GB'
}

export function FileIcon({ entry }: { entry: Entry }) {
  const kind = entry.directory ? 'folder' : mediaKind(entry)
  const format = entry.bookRoot ? 'epub' : formatOf(entry.name)
  const Icon =
    format === 'epub'
      ? BookOpen
      : format === 'slides'
        ? Presentation
        : format === 'psd'
          ? Layers
          : format === 'comic'
            ? BookImage
            : null
  if (!entry.directory && Icon)
    return (
      <span className={'file-icon registered ' + format}>
        <Icon />
      </span>
    )
  return (
    <span className={'file-icon ' + kind}>
      {entry.directory ? <Folder size={22} /> : <SetiIcon name={entry.name} video={entry.transportStream} />}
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

function imageReady(img: HTMLImageElement, onRatio?: (ratio: number) => void) {
  img.dataset.loaded = 'true'
  if (img.naturalWidth && img.naturalHeight) onRatio?.(img.naturalHeight / img.naturalWidth)
}

function RemoteFrame({ entry, onRatio }: { entry: Entry; onRatio?: (ratio: number) => void }) {
  const [frame, setFrame] = useState<{ image: string; duration?: number }>()
  const failed = useEffectEvent(() => onRatio?.(0))
  useEffect(() => {
    const controller = new AbortController()
    const start = () => {
      void captureVideoFrame(entry.url, 320, 'image/webp', controller.signal, entry.transportStream)
        .then((data) => {
          if (controller.signal.aborted) return
          if (data) setFrame(data)
          else failed()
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
  }, [entry.url, entry.transportStream])
  if (!frame) return <FileIcon entry={entry} />
  return (
    <>
      <img
        alt=""
        src={frame.image}
        onLoad={({ currentTarget }) => imageReady(currentTarget, onRatio)}
        onError={() => onRatio?.(0)}
      />
      <VideoBadge entry={entry} duration={frame.duration} />
    </>
  )
}

function browserDocument(entry: Entry) {
  return !entry.archiveMember && !entry.bookRoot && !!documentType(entry.name)
}

function thumbnailSource(entry: Entry, profile?: string, rules?: string) {
  if (!entry.thumbnailUrl) return entry.url
  const thumbnail = new URL(entry.thumbnailUrl)
  if (profile) thumbnail.searchParams.set('profile', profile)
  if (rules !== undefined) thumbnail.searchParams.set('rules', rules)
  if (entry.scan !== undefined) thumbnail.searchParams.set('v', String(entry.scan))
  else if (entry.size !== undefined || entry.modified !== undefined) {
    thumbnail.searchParams.set('v', (entry.size ?? '') + ':' + (entry.modified ?? ''))
  }
  return thumbnail.href
}

// Remember a confirmed absence, not failed network requests. A refreshed
// listing replaces changed entries and automatically retires their results.
const withoutArtwork = new WeakMap<Entry, number | undefined>()

function AudioThumbnail({ entry, siblings, nearby, thumbnailVersion, onRatio }: {
  entry: Entry
  siblings?: Entry[]
  nearby: Proximity
  thumbnailVersion?: string
  onRatio?: (ratio: number) => void
}) {
  const [duration, setDuration] = useState(() => withoutArtwork.get(entry))
  const [attempt, setAttempt] = useState(() => withoutArtwork.has(entry) ? 1 : 0)
  const item = attempt === 0 ? entry : siblings && audioCovers(entry.name, siblings)[attempt - 1]
  const noImage = useEffectEvent(() => onRatio?.(0))
  useEffect(() => {
    if (!item) noImage()
  }, [item])
  return (
    <>
      {item ? (
        <CachedThumbnail
          source={thumbnailSource(item, thumbnailVersion)}
          audio={item === entry ? entry : undefined}
          priority={nearby}
          loaded={(img) => {
            if (item === entry) setDuration(Number(img.dataset.duration))
            markThumbnail(item, thumbnailVersion)
            imageReady(img, onRatio)
          }}
          failed={(time, missing) => {
            if (missing && item === entry) {
              withoutArtwork.set(entry, time)
              markThumbnail(entry, thumbnailVersion)
            }
            if (time) setDuration(time)
            setAttempt((i) => i + 1)
          }}
        />
      ) : <FileIcon entry={entry} />}
      {(item || !!duration) && (
        <span className="video-badge audio-badge" aria-hidden="true">
          <Music2 />{clockTime(duration ?? 0, 'audio')}
        </span>
      )}
    </>
  )
}

export function Thumbnail({
  entry,
  siblings,
  nearby,
  allowOriginal,
  thumbnailVersion,
  coverRules,
  onRatio,
}: {
  entry: Entry
  siblings?: Entry[]
  nearby?: Proximity
  allowOriginal: boolean
  coverRules?: string
  thumbnailVersion?: string
  onRatio?: (ratio: number) => void
}) {
  const [duration, setDuration] = useState<number>()
  const video = mediaKind(entry) === 'video'
  const [failedSource, setFailedSource] = useState<string>()
  if (!nearby && onRatio) return null
  if (!nearby || entry.directory) return <FileIcon entry={entry} />
  if (mediaKind(entry) === 'audio' && (entry.thumbnailUrl || allowOriginal))
    return (
      <AudioThumbnail
        key={thumbnailSource(entry, thumbnailVersion)}
        entry={entry}
        siblings={siblings}
        nearby={nearby}
        thumbnailVersion={thumbnailVersion}
        onRatio={onRatio}
      />
    )

  const documentEntry = !entry.thumbnailUrl && allowOriginal && browserDocument(entry) ? entry : undefined
  const rules = documentType(entry.name) === 'archiveCover' ? coverRules : undefined
  let source: string
  if (entry.thumbnailUrl) {
    source = thumbnailSource(entry, thumbnailVersion, rules)
  } else if (allowOriginal && video && !entry.directMedia && !isPlaylist(entry)) {
    return <RemoteFrame key={entry.url + entry.modified} entry={entry} onRatio={onRatio} />
  } else if (documentEntry || (allowOriginal && mediaKind(entry) === 'image')) {
    source = entry.url
  } else {
    return <FileIcon entry={entry} />
  }
  const key = documentEntry ? JSON.stringify(['document', photoKey(documentEntry), rules]) : source
  if (failedSource === key) return <FileIcon entry={entry} />
  return (
    <>
      {entry.thumbnailUrl || documentEntry ? (
        <CachedThumbnail
          source={source}
          documentEntry={documentEntry}
          rules={rules}
          cacheKey={key}
          video={video}
          priority={nearby}
          loaded={(img) => {
            if (video) setDuration(Number(img.dataset.duration))
            markThumbnail(entry, thumbnailVersion)
            imageReady(img, onRatio)
          }}
          failed={() => {
            setFailedSource(key)
            onRatio?.(0)
          }}
        />
      ) : (
        <img
          alt=""
          key={source}
          decoding="async"
          fetchPriority={nearby === 'visible' ? 'high' : 'low'}
          src={source}
          onLoad={({ currentTarget }) => {
            markThumbnail(entry, thumbnailVersion)
            imageReady(currentTarget, onRatio)
          }}
          onError={() => {
            setFailedSource(source)
            onRatio?.(0)
          }}
        />
      )}
      {video && <VideoBadge entry={entry} duration={duration} />}
    </>
  )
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
  if (entry.bookRoot) return 'EPUB'
  const ext = entry.name.match(/\.([a-z0-9]{1,9})$/i)?.[1]
  return ext?.toUpperCase() ?? '文件'
}

// Keep each folder's files together, including when several branches are expanded.
export function groupForMasonry(rows: TreeRow[], allowOriginal: boolean, place?: Place) {
  const folders: TreeRow[] = []
  const albums = new Map<string | undefined, { blocks: TreeRow[][]; other: TreeRow[] }[]>()
  let photos: TreeRow[] = []
  let other: TreeRow[] = []
  let largestAlbum = 0
  // Keep blocks stable across zoom and resize. Evenly distribute the tail
  // so a final single photo doesn't become huge.
  function finishAlbum() {
    const first = photos[0] ?? other[0]
    if (!first) return
    const parent = first.result ? undefined : first.parents.at(-1)?.url
    const count = Math.ceil(photos.length / 48)
    const boundary = (i: number) => Math.round((i * photos.length) / count)
    const blocks = Array.from({ length: count }, (_, i) =>
      photos.slice(boundary(i), boundary(i + 1)),
    )
    const group = albums.get(parent)
    if (group) group.push({ blocks, other })
    else albums.set(parent, [{ blocks, other }])
    largestAlbum = Math.max(largestAlbum, photos.length)
    photos = []
    other = []
  }
  for (const row of rows) {
    // A search can mix directories. Keep metadata requests scoped to one
    // source directory even when displaying the matches at the same level.
    const previous = photos[0] ?? other[0]
    if (previous && previous.siblings !== row.siblings) finishAlbum()
    if (row.entry.directory || isArchive(place, row.entry)) {
      folders.push(row)
      continue
    }
    const kind = allowOriginal && !row.entry.directMedia && !isPlaylist(row.entry) && mediaKind(row.entry)
    if (row.entry.thumbnailUrl || kind === 'image' || kind === 'video' || kind === 'audio' ||
        (allowOriginal && browserDocument(row.entry))) {
      photos.push(row)
    } else other.push(row)
  }
  finishAlbum()
  // Folder rows can have vacant cells, even in a directory with no photos.
  return { folders, albums, columnLimit: folders.length ? Infinity : largestAlbum }
}

export function Files({
  place,
  order,
  browsing,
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
  onMenu,
  onToggle,
}: {
  order: FileOrder
  place: Place
  browsing: Browsing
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
  onMenu: (target: FileMenuTarget) => void
  onToggle: (row: TreeRow) => void
}) {
  const cards = layout !== 'list'
  const masonry = layout === 'masonry'
  const container = useRef<HTMLDivElement>(null)
  // A hosted thumbnail is small. A static server may send the original.
  const screens = networkPlace(place)
    ? Math.min(browsing.screens, allowOriginalThumbnails && !browsing.network ? 0 : 1)
    : browsing.screens
  const view = useFileWindow(
    container,
    rows,
    galleries,
    layout,
    gridZoom,
    columns,
    selected,
    zoomAnchor,
    screens,
  )
  const nearby = useThumbnailWindow(container, view.visible, layout, screens)
  const preloadCovers = screens > 0 && (!networkPlace(place) || browsing.network)
  function move(current: HTMLButtonElement, key: string) {
    const buttons = Array.from(
      container.current!.querySelectorAll<HTMLButtonElement>('[data-entry-url]'),
    )
    const index = buttons.indexOf(current)
    let next = index + (key === 'ArrowUp' || key === 'ArrowLeft' ? -1 : 1)
    if (layout === 'grid' && (key === 'ArrowUp' || key === 'ArrowDown')) {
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
    const horizontalCard =
      current.classList.contains('entry-card') && (key === 'ArrowLeft' || key === 'ArrowRight')
    const target =
      masonry && !horizontalCard ? masonryNeighbor(buttons, current, key) : buttons[next]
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
      'aria-keyshortcuts': cards && entry.directory && !row.result ? 'Space' : undefined,
      title:
        row.result && row.parents.length
          ? [...row.parents, entry].map((p) => p.name).join(' / ')
          : entry.name,
      onContextMenu: (event: MouseEvent<HTMLButtonElement>) => {
        onMenu({ row, ...menuPosition(event) })
      },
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
        if (cards && entry.directory && !row.result && key === ' ') {
          event.preventDefault()
          if (!event.repeat) onToggle(row)
          return
        }
        if (key === 'Home' || key === 'End') {
          event.preventDefault()
          const next = key === 'Home' ? rows[0] : view.last
          if (next && next !== row) {
            view.focusAfterMove.current = true
            onSelect(next)
          }
          return
        }
        if (!['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(key)) return
        event.preventDefault()
        if (
          !cards &&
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

  const firstPending = view.visible.findIndex(
    (band, n) =>
      band.type === 'photos' &&
      !view.layouts.has(band.items) &&
      view.priority(view.start + n) === 0,
  )
  function bandContents(band: (typeof view.visible)[number], i: number) {
    if (band.type === 'photos')
      return (
        <MasonryBlock
          rows={band.items}
          columns={columns}
          maxHeight={band.maxHeight}
          ratios={view.layouts.get(band.items)}
          nearby={nearby}
          waitForPrevious={firstPending >= 0 && i > view.start + firstPending}
          priority={view.priority(i)}
          onReady={(values) => view.commitLayout(i, values)}
          render={(row, style, onRatio, fallback) => (
            <div
              key={row.entry.url}
              className="photo-wrap"
              data-fallback={fallback || undefined}
              style={style}
            >
              <button
                {...buttonProps(row)}
                aria-label={row.entry.name}
                className={'masonry-photo' + (selected === row.entry.url ? ' selected' : '')}
              >
                <Thumbnail
                  entry={row.entry}
                  siblings={row.siblings}
                  thumbnailVersion={thumbnailVersion}
                  coverRules={browsing.coverRules}
                  nearby={nearby.get(row.entry.url)}
                  allowOriginal={allowOriginalThumbnails}
                  onRatio={onRatio}
                />
              </button>
            </div>
          )}
        />
      )
    if (band.type === 'other')
      return (
        <div className="masonry-other">
          {band.items.map((row) => (
            <button
              key={row.entry.url}
              {...buttonProps(row)}
              aria-label={row.entry.name}
              className={selected === row.entry.url ? 'selected' : undefined}
            >
              <FileIcon entry={row.entry} />
            </button>
          ))}
        </div>
      )
    if (band.type === 'section' && band.parent)
      return (
        <div className="grid-section">
          <div className="group-label" title={band.parent.entry.name}>
            <CornerDownRight size={14} />
            <span>{band.parent.entry.name}</span>
          </div>
          {branchStatus(band.parent)}
        </div>
      )
    if (band.type === 'grid') {
      // The virtual window is known before the intersection observer runs.
      // Warm covers can be restored even while fast scrolling defers new reads.
      const inWindow = view.priority(i) >= 0
      return (
        <div
          className="grid-band"
          style={{ gridTemplateColumns: 'repeat(' + view.gridColumns + ', minmax(0,1fr))' }}
        >
          {band.items.map((row) => renderRow(row, inWindow))}
        </div>
      )
    }
    return renderRow(band.items[0])
  }
  function branchStatus(row: TreeRow) {
    const { branch } = row
    if (!branch?.open || branch.children?.length) return null
    return (
      <div className="branch-status" role="status">
        {branch.error ? (
          <>
            {branch.error}{' '}
            <button className="text-btn" onClick={() => onOpen(row)}>
              进入目录
            </button>
          </>
        ) : branch.children ? (
          '空文件夹'
        ) : (
          '正在读取…'
        )}
      </div>
    )
  }
  function renderRow(row: TreeRow, inWindow = false) {
    const { entry, parents, branch } = row
    const expanded = !!branch?.open
    const active = selected === entry.url
    const archive = isArchive(place, entry)
    const cover = cards && (entry.directory || archive) ? browsing.cover : 'off'
    const proximity = nearby.get(entry.url)
    const load = preloadCovers || proximity === 'visible' ? proximity : undefined
    const art = cover !== 'off' && (
      <FolderCover
        key={entry.url + (entry.scan ?? entry.modified)}
        entry={entry}
        place={place}
        priority={load ?? (inWindow ? 'cached' : undefined)}
        mode={cover}
        rules={browsing.coverRules}
        profile={thumbnailVersion}
      />
    )
    return (
      <div key={entry.url} className={cards ? 'tile-wrap' : 'tree-item'}>
        <div
          className={'entry-wrap' + (active ? ' selected' : '') + (cards ? ' tile' : '')}
          style={{ '--depth': row.result ? 0 : Math.min(parents.length, 9) } as React.CSSProperties}
        >
          {!cards && entry.directory && !row.result && (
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
            className={(cards ? 'entry-card' : 'entry-row') + (active ? ' selected' : '')}
          >
            {art ||
              (cards ? (
                <>
                  <span className="thumbnail">
                    <Thumbnail
                      entry={entry}
                      siblings={row.siblings}
                      thumbnailVersion={thumbnailVersion}
                      coverRules={browsing.coverRules}
                      nearby={archive ? undefined : nearby.get(entry.url)}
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
              ))}
          </button>
        </div>
        {!cards && branchStatus(row)}
      </div>
    )
  }
  return (
    <div
      ref={container}
      className={'entry-' + layout}
      style={
        cards
          ? ({ '--thumbnail-height': view.thumbnailHeight + 'px' } as React.CSSProperties)
          : undefined
      }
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
          const branch = band.items[0]?.branch
          const measure =
            band.type === 'photos' ||
            band.type === 'section' ||
            (band.type === 'row' && branch?.open && !branch.children?.length)
          return (
            <div
              className={band.parent ? 'file-band grid-children' : 'file-band'}
              key={band.items[0]?.entry.url ?? 'status:' + band.parent?.entry.url}
              data-measure={measure ? i : undefined}
              style={{ top: view.offsets[i] }}
            >
              {bandContents(band, i)}
            </div>
          )
        })}
      </div>
    </div>
  )
}
