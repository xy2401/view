import { lazy, useEffect, useMemo, useRef, useState } from 'react'
import { ArrowUp, ChevronLeft, ChevronRight, File, Folder, FolderOpen } from 'lucide-react'
import type { Entry } from '../sources'
import { classifyPrefix } from '../sources/detect'
import { mediaKind, readableSize } from '../browser/Files'
import { openZip, type Member, type Package } from './packages'
import { RegisteredView, detectFormat, type ViewerProps } from './registry'
import { DownloadButton } from './DownloadButton'
import { ImagePreview } from './ImagePreview'
import { TextPreview } from './Preview'
import { PreviewError, RecoveryActions } from './PreviewError'
import { progressId, readProgress, saveProgress } from './progress'

const Pdf = lazy(() => import('./Pdf'))
const order = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' })

function MemberView({ item }: { item: Member }) {
  const [data, setData] = useState<{ entry: Entry; bytes: Uint8Array }>()
  const [error, setError] = useState('')
  const [checked, setChecked] = useState(false)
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
          entry: { name: item.path.split('/').at(-1)!, url, directory: false, size: blob.size },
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
  if (error)
    return (
      <p className="stage-message" role="alert">
        {error}
      </p>
    )
  if (!data) return <p className="stage-message">正在读取…</p>
  const { entry, bytes } = data
  const kind = classifyPrefix(bytes) ?? mediaKind(entry.name)
  const format = detectFormat(entry.name, bytes)
  return (
    <>
      <div className="member-name">
        <span title={item.path}>{item.path}</span>
        <DownloadButton entry={entry} />
      </div>
      {kind === 'image' ? (
        <ImagePreview
          entry={entry}
          fullscreen={false}
          coverAction={null}
          onCheckerboard={setChecked}
          checked={checked}
          previous={null}
          commands={commands}
          ready={() => {}}
          playing={false}
          onError={() => setError('无法解码图片')}
        />
      ) : kind === 'text' ? (
        <TextPreview entry={entry} markdown={/\.(?:md|markdown)$/i.test(entry.name)} />
      ) : kind === 'pdf' ? (
        <Pdf url={entry.url} progressKey="" />
      ) : kind === 'video' ? (
        <video controls src={entry.url} playsInline />
      ) : kind === 'audio' ? (
        <audio controls src={entry.url} />
      ) : format && format !== 'archive' && format !== 'comic' ? (
        <RegisteredView entry={entry} format={format} />
      ) : (
        <p className="stage-message">可下载此条目后查看。</p>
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

export default function ArchiveView({ file, entry, format }: ViewerProps) {
  const [items, setItems] = useState<Member[]>()
  const [error, setError] = useState('')
  const [prefix, setPrefix] = useState('')
  const [query, setQuery] = useState('')
  const [limit, setLimit] = useState(100)
  const [active, setActive] = useState<Member>()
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
    let pack: Package | undefined
    async function open() {
      const signature = await file.slice(0, 2).text()
      const reader = signature === 'PK' ? openZip : (await import('./nativeArchive')).openNative
      const next = await reader(file, signal)
      if (signal.aborted) return next.close()
      pack = next
      setItems(next.items)
    }
    void open().catch((err) => {
      if (!signal.aborted) setError(err.message || '压缩包无效')
    })
    return () => {
      controller.abort()
      pack?.close()
    }
  }, [file])
  useEffect(() => {
    if (format === 'comic' && pages.length) setActive(pages[readProgress(id)] ?? pages[0])
  }, [format, pages, id])
  const list = useMemo(() => directory(items ?? [], prefix, query), [items, prefix, query])
  const index = active ? pages.indexOf(active) : -1
  function show(item?: Member) {
    setActive(item)
    if (item && format === 'comic' && pages.includes(item)) saveProgress(id, pages.indexOf(item))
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
        <>
          <div className="media-tools">
            <button onClick={() => show()}>
              <FolderOpen />
              返回目录
            </button>
            {index >= 0 && (
              <div className="steps">
                <button
                  aria-label="上一页"
                  disabled={index === 0}
                  onClick={() => show(pages[index - 1])}
                >
                  <ChevronLeft />
                </button>
                {index + 1} / {pages.length}
                <button
                  aria-label="下一页"
                  disabled={index === pages.length - 1}
                  onClick={() => show(pages[index + 1])}
                >
                  <ChevronRight />
                </button>
              </div>
            )}
          </div>
          <RecoveryActions value={null}>
            <MemberView key={active.path} item={active} />
          </RecoveryActions>
        </>
      ) : (
        <>
          <div className="media-tools">
            <button
              aria-label="压缩包上一级"
              disabled={!prefix && !query}
              onClick={() => go(query ? prefix : prefix.replace(/[^/]+\/$/, ''))}
            >
              <ArrowUp />
            </button>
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
          </div>
          <small className="package-path">
            {query ? '搜索结果' : '/' + prefix} · {list.length} 项
          </small>
          <div className="package-list" key={prefix + query}>
            {list.slice(0, limit).map((item) => (
              <button
                key={item.path}
                onClick={() => (item.directory ? go(item.path + '/') : show(item))}
              >
                {item.directory ? <Folder /> : <File />}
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
