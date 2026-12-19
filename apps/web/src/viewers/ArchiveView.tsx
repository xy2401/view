import { lazy, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { ArrowUp, ChevronLeft, ChevronRight, File, Folder, FolderOpen } from 'lucide-react'
import type { Entry } from '../sources'
import { readRange } from '../sources/boundedFile'
import type { ArchiveSource } from '../sources/archive'
import { classifyPrefix, isTransportStream } from '../sources/detect'
import { compareEntries, initialQuery } from '../sources/fileQuery'
import { MediaPlayer } from './MediaPlayer'
import { mediaKind, readableSize } from '../browser/Files'
import { archiveInfo, type Member, type Package } from './packages'
import { openIndexedArchive, openRangeZip } from './archivePreview'
import { RegisteredView, detectFormat, type ViewerProps } from './registry'
import { DownloadButton } from './DownloadButton'
import { ImagePreview, ImageToolbar, type ImageToolState } from './ImagePreview'
import { TextPreview } from './Preview'
import { PreviewError, RecoveryActions } from './PreviewError'
import { PreviewTools } from './PreviewTools'
import { progressId, readProgress, saveProgress } from './progress'

const Pdf = lazy(() => import('./Pdf'))
const order = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' })

function MemberView({ item, toolbarHost, back, children }: {
  item: Member
  toolbarHost?: HTMLElement | null
  back: () => void
  children: ReactNode
}) {
  const [data, setData] = useState<{ entry: Entry; bytes: Uint8Array }>()
  const [error, setError] = useState('')
  const [checked, setChecked] = useState(false)
  const [tools, setTools] = useState<ImageToolState>({ percent: 100, mode: 'fit' })
  const commands = useRef(null)
  useEffect(() => {
    const controller = new AbortController()
    let url: string | undefined
    void item
      .read(controller.signal)
      .then(async (blob) => {
        const bytes = new Uint8Array(await blob.slice(0, 4096).arrayBuffer())
        if (controller.signal.aborted) return
        url = URL.createObjectURL(blob)
        setData({
          entry: { name: item.path.split('/').at(-1)!, url, directory: false, archiveMember: true, size: blob.size },
          bytes,
        })
      })
      .catch((err) => {
        if (!controller.signal.aborted) setError(err.message || '读取失败')
      })
    return () => {
      controller.abort()
      if (url) URL.revokeObjectURL(url)
    }
  }, [item])
  const kind = data && (classifyPrefix(data.bytes) ?? mediaKind(data.entry.name))
  const memberTools = (
    <PreviewTools host={toolbarHost} className="member-tools">
      <button aria-label="返回目录" title="返回目录" onClick={back}>
        <FolderOpen />
        <span>返回目录</span>
      </button>
      <span title={item.path}>{item.path}</span>
      {data && <DownloadButton entry={data.entry} />}
      {!error && kind === 'image' && (
        <ImageToolbar
          state={tools}
          coverAction={null}
          onCheckerboard={setChecked}
          checked={checked}
          commands={commands}
          playing={false}
        />
      )}
      {children}
    </PreviewTools>
  )
  if (error || !data) return (
    <>
      {memberTools}
      <p className="stage-message" role={error ? 'alert' : 'status'}>{error || '正在读取…'}</p>
    </>
  )
  const { entry, bytes } = data
  const format = detectFormat(entry.name, bytes)
  return (
    <>
      {memberTools}
      {kind === 'image' ? (
        <ImagePreview
          entry={entry}
          fullscreen={false}
          onToolsChange={setTools}
          checked={checked}
          previous={null}
          commands={commands}
          ready={() => {}}
          onError={() => setError('无法解码图片')}
        />
      ) : kind === 'text' ? (
        <TextPreview entry={entry} markdown={/\.(?:md|markdown)$/i.test(entry.name)} />
      ) : kind === 'pdf' ? (
        <Pdf url={entry.url} progressKey="" />
      ) : kind === 'video' && isTransportStream(bytes) ? (
        <MediaPlayer controlsHost={null} entry={entry} siblings={[]} kind="video" transportStream autoSubtitles={false} />
      ) : kind === 'video' ? (
        <video controls src={entry.url} playsInline />
      ) : kind === 'audio' ? (
        <audio controls src={entry.url} />
      ) : format && format !== 'archive' && format !== 'comic' ? (
        <RegisteredView entry={entry} format={format} />
      ) : (
        <p className="stage-message">可提取文件后查看。</p>
      )}
    </>
  )
}

function directory(items: Member[], prefix: string, query: string) {
  const result = new Map<string, Member>()
  const words = query.trim().toLowerCase()
  for (const item of items) {
    if (words) {
      if (item.path.toLowerCase().includes(words)) result.set(item.path, item)
      continue
    }
    if (!item.path.startsWith(prefix)) continue
    const slash = item.path.indexOf('/', prefix.length)
    if (slash === -1) result.set(item.path, item)
    else {
      const path = item.path.slice(0, slash)
      if (!result.has(path)) result.set(path, { ...item, path, directory: true })
    }
  }
  return [...result.values()].sort(
    (a, b) => Number(b.directory) - Number(a.directory) || order.compare(a.path, b.path),
  )
}

function MemberIcon({ item }: { item: Member }) {
  const [failed, setFailed] = useState(false)
  if (item.directory) return <Folder />
  if (!item.thumbnailUrl || failed) return <File />
  return (
    <img src={item.thumbnailUrl} loading="lazy" decoding="async" alt="" onError={() => setFailed(true)} />
  )
}

type ArchiveProps = Omit<ViewerProps, 'file'> & { archiveSource?: ArchiveSource }

async function openArchive({ entry, archiveSource }: ArchiveProps, signal: AbortSignal) {
  if (archiveSource === 'index') return openIndexedArchive(entry, signal)
  // A file detected from its signature may have no archive extension.
  if (!archiveSource) {
    const { bytes } = await readRange(entry, 0, 2, signal)
    archiveSource = bytes[0] === 0x50 && bytes[1] === 0x4b ? 'zip' : 'stream'
  }
  if (archiveSource === 'zip') return openRangeZip(entry, signal)
  return (await import('./streamArchive')).openStreamArchive(entry, signal)
}

export default function ArchiveView(props: ArchiveProps) {
  const { entry, format, archiveSource, onArchiveInfo, resumeArchive, onPlayMember } = props
  const [pack, setPack] = useState<Package | undefined>(resumeArchive?.pack)
  const items = pack?.items
  const [error, setError] = useState('')
  const [prefix, setPrefix] = useState(resumeArchive?.prefix ?? '')
  const [query, setQuery] = useState(resumeArchive?.query ?? '')
  const [limit, setLimit] = useState(resumeArchive?.limit ?? 100)
  // Undefined opens the saved comic page. Null explicitly shows the directory.
  const [selection, setSelection] = useState<Member | null | undefined>(resumeArchive ? null : undefined)
  const root = useRef<HTMLDivElement>(null)
  const id = progressId(entry, 'comic')
  const pages = useMemo(
    () =>
      (items ?? [])
        .filter(
          (item) =>
            !item.directory &&
            mediaKind(item.path) === 'image' &&
            !item.path.startsWith('__MACOSX/') &&
            !item.path.split('/').at(-1)!.startsWith('._'),
        )
        .sort((a, b) => order.compare(a.path, b.path)),
    [items],
  )
  useEffect(() => {
    const controller = new AbortController()
    const { signal } = controller
    let opened: Package | undefined
    async function open() {
      const next = resumeArchive?.pack ?? await openArchive(props, signal)
      if (signal.aborted) return next.close()
      opened = next
      onArchiveInfo?.(archiveInfo(next))
      setPack(next)
    }
    void open().catch((err) => {
      if (!signal.aborted) setError(err.message || '压缩包无效')
    })
    return () => {
      controller.abort()
      opened?.close()
    }
  }, [entry.url, archiveSource, onArchiveInfo, resumeArchive])
  // Resolve the initial page before mounting any list thumbnails.
  const active = useMemo(() => {
    if (selection !== undefined || format !== 'comic' || !pages.length) return selection
    return pages[readProgress(id)] ?? pages[0]
  }, [selection, format, pages, id])
  const list = useMemo(
    () => (active ? [] : directory(items ?? [], prefix, query)),
    [active, items, prefix, query],
  )
  const index = active ? pages.indexOf(active) : -1
  const locationLabel = (query ? '搜索结果' : '/' + prefix) + ' · ' + list.length + ' 项'
  function show(item?: Member) {
    const selected = item?.entry
    if (selected?.archiveStored && pack && onPlayMember) {
      const kind = mediaKind(selected)
      if (kind === 'video' || kind === 'audio' || /\.ts$/i.test(selected.name)) {
        // Use the selected member's actual folder, even from nested search results.
        const parent = new URL('.', selected.url).href
        const siblings = pack.items.flatMap(({ entry }) =>
          entry && new URL('.', entry.url).href === parent ? [entry] : [],
        ).sort(compareEntries(initialQuery))
        onPlayMember(selected, siblings, { pack, prefix, query, limit })
        return
      }
    }
    setSelection(item ?? null)
    if (item && format === 'comic') {
      const page = pages.indexOf(item)
      if (page >= 0) saveProgress(id, page)
    }
    root.current?.focus({ preventScroll: true })
  }
  function go(path: string) {
    setPrefix(path)
    setQuery('')
    setLimit(100)
    show()
  }
  if (error) return <PreviewError>无法打开压缩包 · {error}</PreviewError>
  if (!items) return <p className="stage-message">正在读取压缩包目录…</p>
  return (
    <div
      className="package-view"
      ref={root}
      tabIndex={-1}
      onKeyDown={(e) => {
        if (index < 0 || (e.target as HTMLElement).closest('select, input, video, audio')) return
        const step = e.key === 'ArrowLeft' ? -1 : e.key === 'ArrowRight' ? 1 : 0
        if (step) {
          e.preventDefault()
          e.stopPropagation()
          if (pages[index + step]) show(pages[index + step])
        }
      }}
    >
      {active ? (
        <RecoveryActions value={null}>
          <MemberView key={active.path} item={active} toolbarHost={props.toolbarHost} back={() => show()}>
            {index >= 0 && (
              <div className="steps">
                <button
                  aria-label="上一页"
                  disabled={index === 0}
                  onClick={() => show(pages[index - 1])}
                >
                  <ChevronLeft />
                </button>
                <span title={index + 1 + ' / ' + pages.length}>{index + 1} / {pages.length}</span>
                <button
                  aria-label="下一页"
                  disabled={index === pages.length - 1}
                  onClick={() => show(pages[index + 1])}
                >
                  <ChevronRight />
                </button>
              </div>
            )}
          </MemberView>
        </RecoveryActions>
      ) : (
        <>
          <PreviewTools host={props.toolbarHost} className="package-tools">
            <button
              aria-label="压缩包上一级"
              disabled={!prefix && !query}
              onClick={() => go(query ? prefix : prefix.replace(/[^/]+\/$/, ''))}
            >
              <ArrowUp />
            </button>
            <span className="package-path" title={locationLabel}>{locationLabel}</span>
            <input
              aria-label="搜索压缩包"
              placeholder="搜索压缩包"
              value={query}
              onChange={(e) => {
                setQuery(e.target.value)
                setLimit(100)
              }}
            />
            {!!pages.length && (
              <button onClick={() => show(pages[0])}>看图 · {pages.length}</button>
            )}
          </PreviewTools>
          <div className="package-list" key={prefix + query}>
            {list.slice(0, limit).map((item) => (
              <button
                key={item.path}
                onClick={() => (item.directory ? go(item.path + '/') : show(item))}
              >
                <MemberIcon item={item} />
                <span>{query ? item.path : item.path.slice(prefix.length)}</span>
                <small>
                  {item.directory ? '' : item.encrypted ? '加密' : readableSize(item.size)}
                </small>
              </button>
            ))}
            {list.length > limit && <button onClick={() => setLimit(limit + 100)}>加载更多</button>}
          </div>
        </>
      )}
    </div>
  )
}
