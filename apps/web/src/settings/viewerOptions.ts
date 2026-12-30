import { readMode, readPlayback } from '../viewers/playback'
import { readEpubPreferences, readPdfPreferences } from '../viewers/readerPreferences'
import { pictureSpread } from '../viewers/spreadPreferences'
import { soundThreshold } from '../viewers/soundTurn'
import { readViewerSettings } from '../viewers/viewerSettings'
import { captionLanguages } from '../sources/subtitles'
import {
  fullscreenViewers, setOpenMode, viewerDefaults, viewers,
  type FileType, type FullscreenViewer, type ViewerPreferences,
} from './preferences'
import { engineNames } from './videoEngines'

export type ViewerId = FileType | FullscreenViewer | 'psd'
export type ViewerOptions = Record<ViewerId, Record<string, unknown>>

export function hasOpenMode(id: ViewerId): id is FileType {
  return id in viewers
}

export function hasFullscreenBars(id: ViewerId): id is FullscreenViewer {
  return id in fullscreenViewers
}

const playbackDefaults = {
  volume: 1, rate: 1, muted: false, mode: 'stop', captionsOff: false, captionLanguage: null,
}

function soundOptions(settings: Record<string, unknown> = {}) {
  return { soundThreshold: soundThreshold(settings.soundThreshold) }
}

export const optionDefaults: ViewerOptions = {
  image: { paneZoom: 'auto', screenZoom: 'fit', rotation: 0, ...pictureSpread({}), ...soundOptions() },
  archive: { ...pictureSpread({}), ...soundOptions() },
  pdf: { ...readPdfPreferences({}), ...soundOptions() },
  epub: { ...readEpubPreferences({}), ...soundOptions() },
  office: { zoom: null },
  psd: { original: false },
  audio: playbackDefaults,
  video: { ...playbackDefaults, engine: 'auto' },
  feed: { mode: 'loop', imageZoom: 1, ...soundOptions() },
  sheet: {}, text: {}, markdown: {}, other: {},
}

function mediaOptions(kind: 'audio' | 'video') {
  const saved = readViewerSettings(kind)
  const language = captionLanguages.find(({ code }) => code === saved.captionLanguage)
  const engine = Object.keys(engineNames).find((key) => key === saved.engine)
  return {
    ...readPlayback(kind), mode: readMode(kind),
    captionsOff: saved.captionsOff === true, captionLanguage: language?.code ?? null,
    ...(kind === 'video' && { engine: engine ?? 'auto' }),
  }
}

export function readViewerOptions(): ViewerOptions {
  const image = readViewerSettings('image')
  const { zoom } = readViewerSettings('office')
  const archive = readViewerSettings('archive')
  const pdf = readViewerSettings('pdf')
  const feed = readViewerSettings('feed')
  const { imageZoom } = feed
  function zoomOr(value: unknown, fallback: string) {
    return value === 'fit' || (typeof value === 'number' && value > 0 && value <= 8) ? value : fallback
  }
  return {
    ...optionDefaults,
    image: {
      paneZoom: zoomOr(image.paneZoom, 'auto'), screenZoom: zoomOr(image.screenZoom, 'fit'),
      rotation: [90, 180, 270].some((n) => n === image.rotation) ? image.rotation : 0,
      ...pictureSpread(image), ...soundOptions(image),
    },
    archive: { ...pictureSpread(archive), ...soundOptions(archive) },
    pdf: { ...readPdfPreferences(pdf), ...soundOptions(pdf) },
    epub: { ...readEpubPreferences(), ...soundOptions(readViewerSettings('epub')) },
    office: { zoom: typeof zoom === 'number' && zoom >= 0.2 && zoom <= 3 ? zoom : null },
    psd: { original: readViewerSettings('psd').original === true },
    audio: mediaOptions('audio'), video: mediaOptions('video'),
    feed: {
      ...soundOptions(feed),
      mode: readMode('feed'),
      imageZoom: typeof imageZoom === 'number' && imageZoom >= 1 && imageZoom <= 8 ? imageZoom : 1,
    },
  }
}

// Only reset fields owned by this viewer. In particular, the shared browsing
// object also contains keyboard, thumbnail and caching preferences.
export function resetViewer(id: ViewerId, current: ViewerPreferences): ViewerPreferences {
  const next = { ...current }
  if (hasOpenMode(id)) next.openAs = setOpenMode(current.openAs, id, 'preview')
  if (hasFullscreenBars(id)) {
    next.bars = { ...current.bars, [id]: viewerDefaults.bars[id] }
  }
  switch (id) {
    case 'image':
      next.browsing = { ...current.browsing, seconds: viewerDefaults.browsing.seconds }
      next.checkerboard = viewerDefaults.checkerboard
      break
    case 'video':
      next.videoOrder = viewerDefaults.videoOrder
      next.autoplayVideo = viewerDefaults.autoplayVideo
      next.hoverVideo = viewerDefaults.hoverVideo
      next.seek = viewerDefaults.seek
      next.subtitles = viewerDefaults.subtitles
      break
    case 'audio':
      next.audioEngine = viewerDefaults.audioEngine
      next.autoplayAudio = viewerDefaults.autoplayAudio
      next.audioSeek = viewerDefaults.audioSeek
      next.lyrics = viewerDefaults.lyrics
      break
    case 'feed':
      next.feedSlideshow = viewerDefaults.feedSlideshow
      next.interval = viewerDefaults.interval
      next.recursive = viewerDefaults.recursive
      next.muted = viewerDefaults.muted
      break
  }
  return next
}
