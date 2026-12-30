import type { MediaKind } from '../browser/Files'
import { browsingDefaults, defaultSlideshowSeconds, readBrowsing, slideshowIntervals, type Browsing } from './browsing'
import { defaultVideoOrder, readVideoOrder, type VideoOrder } from './videoEngines'

export type OpenMode = 'preview' | 'source' | 'hex' | 'package'
export type BarPosition = 'left' | 'right' | 'top' | 'bottom' | 'hidden'
export type FullscreenBar = 'filmstrip' | 'toolbar'
export type ChangeBar = (bar: FullscreenBar, position: BarPosition) => void
export type BarPositions = Record<FullscreenBar, BarPosition>
export const fullscreenViewers = { image: '图片', video: '视频', pdf: 'PDF', feed: '媒体流' }
export type FullscreenViewer = keyof typeof fullscreenViewers
export type FileType = Exclude<MediaKind, 'image' | 'video'> | 'markdown' | 'office' | 'epub' | 'sheet' | 'archive'

export const viewers: Record<FileType, { label: string; preview: string; source?: boolean; package?: boolean }> = {
  markdown: { label: 'Markdown', preview: '排版阅读', source: true },
  text: { label: '文本和代码', preview: '纯文本' },
  pdf: { label: 'PDF', preview: 'PDF 阅读器' },
  epub: { label: 'EPUB', preview: '电子书阅读器', package: true },
  office: { label: 'Word 和 PowerPoint', preview: '文档预览', package: true },
  sheet: { label: '电子表格', preview: '工作表预览', package: true },
  archive: { label: '压缩包和漫画', preview: '压缩包预览' },
  audio: { label: '音频', preview: '音频播放器' },
  other: { label: '其他文件', preview: '文件提示', source: true },
}
export const fileTypes = Object.keys(viewers) as FileType[]
export function setOpenMode(current: ViewerPreferences['openAs'], type: FileType, mode: OpenMode) {
  const openAs = { ...current }
  if (mode === 'preview') delete openAs[type]
  else openAs[type] = mode
  return openAs
}

export interface ViewerPreferences {
  browsing: Browsing
  checkerboard: boolean
  bars: Record<FullscreenViewer, BarPositions>
  subtitles: boolean
  lyrics: boolean
  recursive: boolean
  muted: boolean
  seek: number
  audioSeek: number
  videoOrder: VideoOrder
  audioEngine: 'mpv' | 'browser'
  autoplayVideo: boolean
  autoplayAudio: boolean
  hoverVideo: boolean
  feedSlideshow: boolean
  interval: number
  openAs: Partial<Record<FileType, OpenMode>>
}

export const viewerDefaults: ViewerPreferences = {
  browsing: browsingDefaults,
  checkerboard: false,
  bars: readBars(),
  subtitles: true,
  lyrics: true,
  recursive: true,
  muted: true,
  seek: 5,
  audioSeek: 5,
  videoOrder: defaultVideoOrder,
  audioEngine: 'mpv',
  autoplayVideo: true,
  autoplayAudio: true,
  hoverVideo: true,
  feedSlideshow: false,
  interval: defaultSlideshowSeconds,
  openAs: {},
}

function readPosition(value?: BarPosition): BarPosition {
  return value === 'left' || value === 'right' || value === 'top' || value === 'hidden'
    ? value
    : 'bottom'
}

type StoredViewer = Partial<ViewerPreferences & BarPositions> & { mediaEngine?: string }

function readBars(raw?: StoredViewer): ViewerPreferences['bars'] {
  // Before separate controls, the same two positions applied to every viewer.
  function positions(viewer: FullscreenViewer) {
    const saved = raw?.bars?.[viewer] ?? raw
    return { filmstrip: readPosition(saved?.filmstrip), toolbar: readPosition(saved?.toolbar) }
  }
  return { image: positions('image'), video: positions('video'), pdf: positions('pdf'), feed: positions('feed') }
}

export function setBar(bars: ViewerPreferences['bars'], viewer: FullscreenViewer, bar: FullscreenBar, position: BarPosition) {
  return { ...bars, [viewer]: { ...bars[viewer], [bar]: position } }
}

function seekSeconds(value?: number) {
  return value === 10 || value === 30 ? value : 5
}

export function readViewerPreferences(raw?: StoredViewer): ViewerPreferences {
  // Older feeds used a zero interval to turn the slideshow off.
  const interval = raw?.interval && slideshowIntervals.includes(raw.interval) ? raw.interval : undefined
  const openAs: ViewerPreferences['openAs'] = {}
  for (const type of fileTypes) {
    const mode = raw?.openAs?.[type]
    if (mode === 'hex' || (mode === 'source' && viewers[type].source) ||
      (mode === 'package' && viewers[type].package)) openAs[type] = mode
  }
  return {
    browsing: readBrowsing(raw?.browsing),
    // Keep the checkerboard choice saved before the settings page was introduced.
    checkerboard:
      typeof raw?.checkerboard === 'boolean'
        ? raw.checkerboard
        : localStorage.getItem('view.checkerboard') === 'true',
    bars: readBars(raw),
    subtitles: raw?.subtitles !== false,
    lyrics: (raw?.lyrics ?? raw?.subtitles) !== false,
    recursive: raw?.recursive !== false,
    muted: raw?.muted !== false,
    seek: seekSeconds(raw?.seek),
    audioSeek: seekSeconds(raw?.audioSeek ?? raw?.seek),
    videoOrder: readVideoOrder(raw?.videoOrder ?? (raw?.mediaEngine === 'software' ? ['software'] : undefined)),
    audioEngine: (raw?.audioEngine ?? raw?.mediaEngine) === 'browser' ? 'browser' : 'mpv',
    autoplayVideo: raw?.autoplayVideo !== false,
    autoplayAudio: raw?.autoplayAudio !== false,
    hoverVideo: raw?.hoverVideo !== false,
    feedSlideshow: typeof raw?.feedSlideshow === 'boolean' ? raw.feedSlideshow : !!interval,
    interval: interval ?? defaultSlideshowSeconds,
    openAs,
  }
}
