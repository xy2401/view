import {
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
  ChevronLeft,
  ChevronRight,
  CornerUpLeft,
  FileText,
  FolderOpen,
  Info,
  Maximize2,
  Minimize2,
  X,
} from 'lucide-react'
import type { Entry } from '../sources'
import type { ObservedKinds } from '../sources/fileQuery'
import { FileIcon, mediaKind, readableSize, type MediaKind } from '../browser/Files'
import { clockTime } from '../browser/VideoBadge'
import type { AudioInfo } from '../sources/audio'
import {
  dimensions, imageFields, mediaFields, readVideoInfo,
  type DetailFields, type PlaybackInfo, type ReportDetails,
} from '../sources/fileDetails'
import { formats, isMediaKind, type Format } from '../sources/fileQuery'
import type { ArchiveSource } from '../sources/archive'
import type { ArchiveLocation, PackageInfo } from './packages'
import { FileDetails } from './FileDetails'
import { detectFormat, RegisteredView } from './registry'
import { classifyPrefix, isTransportStream, readPrefix } from '../sources/detect'
import { isPlaylist } from '../sources/hls'
import { formatHint, IdentifyFormat } from './IdentifyFormat'
import { PreviewError, RecoveryActions } from './PreviewError'
import {
  ImagePreview,
  ImageToolbar,
  ImageTools,
  PhotoPlaceholder,
  type PhotoFrame,
  type ImageCommand,
  type ImageToolState,
} from './ImagePreview'
import { cachedPhoto, focusPhoto, photoKey, prefetchPhotos, rememberPhotoPrefix } from './photoCache'
import { commandNames, type Command } from '../settings/browsing'
import { SlideshowControls, startSlideshow } from './SlideshowControls'
import { SoundTurnSuspended, useSoundTurn } from './useSoundTurn'
import { FullscreenButton, FullscreenControls, useFullscreen } from './FullscreenButton'
import { PlaybackMode, nextIndex, usePlaybackMode } from './PlaybackMode'
import { SpreadButton, usePhotoSpread } from './usePhotoSpread'
import { photoPages } from './readingLayout'
import { PageCount } from './PageCount'
import { MediaPlayer } from './MediaPlayer'
import { mediaStep, useMediaWheel } from './mediaNavigation'
import { progressId, readProgress, saveProgress } from './progress'
import { setBar, setOpenMode, type ChangeBar, type OpenMode, type ViewerPreferences } from '../settings/preferences'

const Code = lazy(() => import('./Code'))
const Pdf = lazy(() => import('./Pdf'))
const Markdown = lazy(() => import('./Markdown'))
const textLimit = 256 * 1024
export function TextPreview({ entry, markdown, onDetails }: { entry: Entry; markdown: boolean; onDetails?: ReportDetails }) {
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
      let partial = false
      let result = '',
        size = 0
      while (true) {
        const { done, value } = await reader.read()
        if (done) break
        const chunk = value.subarray(0, textLimit - size)
        size += chunk.length
        result += decoder.decode(chunk, { stream: true })
        if (chunk.length < value.length) {
          partial = true
          if (!controller.signal.aborted) setTruncated(true)
          await reader.cancel()
          break
        }
      }
      if (controller.signal.aborted) return
      const content = result + decoder.decode()
      setText(content)
      const breaks = content.match(/\r\n?|\n/g) ?? []
      const endings: Record<string, string> = { '\r\n': 'CRLF', '\n': 'LF', '\r': 'CR' }
      onDetails?.({
        解码方式: 'UTF-8',
        换行符: new Set(breaks).size > 1 ? '混合' : endings[breaks[0] ?? ''],
        [partial ? '预览行数' : '行数']: breaks.length + Number(!!content && !/[\r\n]$/.test(content)),
        [partial ? '预览字符数' : '字符数']: Array.from(content).length.toLocaleString(),
      })
    }
    void load().catch(() => {
      if (!controller.signal.aborted) setError('无法读取文本')
    })
    return () => controller.abort()
  }, [url, onDetails])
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
        /\.(?:c|cc|cpp|css|go|h|html?|ini|java|js|json|jsx|mjs|ncx|opf|py|rels|rs|sh|toml|ts|tsx|xht(?:ml)?|xml|ya?ml)$/i.test(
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
  archiveSource?: ArchiveSource
  observed: ObservedKinds
  preferences: ViewerPreferences
  onPreferences: (change: Partial<ViewerPreferences>) => void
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
  transportStream?: boolean
  override?: 'preview'
  playback?: PlaybackInfo
  audio?: Omit<AudioInfo, 'image'>
  fields?: DetailFields
  extra?: DetailFields
  prefix?: Uint8Array
  packageInfo?: PackageInfo
  error?: string
  displayed: boolean
  playOnLoad: boolean
}

