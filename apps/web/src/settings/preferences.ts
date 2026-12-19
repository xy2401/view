import type { MediaKind } from '../browser/Files'
import { browsingDefaults, readBrowsing, type Browsing } from './browsing'
import { defaultVideoOrder, readVideoOrder, type VideoOrder } from './videoEngines'

export type OpenMode = 'preview' | 'source' | 'hex'
export type BarPosition = 'left' | 'right' | 'top' | 'bottom' | 'hidden'
export type FullscreenBar = 'filmstrip' | 'toolbar'
export type ChangeBar = (bar: FullscreenBar, position: BarPosition) => void
export type FileType = Exclude<MediaKind, 'image' | 'video'> | 'markdown'

export const viewers: Record<FileType, { label: string; preview: string; source?: boolean }> = {
  markdown: { label: 'Markdown', preview: '排版阅读', source: true },
  text: { label: '文本和代码', preview: '纯文本' },
  pdf: { label: 'PDF', preview: 'PDF 阅读器' },
  audio: { label: '音频', preview: '音频播放器' },
  other: { label: '其他文件', preview: '文件提示', source: true },
}
export const fileTypes = Object.keys(viewers) as FileType[]
export const slideshowIntervals = [0, 1, 1.5, 2, 3, 5, 10]

export interface ViewerPreferences {
  browsing: Browsing
  checkerboard: boolean
  filmstrip: BarPosition
  toolbar: BarPosition
  subtitles: boolean
  recursive: boolean
  muted: boolean
  seek: number
  videoOrder: VideoOrder
  audioEngine: 'mpv' | 'browser'
  autoplayVideo: boolean
  autoplayAudio: boolean
  hoverVideo: boolean
  interval: number
  openAs: Partial<Record<FileType, OpenMode>>
}

export const viewerDefaults: ViewerPreferences = {
  browsing: browsingDefaults,
  checkerboard: false,
  filmstrip: 'bottom',
  toolbar: 'bottom',
  subtitles: true,
  recursive: true,
  muted: true,
  seek: 5,
  videoOrder: defaultVideoOrder,
  audioEngine: 'mpv',
  autoplayVideo: true,
  autoplayAudio: true,
  hoverVideo: true,
  interval: 0,
  openAs: {},
}

function readPosition(value?: BarPosition): BarPosition {
  return value === 'left' || value === 'right' || value === 'top' || value === 'hidden'
    ? value
    : 'bottom'
}

export function readViewerPreferences(raw?: Partial<ViewerPreferences> & { mediaEngine?: string }): ViewerPreferences {
  const openAs: ViewerPreferences['openAs'] = {}
  for (const type of fileTypes) {
    const mode = raw?.openAs?.[type]
    if (mode === 'hex' || (mode === 'source' && viewers[type].source)) openAs[type] = mode
  }
  return {
    browsing: readBrowsing(raw?.browsing),
    // Keep the checkerboard choice saved before the settings page was introduced.
    checkerboard:
      typeof raw?.checkerboard === 'boolean'
        ? raw.checkerboard
        : localStorage.getItem('view.checkerboard') === 'true',
    filmstrip: readPosition(raw?.filmstrip),
    toolbar: readPosition(raw?.toolbar),
    subtitles: raw?.subtitles !== false,
    recursive: raw?.recursive !== false,
    muted: raw?.muted !== false,
    seek: raw?.seek === 10 || raw?.seek === 30 ? raw.seek : 5,
    videoOrder: readVideoOrder(raw?.videoOrder ?? (raw?.mediaEngine === 'software' ? ['software'] : undefined)),
    audioEngine: (raw?.audioEngine ?? raw?.mediaEngine) === 'browser' ? 'browser' : 'mpv',
    autoplayVideo: raw?.autoplayVideo !== false,
    autoplayAudio: raw?.autoplayAudio !== false,
    hoverVideo: raw?.hoverVideo !== false,
    interval: raw?.interval && slideshowIntervals.includes(raw.interval) ? raw.interval : 0,
    openAs,
  }
}
