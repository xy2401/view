import { lazy, Suspense, useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react'
import { ChevronLeft, ChevronRight, Info, Maximize2, Minimize2, X } from 'lucide-react'
import type { Entry } from '../sources'
import { FileIcon, mediaKind, readableSize, type MediaKind } from '../browser/Files'
import { detectKind, readPrefix } from '../sources/detect'
import { IdentifyFormat } from './IdentifyFormat'
import { ImagePreview } from './ImagePreview'
import { FullscreenButton, FullscreenControls, useFullscreen } from './FullscreenButton'
import { DownloadButton } from './DownloadButton'
import { MediaPlayer } from './MediaPlayer'
import { progressId, readProgress, saveProgress } from './progress'
import type { OpenMode, ViewerPreferences } from '../settings/preferences'

const Pdf = lazy(() => import('./Pdf'))
const Markdown = lazy(() => import('./Markdown'))
const textLimit = 256 * 1024
function TextPreview({ entry, markdown }: { entry: Entry; markdown: boolean }) {
  const url = entry.url
  const id = progressId(entry, markdown ? 'markdown' : 'text')
  const container = useRef<HTMLDivElement>(null)
  const [text, setText] = useState<string | null>(null)
  const [error, setError] = useState('')
  const [truncated, setTruncated] = useState(false)
  useEffect(() => {
    const controller = new AbortController()
    async function load() {
      const res = await fetch(url, { signal: controller.signal })
      if (!res.ok || !res.body) throw new Error('无法读取文本')
      const reader = res.body.getReader()
      const decoder = new TextDecoder()
      let result = '',
        size = 0
      while (true) {
        const { done, value } = await reader.read()
        if (done) break
        const chunk = value.subarray(0, textLimit - size)
        size += chunk.length
        result += decoder.decode(chunk, { stream: true })
        if (chunk.length < value.length) {
          if (!controller.signal.aborted) setTruncated(true)
          await reader.cancel()
          break
        }
      }
      if (!controller.signal.aborted) setText(result + decoder.decode())
    }
    void load().catch(() => {
      if (!controller.signal.aborted) setError('无法读取文本')
    })
    return () => controller.abort()
  }, [url])
  useLayoutEffect(() => {
    const node = container.current
    if (text == null || !node) return
    const saved = readProgress(id)
    let restored = false
    let timer: number | undefined
    function restore() {
      const range = node!.scrollHeight - node!.clientHeight
      if (
        restored ||
        !node!.clientHeight ||
        !range ||
        (markdown && !node!.querySelector('article'))
      )
        return
      node!.scrollTop = saved * range
      restored = true
    }
    const observer = new MutationObserver(restore)
    observer.observe(node, { childList: true, subtree: true })
    const size = new ResizeObserver(restore)
    size.observe(node)
    restore()
    let fraction = saved
    function save() {
      clearTimeout(timer)
      if (restored) saveProgress(id, fraction)
    }
    function scroll() {
      const range = node!.scrollHeight - node!.clientHeight
      if (!restored || range <= 0 || !node!.clientHeight) return
      fraction = Math.min(1, node!.scrollTop / range)
      clearTimeout(timer)
      timer = window.setTimeout(save, 350)
    }
    node.addEventListener('scroll', scroll)
    window.addEventListener('pagehide', save)
    return () => {
      save()
      observer.disconnect()
      size.disconnect()
      node.removeEventListener('scroll', scroll)
      window.removeEventListener('pagehide', save)
    }
  }, [id, text, markdown])
  if (error) return <p role="alert">{error}</p>
  return (
    <div className="text-preview" ref={container}>
      {truncated && <p>显示前 256 KB</p>}
      {markdown && text !== null ? (
        <Suspense fallback="正在排版…">
          <Markdown text={text} />
        </Suspense>
      ) : (
        <pre>{text ?? '正在读取…'}</pre>
      )}
    </div>
  )
}

function HexPreview({ url }: { url: string }) {
  const [text, setText] = useState('正在读取…')
  useEffect(() => {
    const controller = new AbortController()
    void readPrefix(url, controller.signal)
      .then((data) => {
        const lines = []
        for (let i = 0; i < data.length; i += 8) {
          const hex = Array.from(data.subarray(i, i + 8), (n) =>
            n.toString(16).padStart(2, '0'),
          ).join(' ')
          lines.push(i.toString(16).padStart(6, '0') + '   ' + hex)
        }
        setText(lines.join('\n') || '空文件')
      })
      .catch(() => {
        if (!controller.signal.aborted) setText('无法读取文件。')
      })
    return () => controller.abort()
  }, [url])
  return (
    <div className="text-preview">
      <small>十六进制 · 最多显示开头 4 KiB</small>
      <pre>{text}</pre>
    </div>
  )
}

interface Props {
  preferences: ViewerPreferences
  onCheckerboard: (value: boolean) => void
  entry: Entry
  entries: Entry[]
  directoryEntries: Entry[]
  star: React.ReactNode
  suspended: boolean
  expanded: boolean
  onExpand: () => void
  onSelect: (entry: Entry) => void
  onClose: () => void
}

export function Preview(props: Props) {
  const [observed] = useState(() => new Map<string, MediaKind>())
  const [details, setDetails] = useState(false)
  const stepping = useRef(false)
  return (
    <FilePreview
      key={props.entry.url}
      {...props}
      observed={observed}
      details={details}
      setDetails={setDetails}
      stepping={stepping}
    />
  )
}

const labels = {
  image: '图片',
  video: '视频',
  audio: '音频',
  pdf: 'PDF',
  text: '文本',
  other: '文件',
}
function FilePreview({
  preferences,
  onCheckerboard,
  entry,
  entries,
  directoryEntries,
  star,
  suspended,
  onSelect,
  onClose,
  expanded,
  onExpand,
  observed,
  details,
  setDetails,
  stepping,
}: Props & {
  stepping: RefObject<boolean>
  observed: Map<string, MediaKind>
  details: boolean
  setDetails: (v: boolean) => void
}) {
  const [override, setMode] = useState<OpenMode | null>(null)
  const close = useRef<HTMLButtonElement>(null)
  const frame = useRef<HTMLDivElement>(null)
  const fullscreen = useFullscreen('preview')
  useLayoutEffect(() => {
    // Each file gets a fresh viewer. Keep keyboard navigation in the preview after stepping.
    if (fullscreen || stepping.current) frame.current?.focus({ preventScroll: true })
    else if (expanded) close.current?.focus({ preventScroll: true })
    stepping.current = false
  }, [expanded, fullscreen, stepping])
  const [kind, setKind] = useState<MediaKind | null>(null)
  const [mediaCrossOrigin, setMediaCrossOrigin] = useState<'anonymous'>()
  const [error, setError] = useState('')
  useEffect(() => {
    const controller = new AbortController()
    async function identify() {
      let detected: MediaKind | null = null
      try {
        detected = await detectKind(entry.url, controller.signal)
        if (controller.signal.aborted) return
        const url = new URL(entry.url)
        if (
          (url.protocol === 'https:' || url.protocol === 'http:') &&
          url.origin !== location.origin
        ) {
          // Keep the successful CORS mode when media has a misleading Content-Type.
          setMediaCrossOrigin('anonymous')
        }
      } catch (err) {
        if (controller.signal.aborted) return
        const status = err instanceof Error && 'status' in err ? err.status : undefined
        if (status === 401 || status === 403 || status === 404 || status === 410) {
          setError('此文件不存在或无法访问。')
          return
        }
        // A remote server can permit media embedding while disallowing fetch.
        // The name still gives us a viewer to try in that case.
      }
      if (controller.signal.aborted) return
      const resolved = detected ?? mediaKind(entry.name)
      observed.set(entry.url, resolved)
      setKind(resolved)
    }
    void identify()
    return () => controller.abort()
  }, [entry.url, entry.name, observed])

  // Keep navigation available while the next file's signature is still loading.
  const navigationKind = kind ?? observed.get(entry.url) ?? mediaKind(entry.name)
  const visual = navigationKind === 'image' || navigationKind === 'video'
  const siblings = entries.filter((e) => {
    if (e.directory) return false
    if (e.url === entry.url) return true
    const other = observed.get(e.url) ?? mediaKind(e.name)
    return visual ? other === 'image' || other === 'video' : other === navigationKind
  })
  if (!siblings.some((e) => e.url === entry.url)) siblings.push(entry)
  const index = siblings.findIndex((e) => e.url === entry.url)
  function step(offset: number) {
    const next = siblings[index + offset]
    if (next) {
      stepping.current = true
      onSelect(next)
    }
  }

  const isMarkdown = /\.(md|markdown)$/i.test(entry.name)
  const type = kind === 'text' && isMarkdown ? 'markdown' : kind
  const mode = override ?? (type && preferences.openAs[type]) ?? 'preview'
  const failed = () => setError('当前设备无法预览此文件。')
  const expandTitle = expanded ? '返回列表' : '放大预览'
  const immersive = fullscreen && mode === 'preview' && visual
  return (
    <div
      className={'preview-content' + (immersive ? ' immersive' : '')}
      role={expanded ? 'dialog' : 'region'}
      aria-modal={expanded || undefined}
      ref={frame}
      tabIndex={-1}
      aria-label={'预览 ' + entry.name}
      onKeyDown={(e) => {
        if (e.altKey || e.metaKey || e.ctrlKey) return
        const target = e.target as HTMLElement
        if (target.closest('dialog, video, audio, input, select, textarea')) return
        if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
          e.preventDefault()
          step(e.key === 'ArrowRight' ? 1 : -1)
        }
      }}
    >
      <header className="pane-heading preview-heading">
        <FileIcon entry={entry} />
        <div className="heading-text">
          <h2 title={entry.name}>{entry.name}</h2>
          <small>
            {kind ? labels[kind] : '文件'}
            {entry.size !== undefined && ' · ' + readableSize(entry.size)}
          </small>
        </div>
        {star}
        <button
          className="icon-btn"
          title="文件信息"
          aria-label="文件信息"
          aria-expanded={details}
          onClick={() => setDetails(!details)}
        >
          <Info />
        </button>
        <button
          className="icon-btn"
          title={expandTitle}
          aria-label={expandTitle}
          onClick={onExpand}
        >
          {expanded ? <Minimize2 /> : <Maximize2 />}
        </button>
        <FullscreenButton scope="preview" />
        <button
          className="icon-btn"
          ref={close}
          aria-label="关闭预览栏"
          title="关闭预览栏"
          onClick={onClose}
        >
          <X />
        </button>
      </header>
      {details && (
        <dl className="file-details">
          <div>
            <dt>大小</dt>
            <dd>{readableSize(entry.size)}</dd>
          </div>
          <div>
            <dt>修改时间</dt>
            <dd>{entry.modified ? new Date(entry.modified).toLocaleString() : '—'}</dd>
          </div>
          <div>
            <dt>扩展名</dt>
            <dd>{entry.name.match(/\.([^.]+)$/)?.[1] ?? '无'}</dd>
          </div>
          <div>
            <dt>当前查看器</dt>
            <dd>{kind ? labels[kind] : '—'}</dd>
          </div>
          <div>
            <dt>原文件</dt>
            <dd>
              <DownloadButton entry={entry} showLabel />
            </dd>
          </div>
        </dl>
      )}
      <div
        className="preview-stage"
        onDoubleClick={(e) => {
          if (!(e.target as HTMLElement).closest('.image-frame, .pdf-page')) return
          if (fullscreen) void document.exitFullscreen()
          else onExpand()
        }}
      >
        {mode === 'hex' ? (
          <HexPreview url={entry.url} />
        ) : mode === 'source' ? (
          <TextPreview key="source" entry={entry} markdown={false} />
        ) : error ? (
          <p className="stage-message" role="alert">
            {error}
          </p>
        ) : kind === null ? (
          <p className="stage-message" role="status">
            正在识别文件…
          </p>
        ) : kind === 'image' ? (
          <ImagePreview
            fullscreen={fullscreen}
            checked={preferences.checkerboard}
            onCheckerboard={onCheckerboard}
            url={entry.url}
            name={entry.name}
            crossOrigin={mediaCrossOrigin}
            onError={failed}
          />
        ) : kind === 'video' || kind === 'audio' ? (
          <MediaPlayer
            autoSubtitles={preferences.subtitles}
            entry={entry}
            siblings={directoryEntries}
            kind={kind}
            crossOrigin={mediaCrossOrigin}
            suspended={suspended}
          />
        ) : kind === 'pdf' ? (
          <Suspense fallback={<p role="status">正在读取 PDF…</p>}>
            <Pdf url={entry.url} progressKey={progressId(entry, 'pdf')} />
          </Suspense>
        ) : kind === 'text' ? (
          <TextPreview key="preview" entry={entry} markdown={isMarkdown} />
        ) : (
          <div className="stage-message">
            <FileIcon entry={entry} />
            <p>暂未支持此文件的预览</p>
          </div>
        )}
      </div>
      <footer className="preview-footer">
        <div className="view-controls">
          <button aria-pressed={mode === 'preview'} onClick={() => setMode('preview')}>
            预览
          </button>
          {(kind !== 'text' || isMarkdown) && (
            <button aria-pressed={mode === 'source'} onClick={() => setMode('source')}>
              源码
            </button>
          )}
          <button aria-pressed={mode === 'hex'} onClick={() => setMode('hex')}>
            十六进制
          </button>
        </div>
        {kind !== null && (
          <IdentifyFormat
            url={entry.url}
            currentKind={kind}
            onOpenAs={(next) => {
              if (next === 'other') return
              observed.set(entry.url, next)
              setError('')
              setMode('preview')
              setKind(next)
            }}
          />
        )}
        <div className="steps">
          <button
            disabled={index <= 0}
            className="icon-btn"
            aria-label="上一个"
            onClick={() => step(-1)}
          >
            <ChevronLeft />
          </button>
          <span>
            {index + 1} / {siblings.length}
          </span>
          <button
            disabled={index >= siblings.length - 1}
            className="icon-btn"
            aria-label="下一个"
            onClick={() => step(1)}
          >
            <ChevronRight />
          </button>
        </div>
      </footer>
      {immersive && (
        <FullscreenControls
          scope="preview"
          previous={index > 0 ? () => step(-1) : undefined}
          next={index < siblings.length - 1 ? () => step(1) : undefined}
        />
      )}
    </div>
  )
}
