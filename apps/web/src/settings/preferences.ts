import type { MediaKind } from '../browser/Files'

export type OpenMode = 'preview' | 'source' | 'hex'
export type FileType = MediaKind | 'markdown'

export const viewers: Record<FileType, { label: string; preview: string; source?: boolean }> = {
  markdown: { label: 'Markdown', preview: '排版阅读', source: true },
  text: { label: '文本和代码', preview: '纯文本' },
  pdf: { label: 'PDF', preview: 'PDF 阅读器' },
  image: { label: '图片', preview: '图片预览' },
  video: { label: '视频', preview: '视频播放器' },
  audio: { label: '音频', preview: '音频播放器' },
  other: { label: '其他文件', preview: '文件提示', source: true },
}
export const fileTypes = Object.keys(viewers) as FileType[]
export const slideshowIntervals = [0, 1, 1.5, 2, 3, 5, 10]

export interface ViewerPreferences {
  checkerboard: boolean
  subtitles: boolean
  recursive: boolean
  muted: boolean
  interval: number
  openAs: Partial<Record<FileType, OpenMode>>
}

export const viewerDefaults: ViewerPreferences = {
  checkerboard: false,
  subtitles: true,
  recursive: true,
  muted: true,
  interval: 0,
  openAs: {},
}

export function readViewerPreferences(raw?: Partial<ViewerPreferences>): ViewerPreferences {
  const openAs: ViewerPreferences['openAs'] = {}
  for (const type of fileTypes) {
    const mode = raw?.openAs?.[type]
    if (mode === 'hex' || (mode === 'source' && viewers[type].source)) openAs[type] = mode
  }
  return {
    // Keep the checkerboard choice saved before the settings page was introduced.
    checkerboard:
      typeof raw?.checkerboard === 'boolean'
        ? raw.checkerboard
        : localStorage.getItem('view.checkerboard') === 'true',
    subtitles: raw?.subtitles !== false,
    recursive: raw?.recursive !== false,
    muted: raw?.muted !== false,
    interval: raw?.interval && slideshowIntervals.includes(raw.interval) ? raw.interval : 0,
    openAs,
  }
}
