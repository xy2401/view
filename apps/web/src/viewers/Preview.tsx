import {
  Fragment,
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react'
import {
  Binary,
  BookOpen,
  ChevronLeft,
  ChevronRight,
  FileText,
  Info,
  Maximize2,
  Minimize2,
  X,
} from 'lucide-react'
import type { Entry } from '../sources'
import type { ObservedKinds } from '../sources/fileQuery'
import { FileIcon, mediaKind, readableSize, type MediaKind } from '../browser/Files'
import { formats, type Format } from '../sources/fileQuery'
import { detectFormat, RegisteredView } from './registry'
import { classifyPrefix, readPrefix } from '../sources/detect'
import { IdentifyFormat } from './IdentifyFormat'
import { PreviewError, RecoveryActions } from './PreviewError'
import {
  ImagePreview,
  ImageTools,
  PhotoPlaceholder,
  type PhotoFrame,
  type ImageCommand,
  type ImageToolState,
} from './ImagePreview'
import { cachedPhoto, focusPhoto, photoKey, prefetchPhotos } from './photoCache'
import { commandNames, type Command } from '../settings/browsing'
import { FullscreenButton, FullscreenControls, useFullscreen } from './FullscreenButton'
import { DownloadButton } from './DownloadButton'
import { PlaybackMode, nextIndex } from './PlaybackMode'
import { playbackSettings } from './playback'
import { MediaPlayer } from './MediaPlayer'
import { progressId, readProgress, saveProgress } from './progress'
import type { ChangeBar, OpenMode, ViewerPreferences } from '../settings/preferences'

const Code = lazy(() => import('./Code'))
const Pdf = lazy(() => import('./Pdf'))
const Markdown = lazy(() => import('./Markdown'))
const textLimit = 256 * 1024
export function TextPreview({ entry, markdown }: { entry: Entry; markdown: boolean }) {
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
  if (error) return <PreviewError>{error}</PreviewError>
  return (
    <div className="text-preview" ref={container}>
      {truncated && <p>显示前 256 KB</p>}
      {markdown && text !== null ? (
        <Suspense fallback="正在排版…">
          <Markdown text={text} />
        </Suspense>
      ) : text &&
        text.length < 65536 &&
        /\.(?:c|cc|cpp|css|go|h|html|ini|java|js|json|jsx|mjs|py|rs|sh|toml|ts|tsx|xml|ya?ml)$/i.test(
          entry.name,
        ) ? (
        <Suspense fallback={<pre>{text}</pre>}>
          <Code text={text} name={entry.name} />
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
  remote: boolean
  observed: ObservedKinds
  preferences: ViewerPreferences
  onBarChange: ChangeBar
  onCheckerboard: (value: boolean) => void
  entry: Entry
  entries: Entry[]
  directoryEntries: Entry[]
  star: React.ReactNode
  coverAction: React.ReactNode
  suspended: boolean
  expanded: boolean
  onExpand: () => void
  onSelect: (entry: Entry) => void
  onClose: () => void
}

// Keep file-specific state separate from the long-lived preview and fullscreen controls.
interface FileState {
  key: string
  hit: boolean
  kind: MediaKind | null
  registered?: Format
  mediaCrossOrigin?: 'anonymous'
  override?: OpenMode
  metadata?: string
  error?: string
  displayed: boolean
  playOnLoad: boolean
}

function useFileState(entry: Entry, autoplay: string | null) {
  const key = photoKey(entry)
  function initial(): FileState {
    const hit = !!cachedPhoto(entry)
    return {
      key,
      hit,
      kind: hit ? 'image' : null,
      displayed: false,
      playOnLoad: autoplay === entry.url,
    }
  }
  const [file, setFile] = useState(initial)
  if (file.key !== key) setFile(initial())
  const update = useCallback(
    (change: Partial<FileState>) =>
      setFile((current) => (current.key === key ? { ...current, ...change } : current)),
    [key],
  )
  return { file, update }
}

const labels = {
  image: '图片',
  video: '视频',
  audio: '音频',
  pdf: 'PDF',
  text: '文本',
  other: '文件',
}
export function Preview({
  remote,
  preferences,
  onBarChange,
  onCheckerboard,
  entry,
  entries,
  directoryEntries,
  star,
  coverAction,
  suspended,
  onSelect,
  onClose,
  expanded,
  onExpand,
  observed,
}: Props) {
  const [details, setDetails] = useState(false)
  const stepping = useRef(false)
  const autoplay = useRef<string | null>(null)
  const { file, update } = useFileState(entry, autoplay.current)
  const {
    key,
    hit,
    kind,
    registered,
    mediaCrossOrigin,
    override,
    metadata,
    error,
    displayed,
    playOnLoad,
  } = file
  useLayoutEffect(() => {
    autoplay.current = null
  }, [entry.url])
  const previous = useRef<PhotoFrame | null>(null)
  // null = single page. A scan set may or may not start with a standalone cover.
  const [cover, setCover] = useState<boolean | null>(null)
  const [playing, setPlaying] = useState(false)
  const direction = useRef(1)
  useLayoutEffect(() => () => focusPhoto(), [])
  const neighbors = useMemo(
    () =>
      entries.filter((e) => {
        if (e.directory) return false
        const kind = observed.get(e) ?? mediaKind(e.name)
        return kind === 'image' || kind === 'video'
      }),
    [entries, observed],
  )
  const position = useMemo(
    () => neighbors.findIndex((item) => item.url === entry.url),
    [neighbors, entry.url],
  )
  const lastIndex = useRef(position)
  useLayoutEffect(() => {
    if (position >= 0 && lastIndex.current >= 0 && position !== lastIndex.current)
      direction.current = Math.sign(position - lastIndex.current)
    lastIndex.current = position
  }, [position])
  const [playMode, setPlayMode] = useState(playbackSettings.previewMode)
  const [imageTools, setImageTools] = useState<ImageToolState>({ percent: 100, fitted: true })
  const [playbackSlot, setPlaybackSlot] = useState<HTMLDivElement | null>(null)
  const close = useRef<HTMLButtonElement>(null)
  const frame = useRef<HTMLDivElement>(null)
  const fullscreen = useFullscreen('preview')
  useLayoutEffect(() => {
    // The header that held focus is hidden on entering fullscreen.
    if (fullscreen) frame.current?.focus({ preventScroll: true })
    else setCover(null)
  }, [fullscreen])
  useLayoutEffect(() => {
    // Keep focus on the current control when an automatic advance replaces the picture.
    if (stepping.current) {
      const active = document.activeElement
      if (!frame.current?.contains(active) || active?.matches(':disabled'))
        frame.current?.focus({ preventScroll: true })
    } else if (expanded && !fullscreen) close.current?.focus({ preventScroll: true })
    stepping.current = false
  }, [expanded, fullscreen, key])
  const commands = useRef<((cmd: ImageCommand) => void) | null>(null)
  const { browsing } = preferences
  useEffect(() => {
    if (hit) {
      observed.set(entry, 'image')
      return
    }
    const controller = new AbortController()
    async function identify() {
      if (entry.bookRoot) {
        update({ registered: 'epub', kind: 'other' })
        return
      }
      let detected: MediaKind | null = null
      let registered: Format | undefined
      let mediaCrossOrigin: 'anonymous' | undefined
      try {
        const bytes = await readPrefix(entry.url, controller.signal)
        detected = classifyPrefix(bytes)
        registered = detectFormat(entry.name, bytes)
        if (controller.signal.aborted) return
        const url = new URL(entry.url)
        if (
          (url.protocol === 'https:' || url.protocol === 'http:') &&
          url.origin !== location.origin
        ) {
          // Keep the successful CORS mode when media has a misleading Content-Type.
          mediaCrossOrigin = 'anonymous'
        }
      } catch (err) {
        if (controller.signal.aborted) return
        const status = err instanceof Error && 'status' in err ? err.status : undefined
        if (status === 401 || status === 403 || status === 404 || status === 410) {
          update({ error: '此文件不存在或无法访问。' })
          return
        }
        // A remote server can permit media embedding while disallowing fetch.
        // The name still gives us a viewer to try in that case.
      }
      if (controller.signal.aborted) return
      const resolved = detected ?? observed.get(entry) ?? mediaKind(entry.name)
      if (detected) observed.set(entry, resolved)
      update({ kind: resolved, registered, mediaCrossOrigin })
    }
    void identify()
    return () => controller.abort()
  }, [entry, observed, hit, update])

  // Keep navigation available while the next file's signature is still loading.
  const navigationKind = kind ?? observed.get(entry) ?? mediaKind(entry.name)
  const visual = navigationKind === 'image' || navigationKind === 'video'
  const candidates =
    visual && position >= 0
      ? neighbors
      : entries.filter((e) => {
          if (e.directory) return false
          if (e.url === entry.url) return true
          const other = observed.get(e) ?? mediaKind(e.name)
          return visual ? other === 'image' || other === 'video' : other === navigationKind
        })
  const extraPhoto = position < 0 && navigationKind === 'image' ? entry.url : null
  const pictures = useMemo(
    () =>
      fullscreen && navigationKind === 'image'
        ? candidates.filter(
            (e) => e.url === extraPhoto || (observed.get(e) ?? mediaKind(e.name)) === 'image',
          )
        : [],
    [fullscreen, navigationKind, candidates, observed, extraPhoto],
  )
  const dual = cover !== null && pictures.length > 1
  let siblings = dual ? pictures : candidates
  let index = siblings === neighbors ? position : siblings.findIndex((e) => e.url === entry.url)
  if (index < 0) {
    index = siblings.length
    siblings = [...siblings, entry]
  }
  const companion = dual && !(cover && index === 0) ? siblings[index + 1] : undefined
  const before = dual && index > 0 ? Math.max(index - 2, 0) : index - 1
  const after = index + (companion ? 2 : 1)
  useLayoutEffect(() => {
    focusPhoto(entry, companion)
  }, [entry, companion])
  function choose(n: number) {
    const next = siblings[n]
    if (next) {
      stepping.current = true
      onSelect(next)
    }
  }

  function turn(delta: number) {
    choose(delta < 0 ? before : after)
  }
  function pickPage(n: number) {
    // A filmstrip pick starts a new pair, so a stray cover can be realigned.
    setCover(n % 2 === 1)
    choose(n)
  }
  function toggleSpread() {
    commands.current?.('fit')
    if (dual) {
      setCover(null)
      return
    }
    const current = pictures.findIndex((e) => e.url === entry.url)
    // Opening the book at the very end should still show two pages.
    const start = Math.min(current, pictures.length - 2)
    setCover(start % 2 === 1)
    if (current !== start) choose(siblings.indexOf(pictures[start]))
  }

  const format = kind === 'other' ? registered : undefined
  const isMarkdown = /\.(md|markdown)$/i.test(entry.name)
  const type = kind === 'text' && isMarkdown ? 'markdown' : kind
  const switchable = format !== 'psd' && type !== null && type !== 'image' && type !== 'video'
  const mode = switchable
    ? (override ?? (format ? 'preview' : preferences.openAs[type]) ?? 'preview')
    : 'preview'
  const failed = () => update({ error: '当前设备无法预览此文件。' })
  const expandTitle = expanded ? '返回列表' : '放大预览'
  const immersive = fullscreen && mode === 'preview' && (visual || kind === 'pdf')
  const pdfFullscreen = immersive && kind === 'pdf'
  const photoMode = mode === 'preview' && navigationKind === 'image' && !error
  const unsupported = kind === 'other' && !format
  const showInfo = details && !pdfFullscreen
  const showPlayback = mode === 'preview' && (kind === 'video' || kind === 'audio')
  const showMarkdownSwitch = type === 'markdown' && mode !== 'hex'
  const canStep = siblings.length > 1
  function inspectAs(next: OpenMode) {
    setDetails(false)
    update({ override: next })
    frame.current?.focus({ preventScroll: true })
  }
  const checks = kind !== null && !entry.bookRoot && (
    <div className="file-checks">
      <IdentifyFormat
        url={entry.url}
        currentKind={kind}
        onOpenAs={(next) => {
          if (next === 'other') return
          observed.set(entry, next)
          setDetails(false)
          update({ error: '', override: 'preview', kind: next })
        }}
      />
      {unsupported && mode !== 'source' && (
        <button onClick={() => inspectAs('source')}>
          <FileText />
          按文本查看
        </button>
      )}
      {switchable && mode !== 'hex' && (
        <button onClick={() => inspectAs('hex')}>
          <Binary />
          十六进制
        </button>
      )}
    </div>
  )
  const togglePlay = () => setPlaying(!playing)
  const toolProps = {
    commands,
    checked: preferences.checkerboard,
    onCheckerboard,
    playing,
    togglePlay,
    coverAction,
  }
  const jump = useEffectEvent(turn)
  const wheelNavigation = (expanded || fullscreen) && mode === 'preview' && visual && !suspended
  useEffect(() => {
    const node = frame.current
    if (!wheelNavigation || !node) return
    let last = -Infinity
    let direction = 0
    function wheel(event: WheelEvent) {
      if (
        event.defaultPrevented ||
        event.ctrlKey ||
        event.metaKey ||
        event.altKey ||
        event.shiftKey ||
        !event.deltaY ||
        Math.abs(event.deltaX) > Math.abs(event.deltaY)
      )
        return
      const target = event.target as Element
      const image = target.closest<HTMLElement>('.image-frame:not(.holding)')
      if (!image && !target.closest('.media-player.video')) return
      if (image && image.scrollHeight > image.clientHeight + 1) return
      event.preventDefault()
      if (image && image.scrollWidth > image.clientWidth + 1) {
        const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? image.clientWidth : 1
        image.scrollLeft += event.deltaY * unit
        return
      }
      const sign = Math.sign(event.deltaY)
      // One trackpad gesture should not skip across an image/video transition.
      if (sign === direction && event.timeStamp - last < 220) return
      last = event.timeStamp
      direction = sign
      jump(sign)
    }
    node.addEventListener('wheel', wheel, { passive: false })
    return () => node.removeEventListener('wheel', wheel)
  }, [wheelNavigation])
  const run = useEffectEvent((cmd: Command) => {
    if (cmd === 'expand') {
      if (fullscreen) void document.exitFullscreen()
      else onExpand()
    } else if (cmd === 'info') setDetails(!details)
    else if (cmd === 'play') togglePlay()
    else commands.current?.(cmd)
  })
  useEffect(() => {
    if (!photoMode || suspended) return
    function key(e: KeyboardEvent) {
      if (
        e.defaultPrevented ||
        e.ctrlKey ||
        e.metaKey ||
        e.altKey ||
        e.isComposing ||
        document.querySelector('dialog[open]')
      )
        return
      const target = e.target as HTMLElement
      if (target.closest('input,select,textarea,[contenteditable=true],video,audio,dialog')) return
      const code = e.key === ' ' ? 'Space' : e.key.toUpperCase()
      const cmd = commandNames.find((name) => browsing.keys[name] === code)
      if (!cmd) return
      if (
        code === 'Space' &&
        target.closest('button:not([data-entry-url])') &&
        !(expanded && target === close.current)
      )
        return
      e.preventDefault()
      if (!e.repeat) run(cmd)
    }
    function side(e: MouseEvent) {
      if ((e.button !== 3 && e.button !== 4) || document.querySelector('dialog[open]')) return
      if (!expanded && !fullscreen && !frame.current?.contains(e.target as Node)) return
      e.preventDefault()
      if (e.type === 'mousedown') jump(e.button === 3 ? -1 : 1)
    }
    window.addEventListener('keydown', key)
    window.addEventListener('mousedown', side, true)
    window.addEventListener('mouseup', side, true)
    return () => {
      window.removeEventListener('keydown', key)
      window.removeEventListener('mousedown', side, true)
      window.removeEventListener('mouseup', side, true)
    }
  }, [photoMode, suspended, browsing, expanded, fullscreen])
  useEffect(() => {
    if (!photoMode) {
      previous.current = null
      if (playing) setPlaying(false)
      return
    }
    if (!displayed || suspended || !browsing.ahead || (remote && !browsing.network)) return
    const targets: Entry[] = []
    for (let distance = 1; distance <= browsing.ahead; distance++) {
      for (const sign of [direction.current, -direction.current]) {
        const other = siblings[sign === 1 ? after + distance - 1 : index - distance]
        if (other && (observed.get(other) ?? mediaKind(other.name)) === 'image') targets.push(other)
      }
    }
    return prefetchPhotos(targets)
  }, [displayed, suspended, browsing, remote, photoMode, playing, neighbors, index, after, dual])
  const advance = useEffectEvent(() => {
    if (document.hidden || document.querySelector('dialog[open]')) return
    if (dual) {
      const target = after < siblings.length ? after : 0
      if (target === index) setPlaying(false)
      else choose(target)
      return
    }
    for (let offset = 1; offset < siblings.length; offset++) {
      const next = (index + offset) % siblings.length
      const item = siblings[next]
      if ((observed.get(item) ?? mediaKind(item.name)) === 'image') {
        choose(next)
        return
      }
    }
    setPlaying(false)
  })
  useEffect(() => {
    if (!displayed || !playing || !photoMode || suspended) return
    const timer = setInterval(advance, browsing.seconds * 1000)
    return () => clearInterval(timer)
  }, [displayed, playing, photoMode, suspended, browsing.seconds, key, dual])
  return (
    <div
      className={'preview-content' + (immersive ? ' immersive' : '')}
      role={expanded ? 'dialog' : 'region'}
      aria-modal={expanded || undefined}
      ref={frame}
      tabIndex={-1}
      aria-label={'预览 ' + entry.name}
      onKeyDown={(e) => {
        if (pdfFullscreen || e.altKey || e.metaKey || e.ctrlKey) return
        const target = e.target as HTMLElement
        if (target.closest('dialog, video, audio, input, select, textarea')) return
        if (
          e.key === 'ArrowRight' ||
          e.key === 'ArrowLeft' ||
          (fullscreen && photoMode && (e.key === 'PageDown' || e.key === 'PageUp'))
        ) {
          e.preventDefault()
          turn(e.key === 'ArrowRight' || e.key === 'PageDown' ? 1 : -1)
        }
      }}
    >
      <Fragment key={key}>
        <header className="pane-heading preview-heading">
          <FileIcon entry={entry} />
          <div className="heading-text">
            <h2 title={entry.name}>{entry.name}</h2>
            <small title={metadata}>
              {format ? formats[format].label : kind ? labels[kind] : '文件'}
              {entry.size !== undefined && ' · ' + readableSize(entry.size)}
              {metadata && ' · ' + metadata}
            </small>
          </div>
          {showPlayback && <PlaybackMode value={playMode} change={setPlayMode} />}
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
        {showInfo && (
          <dl className="file-details">
            {metadata && (
              <div>
                <dt>媒体信息</dt>
                <dd>{metadata}</dd>
              </div>
            )}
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
              <dd>{format ? formats[format].label : kind ? labels[kind] : '—'}</dd>
            </div>
            <div className="original-file">
              <dt>原文件</dt>
              <dd>
                <DownloadButton entry={entry} showLabel />
                {checks}
              </dd>
            </div>
          </dl>
        )}
        <RecoveryActions value={showInfo || mode !== 'preview' ? null : checks}>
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
              <PreviewError>{error}</PreviewError>
            ) : kind === null && photoMode && (previous.current || entry.thumbnailUrl) ? (
              <PhotoPlaceholder previous={previous.current} entry={entry} />
            ) : kind === null ? (
              <p className="stage-message" role="status">
                正在打开文件…
              </p>
            ) : format ? (
              <RegisteredView key={format} entry={entry} format={format} />
            ) : kind === 'image' ? (
              <ImagePreview
                {...toolProps}
                fullscreen={fullscreen}
                onToolsChange={setImageTools}
                entry={entry}
                companion={companion}
                previous={previous.current}
                ready={(photo) => {
                  previous.current = photo
                  update({ displayed: true })
                }}
                crossOrigin={mediaCrossOrigin}
                onError={failed}
              />
            ) : kind === 'video' || kind === 'audio' ? (
              <MediaPlayer
                controlsHost={playbackSlot}
                autoplay={playOnLoad || (kind === 'video' && preferences.autoplayVideo)}
                onMetadata={(metadata) => update({ metadata })}
                seek={preferences.seek}
                onEnded={(element) => {
                  const playlist = siblings.filter(
                    (item) =>
                      item.url === entry.url ||
                      (observed.get(item) ?? mediaKind(item.name)) === kind,
                  )
                  const pos = playlist.findIndex((item) => item.url === entry.url)
                  const next = playlist[nextIndex(playMode, pos, playlist.length)]
                  if (!next) return
                  if (next.url === entry.url) {
                    element.currentTime = 0
                    void element.play().catch(() => {})
                  } else {
                    autoplay.current = next.url
                    onSelect(next)
                  }
                }}
                autoSubtitles={preferences.subtitles}
                entry={entry}
                siblings={directoryEntries}
                kind={kind}
                crossOrigin={mediaCrossOrigin}
                suspended={suspended}
              />
            ) : kind === 'pdf' ? (
              <Suspense fallback={<p role="status">正在读取 PDF…</p>}>
                <Pdf
                  url={entry.url}
                  progressKey={progressId(entry, 'pdf')}
                  fullscreen={pdfFullscreen ? { preferences, onBarChange } : undefined}
                />
              </Suspense>
            ) : kind === 'text' ? (
              <TextPreview key="preview" entry={entry} markdown={isMarkdown} />
            ) : (
              <div className="stage-message">
                <FileIcon entry={entry} />
                <p>暂未支持此文件的预览</p>
                {!showInfo && checks}
              </div>
            )}
          </div>
        </RecoveryActions>
        {(showPlayback || showMarkdownSwitch || mode !== 'preview' || canStep) && (
          <footer className="preview-footer">
            {showPlayback && <div className="playback-slot" ref={setPlaybackSlot} />}
            {showMarkdownSwitch ? (
              <div className="view-controls">
                <button
                  aria-pressed={mode === 'preview'}
                  onClick={() => update({ override: 'preview' })}
                >
                  预览
                </button>
                <button
                  aria-pressed={mode === 'source'}
                  onClick={() => update({ override: 'source' })}
                >
                  源码
                </button>
              </div>
            ) : (
              mode !== 'preview' && (
                <button className="text-btn" onClick={() => inspectAs('preview')}>
                  <ChevronLeft />
                  返回预览
                </button>
              )
            )}
            {canStep && (
              <div className="steps">
                <button
                  disabled={index <= 0}
                  className="icon-btn"
                  aria-label="上一个"
                  onClick={() => turn(-1)}
                >
                  <ChevronLeft />
                </button>
                <span>
                  {kind === 'pdf' && '文件 '}
                  {index + 1} / {siblings.length}
                </span>
                <button
                  disabled={index >= siblings.length - 1}
                  className="icon-btn"
                  aria-label="下一个"
                  onClick={() => turn(1)}
                >
                  <ChevronRight />
                </button>
              </div>
            )}
          </footer>
        )}
      </Fragment>
      {immersive && visual && (
        <FullscreenControls
          scope="preview"
          preferences={preferences}
          onBarChange={onBarChange}
          navigation={{
            entries: siblings,
            index,
            choose,
            spread: dual ? { before, after, pick: pickPage } : undefined,
          }}
          video={navigationKind === 'video'}
        >
          {photoMode && pictures.length > 1 && (
            <button
              className="icon-btn"
              aria-label="双页阅读"
              aria-pressed={dual}
              title={dual ? '切换为单页阅读' : '双页阅读'}
              onClick={toggleSpread}
            >
              <BookOpen />
            </button>
          )}
          {photoMode && <ImageTools {...toolProps} state={imageTools} />}
        </FullscreenControls>
      )}
    </div>
  )
}
