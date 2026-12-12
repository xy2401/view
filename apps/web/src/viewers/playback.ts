// A shared player preference, separate from progress (which belongs to a file).
// Never store paths, loaded caption files or the autoplay mute state here.
const key = 'view.playback.v1'
export type Mode = 'stop' | 'sequence' | 'repeat' | 'loop' | 'shuffle'
function readSettings() {
  const defaults = { volume: 1, rate: 1, mode: 'loop' as Mode, previewMode: 'stop' as Mode }
  try {
    const data = JSON.parse(localStorage.getItem(key) ?? '{}')
    if (Number.isFinite(data.volume) && data.volume >= 0 && data.volume <= 1)
      defaults.volume = data.volume
    if (Number.isFinite(data.rate) && data.rate >= 0.25 && data.rate <= 4) defaults.rate = data.rate
    if (['sequence', 'repeat', 'loop', 'shuffle'].includes(data.mode)) defaults.mode = data.mode
    if (['stop', 'sequence', 'repeat', 'loop', 'shuffle'].includes(data.previewMode))
      defaults.previewMode = data.previewMode
  } catch {
    /* Private windows may block storage. */
  }
  return defaults
}

export const playbackSettings = readSettings()
export function rememberPlayback(change: Partial<typeof playbackSettings>) {
  Object.assign(playbackSettings, change)
  try {
    localStorage.setItem(key, JSON.stringify(playbackSettings))
  } catch {
    /* Keep session settings in memory. */
  }
}

// Manual off applies to the rest of the session, independently for lyrics.
export const captionsOff = { video: false, audio: false }
