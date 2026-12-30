import { onViewerSettingsApplied, readViewerSettings, saveViewerSettings } from './viewerSettings'

type MediaKind = 'audio' | 'video'
export type Mode = 'stop' | 'sequence' | 'repeat' | 'loop' | 'shuffle'
export const playbackRates = [0.5, 0.75, 1, 1.25, 1.5, 1.75, 2]

// Seed each player from the former shared preferences until it has its own values.
function readLegacy(): Record<string, unknown> {
  try {
    return JSON.parse(localStorage.getItem('view.playback.v1') ?? '{}') ?? {}
  } catch {
    return {}
  }
}
const legacy = readLegacy()

export function readPlayback(kind: MediaKind) {
  const saved = readViewerSettings(kind)
  const volume = saved.volume ?? legacy.volume
  const rate = saved.rate ?? legacy.rate
  return {
    volume: typeof volume === 'number' && volume >= 0 && volume <= 1 ? volume : 1,
    rate: typeof rate === 'number' && rate >= 0.25 && rate <= 4 ? rate : 1,
    muted: saved.muted === true,
  }
}

export function readMode(kind: MediaKind | 'feed'): Mode {
  const mode = readViewerSettings(kind).mode ?? (kind === 'feed' ? legacy.mode : legacy.previewMode)
  if (mode === 'sequence' || mode === 'repeat' || mode === 'loop' || mode === 'shuffle') return mode
  return kind === 'feed' ? 'loop' : 'stop'
}

// Preview and feed can be mounted together. Never include autoplay mute or
// temporary hold-to-accelerate speed in the settings shared by both surfaces.
export const playbackSettings = { audio: readPlayback('audio'), video: readPlayback('video') }
onViewerSettingsApplied((kind) => {
  if (kind === 'audio' || kind === 'video') Object.assign(playbackSettings[kind], readPlayback(kind))
})

export function rememberPlayback(kind: MediaKind, change: Partial<ReturnType<typeof readPlayback>>) {
  Object.assign(playbackSettings[kind], change)
  saveViewerSettings(kind, change)
}