function useFileState(entry: Entry, autoplay: string | null) {
  const key = photoKey(entry)
  function initial(): FileState {
    const photo = cachedPhoto(entry)
    return {
      key,
      hit: !!photo,
      prefix: photo?.prefix,
      kind: photo ? 'image' : null,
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
export function Preview(props: Props) {
  // Playing a member in quick preview must not change the explorer selection.
  // Keep the index and search position so returning doesn't fetch the archive again.
  const [inside, setInside] = useState<{
    root: string
    location: ArchiveLocation
    siblings: Entry[]
    current?: Entry
  }>()
  const root = photoKey(props.entry)
  if (inside && inside.root !== root) setInside(undefined)
  const {
    remote, preferences, onPreferences, suspended, onClose, expanded, onExpand, observed,
  } = props
  const entry = inside?.current ?? props.entry
  const archiveSource = inside?.current ? undefined : props.archiveSource
  const entries = inside?.current ? inside.siblings : props.entries
  const directoryEntries = inside?.current ? inside.siblings : props.directoryEntries
  const star = inside?.current ? null : props.star
  const coverAction = inside?.current ? null : props.coverAction
  function onSelect(next: Entry) {
    if (inside?.current) setInside({ ...inside, current: next })
    else props.onSelect(next)
  }
  const [details, setDetails] = useState(false)
  const stepping = useRef(false)
  const autoplay = useRef<string | null>(null)
  const { file, update } = useFileState(entry, autoplay.current)
  const onPackageInfo = useCallback((packageInfo: PackageInfo) => update({ packageInfo }), [update])
  const onDetails = useCallback((fields: DetailFields) => update({ fields }), [update])
  const onAudioInfo = useCallback((audio: Omit<AudioInfo, 'image'>) => update({ audio }), [update])
  const {
    key,
    hit,
    kind,
    registered,
    mediaCrossOrigin,
    override,
    playback,
    audio,
    packageInfo,
    error,
    displayed,
    playOnLoad,
  } = file
  const duration = playback?.duration || audio?.duration
  const time = duration ? clockTime(duration, kind === 'audio' ? 'audio' : 'video') : ''
  const metadata = [
    playback?.width && playback.height ? playback.width + ' × ' + playback.height : '',
    time,
  ].filter(Boolean).join(' · ')
  useLayoutEffect(() => {
    autoplay.current = null
  }, [entry.url])
  const previous = useRef<PhotoFrame | null>(null)
  const { spread, gap, crop, cover, change: changeSpread } = usePhotoSpread(entry.archiveMember ? 'archive' : 'image')
  const [playing, setPlaying] = useState(false)
  const direction = useRef(1)
  useLayoutEffect(() => () => focusPhoto(), [])
  const neighbors = useMemo(
    () => entries.filter((e) => !e.directory && isMediaKind(observed.get(e) ?? mediaKind(e))),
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
  const [playMode, setPlayMode] = usePlaybackMode(kind === 'audio' ? 'audio' : 'video')
  const [imageTools, setImageTools] = useState<ImageToolState>({ percent: 100, mode: 'fit' })
  const [playbackSlot, setPlaybackSlot] = useState<HTMLDivElement | null>(null)
  const [toolbarHost, setToolbarHost] = useState<HTMLDivElement | null>(null)
  const [engineSlot, setEngineSlot] = useState<HTMLDivElement | null>(null)
  const close = useRef<HTMLButtonElement>(null)
  const frame = useRef<HTMLDivElement>(null)
  const fullscreen = useFullscreen('preview')
  useLayoutEffect(() => {
    // The header that held focus is hidden on entering fullscreen.
    if (fullscreen) frame.current?.focus({ preventScroll: true })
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
      // HLS manifests are text. Let the player open them and signed media links directly.
      if (entry.directMedia || isPlaylist(entry)) {
        observed.set(entry, 'video')
        update({ kind: 'video' })
        return
      }
      if (archiveSource) {
        update({ registered: detectFormat(entry.name), kind: 'other' })
        return
      }
      if (entry.bookRoot) {
        update({ registered: 'epub', kind: 'other' })
        return
      }
      let detected: MediaKind | null = null
      let registered: Format | undefined
      let mediaCrossOrigin: 'anonymous' | undefined
      let transportStream = entry.transportStream
      let prefix: Uint8Array | undefined
      try {
        const bytes = await readPrefix(entry.url, controller.signal)
        prefix = bytes
        transportStream = isTransportStream(bytes)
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
      const resolved = detected ?? observed.get(entry) ?? mediaKind(entry)
      if (detected) observed.set(entry, resolved)
      update({ kind: resolved, registered, mediaCrossOrigin, transportStream, prefix })
    }
    void identify()
    return () => controller.abort()
  }, [entry, observed, hit, update, archiveSource])

  // Keep navigation available while the next file's signature is still loading.
  const navigationKind = kind ?? observed.get(entry) ?? mediaKind(entry)
  const media = isMediaKind(navigationKind)
  const candidates =
    media && position >= 0
      ? neighbors
      : entries.filter((e) => {
          if (e.directory) return false
          if (e.url === entry.url) return true
          const other = observed.get(e) ?? mediaKind(e)
          return media ? isMediaKind(other) : other === navigationKind
        })
  const extraPhoto = position < 0 && navigationKind === 'image' ? entry.url : null
  const pictures = useMemo(
    () =>
      navigationKind === 'image'
        ? candidates.filter(
            (e) => e.url === extraPhoto || (observed.get(e) ?? mediaKind(e)) === 'image',
          )
        : [],
    [navigationKind, candidates, observed, extraPhoto],
  )
  const dual = spread && pictures.length > 1
  let siblings = dual ? pictures : candidates
  let index = siblings === neighbors ? position : siblings.findIndex((e) => e.url === entry.url)
  if (index < 0) {
    index = siblings.length
    siblings = [...siblings, entry]
  }
  const { first, last, before, after, companion, companionFirst } = photoPages(siblings, index, dual, cover)
  useLayoutEffect(() => {
    focusPhoto(entry, companion)
  }, [entry, companion])
  function selectNext(next: Entry, play = false) {
    if (next.url === entry.url) return
    stepping.current = true
    autoplay.current = play ? next.url : null
    onSelect(next)
  }
  function choose(n: number) {
    const next = siblings[n]
    if (next) selectNext(next)
  }

  function turn(delta: number) {
    choose(delta < 0 ? before : after)
  }
  function pickPage(n: number) {
    // Picking an interior page in the filmstrip explicitly aligns it on the left.
    if (n > 0 && n < siblings.length - 1) changeSpread({ cover: n % 2 === 1 })
    choose(n)
  }
  function toggleSpread() {
    commands.current?.('fit')
    changeSpread({ spread: !dual })
  }

  const format = kind === 'other' ? registered : undefined
  const zip = packageInfo && 'zip' in packageInfo ? packageInfo.zip : undefined
  const isMarkdown = /\.(md|markdown)$/i.test(entry.name)
  const type = format === 'word' || format === 'slides' ? 'office'
    : format === 'comic' ? 'archive'
    : format ?? (kind === 'text' && isMarkdown ? 'markdown' : kind)
  const switchable = type !== 'psd' && type !== null && type !== 'image' && type !== 'video'
  const preferred = switchable && !entry.bookRoot ? preferences.openAs[type] : undefined
  // Only ZIP-based documents can open the package browser. Keep the preference
  // when a workbook is binary or when the EPUB is already an unpacked folder.
  const mode = override ?? (preferred === 'package' && !zip ? 'preview' : preferred) ?? 'preview'
  const activeZip = mode === 'package' ? zip : undefined
  const typeLabel = activeZip ? 'ZIP' : format ? formats[format].label : kind ? labels[kind] : '文件'
  const sizeLabel = entry.size !== undefined ? readableSize(entry.size) : ''
  const summary = [typeLabel, sizeLabel, metadata].filter(Boolean).join(' · ')
  const barViewer = navigationKind === 'video' ? 'video' : navigationKind === 'pdf' ? 'pdf' : 'image'
  const bars = preferences.bars[barViewer]
  const onBarChange: ChangeBar = (bar, position) =>
    onPreferences({ bars: setBar(preferences.bars, barViewer, bar, position) })
  const onCheckerboard = (checkerboard: boolean) => onPreferences({ checkerboard })
  const failed = () => update({ error: '当前设备无法预览此文件。' })
  const expandTitle = expanded ? '返回列表' : '放大预览'
  // The album layout keeps its own lyrics and playback controls in fullscreen.
  const visual = navigationKind === 'image' || navigationKind === 'video'
  const immersive = fullscreen && mode === 'preview' && (visual || kind === 'pdf')
  const pdfFullscreen = immersive && kind === 'pdf'
  const photoMode = mode === 'preview' && navigationKind === 'image' && !error
  const unsupported = kind === 'other' && !format
  const showInfo = details && !pdfFullscreen
  useEffect(() => {
    if (!showInfo || file.extra || (kind !== 'image' && kind !== 'video')) return
    const controller = new AbortController()
    const signal = controller.signal
    const probe = kind === 'image' ? imageFields(entry, signal, file.prefix)
      : isPlaylist(entry) ? Promise.resolve({ 容器格式: 'HLS' })
      : file.transportStream ? Promise.resolve({ 容器格式: 'MPEG-TS' })
      : readVideoInfo(entry, signal, file.prefix).then((info) => info?.fields ?? {})
    void probe.catch(() => ({})).then((extra) => {
      if (!signal.aborted) update({ extra })
    })
    return () => controller.abort()
  }, [showInfo, kind, file.extra, file.prefix, file.transportStream, entry, update])
  const showPlayback = mode === 'preview' && (kind === 'video' || kind === 'audio')
  function mediaPreferences(kind: 'video' | 'audio', playNow = false) {
    return {
      autoplay: playNow || (kind === 'video' ? preferences.autoplayVideo : preferences.autoplayAudio),
      seek: kind === 'video' ? preferences.seek : preferences.audioSeek,
      suspended,
    }
  }
  const showMarkdownSwitch = type === 'markdown' && mode !== 'hex'
  const canStep = siblings.length > 1
  const showImageToolbar = photoMode && !fullscreen
  const headerSteps = !showImageToolbar && !showPlayback
  const spreadButton = photoMode && pictures.length > 1 && (
    <SpreadButton active={dual} onClick={toggleSpread} />
  )
  const pageNumber = companion ? first + '–' + last : String(first)
  const positionLabel = (headerSteps ? '文件 ' : '') + pageNumber + ' / ' + siblings.length
  const steps = canStep && !immersive && (
    <div className="steps" title={headerSteps ? positionLabel : undefined}>
      {spreadButton}
      <button
        disabled={before < 0}
        className="icon-btn"
        aria-label="上一个"
        onClick={() => turn(-1)}
      >
        <ChevronLeft />
      </button>
      <PageCount title={positionLabel} prefix={headerSteps ? '文件 ' : undefined}
        first={first} last={last} total={siblings.length} reserveRange={dual} />
      <button
        disabled={after >= siblings.length}
        className="icon-btn"
        aria-label="下一个"
        onClick={() => turn(1)}
      >
        <ChevronRight />
      </button>
    </div>
  )
  function inspectAs(next: OpenMode) {
    setDetails(false)
    if (switchable && !entry.bookRoot) {
      onPreferences({ openAs: setOpenMode(preferences.openAs, type, next) })
    }
    update({ override: undefined, packageInfo: next === 'hex' || next === 'source' ? undefined : packageInfo })
    frame.current?.focus({ preventScroll: true })
  }
  const audioFormat = audio?.container === 'MPEG' && /Layer 3$/i.test(audio.codec ?? '')
    ? 'MP3'
    : audio?.container
  const detectedFormat = kind === 'audio' ? audioFormat : file.extra?.图片格式
  const hint = showInfo && kind && !entry.bookRoot
    ? formatHint(entry, kind, format, typeof detectedFormat === 'string' ? detectedFormat : undefined)
    : undefined
  const needsCheck = !!(hint || unsupported || error)
  const identify = kind !== null && !entry.bookRoot && (
    <IdentifyFormat
      entry={entry}
      currentKind={kind}
      onOpenAs={(next) => {
        if (next === 'other') return
        observed.set(entry, next)
        setDetails(false)
        update({ error: '', override: 'preview', kind: next, packageInfo: undefined, fields: undefined })
      }}
    />
  )
  const checks = identify && (
    <div className="file-checks">
      {identify}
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
  // A decoder may fail inside the viewer even when the extension and signature agree.
  const recoveryActions = showInfo && needsCheck ? null : checks
  const sound = useSoundTurn(entry.archiveMember ? 'archive' : 'image',
    photoMode && pictures.length > 1 && !suspended, () => {
      if (!displayed) return
      if (dual) turn(1)
      else {
        const current = pictures.findIndex((item) => item.url === entry.url)
        if (current >= 0 && pictures[current + 1]) selectNext(pictures[current + 1])
      }
    }, () => setPlaying(false))
  function togglePlay() {
    if (!playing) sound.stop()
    setPlaying(!playing)
  }
  const toolProps = {
    commands,
    checked: preferences.checkerboard,
    onCheckerboard,
    slideshow: (
      <>
        <SlideshowControls playing={playing} toggle={togglePlay} seconds={browsing.seconds}
          change={(seconds) => onPreferences({ browsing: { ...browsing, seconds } })} />
        {sound.button}
      </>
    ),
    coverAction,
  }
  const jump = useEffectEvent(turn)
  const mediaPreview = media && mode === 'preview' && !suspended
  useMediaWheel(frame, mediaPreview ? turn : undefined)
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
    window.addEventListener('keydown', key)
    return () => window.removeEventListener('keydown', key)
  }, [photoMode, suspended, browsing, expanded])
  useEffect(() => {
    if (!mediaPreview) return
    function side(e: MouseEvent) {
      if ((e.button !== 3 && e.button !== 4) || document.querySelector('dialog[open]')) return
      if (!expanded && !fullscreen && !frame.current?.contains(e.target as Node)) return
      e.preventDefault()
      if (e.type === 'mousedown') jump(e.button === 3 ? -1 : 1)
    }
    window.addEventListener('mousedown', side, true)
    window.addEventListener('mouseup', side, true)
    return () => {
      window.removeEventListener('mousedown', side, true)
      window.removeEventListener('mouseup', side, true)
    }
  }, [mediaPreview, expanded, fullscreen])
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
        const other = siblings[sign === 1 ? after + distance - 1 : first - 1 - distance]
        if (other && (observed.get(other) ?? mediaKind(other)) === 'image') targets.push(other)
      }
    }
    return prefetchPhotos(targets)
  }, [displayed, suspended, browsing, remote, photoMode, playing, neighbors, first, after, dual])
  const advance = useEffectEvent(() => {
    if (document.hidden || document.querySelector('dialog[open]')) return
    if (dual) {
      const target = after < siblings.length ? after : 0
      if (target === first - 1) setPlaying(false)
      else choose(target)
      return
    }
    for (let offset = 1; offset < siblings.length; offset++) {
      const next = (index + offset) % siblings.length
      const item = siblings[next]
      if ((observed.get(item) ?? mediaKind(item)) === 'image') {
        choose(next)
        return
      }
    }
    setPlaying(false)
  })
  useEffect(() => {
    if (!displayed || !playing || !photoMode || suspended) return
    return startSlideshow(browsing.seconds, advance)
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
        if (
          e.defaultPrevented || suspended || pdfFullscreen || e.altKey || e.metaKey ||
          e.ctrlKey || e.shiftKey || e.nativeEvent.isComposing
        ) return
        const step = mediaStep(e.key)
        if (!step || !canStep) return
        const target = e.target as HTMLElement
        if (target.isContentEditable || target.closest('dialog, input, select, textarea')) return
        const horizontal = e.key === 'ArrowLeft' || e.key === 'ArrowRight'
        if (horizontal ? target.closest('audio, video, .native-player') : !mediaPreview) return
        e.preventDefault()
        turn(step)
      }}
    >
      <SoundTurnSuspended key={key} value={suspended}>
        <header className="pane-heading preview-heading">
          {inside?.current ? (
            <button
              className="icon-btn"
              title="返回压缩包目录"
              aria-label="返回目录"
              onClick={() => setInside({ ...inside, current: undefined })}
            >
              <FolderOpen />
            </button>
          ) : <FileIcon entry={entry} />}
          <div className="heading-text">
            <h2 title={entry.name}>{entry.name}</h2>
            <small title={summary}>
              {sizeLabel ? <span className="preview-type">{typeLabel} · </span> : typeLabel}
              {sizeLabel}
              {metadata && <span className="preview-extra"> · {metadata}</span>}
            </small>
          </div>
          {showMarkdownSwitch ? (
            <button
              className="text-btn preview-mode"
              onClick={() => inspectAs(mode === 'preview' ? 'source' : 'preview')}
            >
              {mode === 'preview' ? '源码' : '预览'}
            </button>
          ) : mode !== 'preview' && (
            <button
              className="text-btn preview-mode"
              aria-label="返回预览"
              title="返回预览"
              onClick={() => inspectAs('preview')}
            >
              <CornerUpLeft />
              <span>返回预览</span>
            </button>
          )}
          {format && <div className="viewer-tools-slot" ref={setToolbarHost} />}
          {showImageToolbar && (
            <ImageToolbar {...toolProps} state={imageTools}>{steps}</ImageToolbar>
          )}
          {showPlayback && (
            <div className="media-tools playback-tools">
              <div className="playback-slot" ref={setPlaybackSlot} />
              {steps}
            </div>
          )}
          {headerSteps && steps}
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
          <FileDetails
            entry={entry}
            viewer={kind ? typeLabel : '—'}
            packageInfo={activeZip ?? packageInfo}
            onBrowsePackage={zip && mode === 'preview' ? () => inspectAs('package') : undefined}
            fields={activeZip ? {} : {
              格式提示: hint,
              时长: time,
              ...(playback?.width && playback.height && dimensions(playback.width, playback.height)),
              ...(kind === 'audio' && mediaFields(audio ?? {}, false)),
              ...file.fields,
              ...file.extra,
            }}
            duration={(kind === 'audio' || kind === 'video') && !isPlaylist(entry) ? duration : undefined}
          >
            {!activeZip && needsCheck && checks}
          </FileDetails>
        )}
        <RecoveryActions value={mode === 'preview' ? recoveryActions : null}>
          <div
            className="preview-stage"
            onDoubleClick={(e) => {
              if (!(e.target as HTMLElement).closest('.image-frame, .pdf-page, .reader-page')) return
              if ((e.target as HTMLElement).closest('[role=link]')) return
              if (fullscreen) void document.exitFullscreen()
              else onExpand()
            }}
          >
            {mode === 'hex' ? (
              <HexPreview url={entry.url} />
            ) : mode === 'source' ? (
              <TextPreview key="source" entry={entry} markdown={false} onDetails={onDetails} />
            ) : error ? (
              <PreviewError>{error}</PreviewError>
            ) : kind === null && photoMode && (previous.current || entry.thumbnailUrl) ? (
              <PhotoPlaceholder previous={previous.current} entry={entry} />
            ) : kind === null ? (
              <p className="stage-message" role="status">
                正在打开文件…
              </p>
            ) : format ? (
              <RegisteredView
                key={format}
                entry={entry}
                toolbarHost={toolbarHost}
                format={format}
                imagePreferences={{ checked: preferences.checkerboard, onCheckerboard }}
                mediaPreferences={mediaPreferences}
                archiveSource={archiveSource}
                documentMembers={activeZip?.members}
                resumeArchive={inside?.location}
                onPlayMember={(current, siblings, location) => {
                  stepping.current = true
                  setInside({ root, current, siblings, location })
                }}
                onPackageInfo={onPackageInfo}
                onDetails={onDetails}
              />
            ) : kind === 'image' ? (
              <ImagePreview
                commands={commands}
                checked={preferences.checkerboard}
                fullscreen={fullscreen}
                onToolsChange={setImageTools}
                entry={entry}
                companion={companion}
                spread={dual ? { gap, crop, companionFirst } : undefined}
                previous={previous.current}
                ready={(photo, size) => {
                  previous.current = photo
                  rememberPhotoPrefix(entry, file.prefix)
                  update({ displayed: true, fields: {
                    ...dimensions(size.width, size.height),
                    总像素: (size.width * size.height).toLocaleString(),
                  } })
                }}
                crossOrigin={mediaCrossOrigin}
                onError={failed}
              />
            ) : kind === 'video' || kind === 'audio' ? (
              <MediaPlayer
                transportStream={file.transportStream}
                controlsHost={playbackSlot}
                {...mediaPreferences(kind, playOnLoad)}
                onMetadata={(playback) => update({ playback })}
                onAudioInfo={onAudioInfo}
                onEnded={(element) => {
                  const playlist = siblings.filter(
                    (item) =>
                      item.url === entry.url ||
                      (observed.get(item) ?? mediaKind(item)) === kind,
                  )
                  const pos = playlist.findIndex((item) => item.url === entry.url)
                  const next = playlist[nextIndex(playMode, pos, playlist.length)]
                  if (!next) return
                  if (next.url === entry.url) {
                    element.currentTime = 0
                    void element.play().catch(() => {})
                  } else selectNext(next, true)
                }}
                engineHost={engineSlot}
                videoOrder={preferences.videoOrder}
                audioEngine={preferences.audioEngine}
                autoSubtitles={kind === 'audio' ? preferences.lyrics : preferences.subtitles}
                entry={entry}
                siblings={directoryEntries}
                kind={kind}
                crossOrigin={mediaCrossOrigin}
              />
            ) : kind === 'pdf' ? (
              <Suspense fallback={<p role="status">正在读取 PDF…</p>}>
                <Pdf
                  url={entry.url}
                  onDetails={onDetails}
                  progressKey={progressId(entry, 'pdf')}
                  fullscreen={pdfFullscreen ? { preferences: bars, onBarChange } : undefined}
                />
              </Suspense>
            ) : kind === 'text' ? (
              <TextPreview key="preview" entry={entry} markdown={isMarkdown} onDetails={onDetails} />
            ) : (
              <div className="stage-message">
                <FileIcon entry={entry} />
                <p>暂未支持此文件的预览</p>
                {!showInfo && recoveryActions}
              </div>
            )}
          </div>
        </RecoveryActions>
      </SoundTurnSuspended>
      {sound.dialog}
      {immersive && visual && (
        <FullscreenControls
          scope="preview"
          preferences={bars}
          onBarChange={onBarChange}
          navigation={{
            entries: siblings,
            index: first - 1,
            choose,
            spread: dual ? { before, after, pick: pickPage } : undefined,
          }}
          video={navigationKind === 'video'}
        >
          {spreadButton}
          {kind === 'video' && <div className="engine-slot" ref={setEngineSlot} />}
          {photoMode && <ImageTools {...toolProps} state={imageTools} />}
        </FullscreenControls>
      )}
    </div>
  )
}
