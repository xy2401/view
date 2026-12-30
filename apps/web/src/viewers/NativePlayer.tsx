import {
  useEffect, useEffectEvent, useImperativeHandle, useRef, useState, type RefObject,
} from 'react'
import { Pause, Play, Volume2, VolumeX } from 'lucide-react'
import type { Entry } from '../sources'
import type { NativeFrame, NativeMedia } from '../sources/types'
import { isPlaylist } from '../sources/hls'
import type { PlaybackInfo } from '../sources/fileDetails'
import type { AudioInfo } from '../sources/audio'
import { readSubtitles } from '../sources/subtitles'
import { AudioArtwork } from './AudioArtwork'
import { toggleFullscreen } from './FullscreenButton'
import { progressId, readProgress, saveProgress } from './progress'
import { playbackSettings, rememberPlayback } from './playback'
import { useAppliedViewerSettings } from './useViewerSetting'
import type { PlaybackResume } from './PlaybackEngine'

export type PlaybackControl = Pick<HTMLMediaElement, 'play' | 'pause' | 'paused' | 'currentTime' | 'muted' | 'volume'>

export function nativeSource(entry: Entry) {
  return !!window.viewDesktop?.nativeMedia && entry.url.startsWith('view-file://') &&
    !isPlaylist(entry) && (!entry.archiveMember || !!entry.archiveStored)
}

type Setting = Parameters<NativeMedia['set']>[1]

function clock(seconds: number) {
  const value = Math.max(0, Math.floor(seconds))
  return Math.floor(value / 60) + ':' + String(value % 60).padStart(2, '0')
}

// At most one frame in flight. Worker replies carry pixels only when mpv has
// new content or the actual render area has changed. Audio never requests pixels.
function useSession(
  entry: Entry, canvas: RefObject<HTMLCanvasElement | null>, hover: boolean,
  muted: boolean, paused: boolean, hardware: boolean, frame: (value: NativeFrame) => void | false, failure: () => void,
) {
  const handle = useRef<string | null>(null)
  const settings = useRef(new Map<Setting, number>())
  const onFrame = useEffectEvent(frame)
  const onFailure = useEffectEvent(failure)
  const isPaused = useEffectEvent(() => paused)
  const initiallyMuted = useEffectEvent(() => muted)
  const bridge = window.viewDesktop!.nativeMedia!
  function set(key: Setting, value: number) {
    if (!Number.isFinite(value)) return
    if (!handle.current) settings.current.set(key, value)
    else void bridge.set(handle.current, key, value).catch(() => {})
  }
  useEffect(() => {
    let cancelled = false
    let timer = 0
    let ready = false
    let width = 0, height = 0
    const target = canvas.current
    const resize = () => {
      if (!target) return
      const scale = hover ? 1 : window.devicePixelRatio
      width = Math.min(4096, Math.max(1, Math.round(target.clientWidth * scale)))
      height = Math.min(4096, Math.max(1, Math.round(target.clientHeight * scale)))
    }
    const observer = new ResizeObserver(resize)
    if (target) observer.observe(target)
    resize()
    const started = performance.now()
    async function tick(id: string) {
      try {
        const before = performance.now()
        const value = await bridge.poll(id, width, height)
        if (cancelled) return
        if (!ready && performance.now() - started > 12000) throw new Error('打开媒体超时')
        if (value.loaded && onFrame(value) !== false) {
          ready = true
          if (target && value.pixels) {
            if (target.width !== value.width) target.width = value.width
            if (target.height !== value.height) target.height = value.height
            const ctx = target.getContext('2d', { alpha: false })!
            ctx.putImageData(new ImageData(new Uint8ClampedArray(value.pixels), value.width, value.height), 0, 0)
            target.dataset.ready = 'true'
          }
          if (target && !target.dataset.ready && performance.now() - started > 12000)
            throw new Error('视频画面不可用')
        }
        const delay = !ready ? 15 : isPaused() ? 80 : !target ? 100 : hover ? 50 : 12
        timer = window.setTimeout(() => void tick(id), Math.max(0, delay - (performance.now() - before)))
      } catch {
        if (!cancelled) onFailure()
      }
    }
    void bridge.open(entry.url, initiallyMuted(), hover, hardware).then(async (id) => {
      if (cancelled) return bridge.close(id)
      handle.current = id
      for (const [key, value] of settings.current) await bridge.set(id, key, value)
      settings.current.clear()
      if (!cancelled) void tick(id)
    }).catch(() => { if (!cancelled) onFailure() })
    return () => {
      cancelled = true
      observer.disconnect()
      window.clearTimeout(timer)
      if (handle.current) void bridge.close(handle.current).catch(() => {})
      handle.current = null
    }
  }, [entry.url, hover, canvas, bridge, hardware])
  return set
}

export function NativeHover({ entry }: { entry: Entry }) {
  const canvas = useRef<HTMLCanvasElement>(null)
  const [failed, setFailed] = useState(false)
  if (failed) return null
  return <HoverSession entry={entry} canvas={canvas} failed={() => setFailed(true)} />
}

function HoverSession({ entry, canvas, failed }: {
  entry: Entry; canvas: RefObject<HTMLCanvasElement | null>; failed: () => void
}) {
  const set = useSession(entry, canvas, true, true, false, false, (frame) => {
    if (frame.ended) {
      set('seek', 0)
      set('pause', 0)
    }
  }, failed)
  useEffect(() => { set('pause', 0) }, [])
  return <canvas className="hover-clip" aria-hidden ref={canvas} />
}

export function NativePlayer({
  entry, kind, hardware, siblings, source, player, feedMuted, suspended, quiet, autoplay, rate,
  seek, onMetadata, onAudioInfo, onEnded, onCaptionError, onFailure, resume, onDecoder, onMute,
}: {
  entry: Entry
  kind: 'video' | 'audio'
  hardware: boolean
  resume?: PlaybackResume
  onDecoder: (value: string) => boolean
  siblings: Entry[]
  source?: Entry | File | null
  player?: RefObject<PlaybackControl | null>
  feedMuted?: RefObject<boolean>
  onMute: (muted: boolean) => void
  suspended?: boolean
  quiet?: boolean
  autoplay?: boolean
  rate: number
  seek: number
  onMetadata?: (info: PlaybackInfo) => void
  onAudioInfo?: (info: Omit<AudioInfo, 'image'>) => void
  onEnded?: (element: PlaybackControl) => void
  onCaptionError: (message: string) => void
  onFailure: () => void
}) {
  const video = kind === 'video'
  const canvas = useRef<HTMLCanvasElement>(null)
  const progress = progressId(entry, 'media')
  const [paused, setPaused] = useState(resume?.paused ?? !(autoplay || feedMuted))
  const [volume, setVolume] = useState(resume?.volume ?? playbackSettings[kind].volume)
  const wasSuspended = useRef(suspended)
  const [muted, setMuted] = useState(resume?.muted ?? feedMuted?.current ?? playbackSettings[kind].muted)
  useAppliedViewerSettings(kind, (changes) => {
    if ('volume' in changes) setVolume(playbackSettings[kind].volume)
    if ('muted' in changes && !feedMuted) setMuted(playbackSettings[kind].muted)
  })
  const [duration, setDuration] = useState(0)
  const [time, setTime] = useState(() => resume?.currentTime ?? readProgress(progress))
  const [boost, setBoost] = useState(false)
  const [cues, setCues] = useState<Awaited<ReturnType<typeof readSubtitles>>>([])
  const position = useRef(time)
  const decoder = useRef('')
  const ended = useRef(false)
  const initialized = useRef(false)
  const restoring = useRef(false)
  const lastSave = useRef(0)
  const lastUpdate = useRef(0)
  const hold = useRef(0)
  const ignoreClick = useRef(false)
  const active = !suspended && !paused

  function seekTo(seconds: number) {
    const t = Math.max(0, Math.min(duration || Infinity, seconds))
    if (!Number.isFinite(t)) return
    position.current = t
    setTime(t)
    set('seek', t)
  }
  function toggleMute(value: boolean) {
    onMute(value)
    setMuted(value)
  }
  const playback: PlaybackControl = {
    get paused() { return !active },
    get currentTime() { return position.current },
    set currentTime(value) { seekTo(value) },
    get muted() { return muted },
    get volume() { return volume },
    set muted(value) { toggleMute(value) },
    async play() {
      if (ended.current) seekTo(0)
      setPaused(false)
      if (initialized.current) set('pause', 0)
    },
    pause() { setPaused(true) },
  }
  useImperativeHandle(player, () => playback)
  const set = useSession(entry, canvas, false, muted, !active, hardware, (frame) => {
    const now = performance.now()
    if (frame.hwdec && decoder.current !== frame.hwdec) {
      if (!onDecoder(frame.hwdec)) return false
      decoder.current = frame.hwdec
    }
    if (!initialized.current) {
      initialized.current = true
      setDuration(frame.duration)
      onMetadata?.({ duration: frame.duration, width: frame.sourceWidth, height: frame.sourceHeight })
      // mpv opens paused. Seek before unpausing to avoid playing the start
      // of the file for an instant during an engine switch.
      const start = position.current
      restoring.current = start > 0 && start < frame.duration
      if (restoring.current) seekTo(start)
      if (active) set('pause', 0)
    }
    // Seeking is asynchronous. Do not paint or save a stale frame at the
    // beginning, even if another switch happens while the seek is pending.
    if (restoring.current) {
      if (frame.time + 0.1 < position.current && !frame.ended) return false
      restoring.current = false
    }
    position.current = frame.time
    if (now - lastUpdate.current > 100 || frame.ended) {
      setTime(frame.time)
      lastUpdate.current = now
    }
    if (!suspended && now - lastSave.current > 3000) {
      saveProgress(progress, frame.ended ? 0 : frame.time)
      lastSave.current = now
    }
    if (frame.ended && !ended.current && !suspended) {
      ended.current = true
      setPaused(true)
      saveProgress(progress, 0)
      onEnded?.(playback)
    } else if (!frame.ended) ended.current = false
  }, onFailure)

  useEffect(() => {
    if (wasSuspended.current && !suspended) setVolume(playbackSettings[kind].volume)
    wasSuspended.current = suspended
  }, [kind, suspended])
  useEffect(() => { set('volume', volume * 100) }, [volume])
  useEffect(() => { set('mute', +muted) }, [muted])
  useEffect(() => { set('speed', boost ? Math.min(4, rate * 2) : rate) }, [boost, rate])
  useEffect(() => { if (initialized.current) set('pause', +!active) }, [active])
  useEffect(() => {
    if (suspended) return
    const save = () => { if (initialized.current) saveProgress(progress, ended.current ? 0 : position.current) }
    window.addEventListener('pagehide', save)
    return () => {
      window.removeEventListener('pagehide', save)
      save()
    }
  }, [progress, suspended])
  useEffect(() => {
    function release() {
      clearTimeout(hold.current)
      setBoost(false)
    }
    window.addEventListener('pointerup', release)
    window.addEventListener('pointercancel', release)
    window.addEventListener('blur', release)
    return () => {
      clearTimeout(hold.current)
      window.removeEventListener('pointerup', release)
      window.removeEventListener('pointercancel', release)
      window.removeEventListener('blur', release)
    }
  }, [])
  useEffect(() => {
    onCaptionError('')
    setCues([])
    if (!source) return
    const abort = new AbortController()
    void readSubtitles(source, abort.signal).then((items) => {
      if (!abort.signal.aborted) setCues(items)
    }).catch(() => { if (!abort.signal.aborted) onCaptionError('字幕加载失败。') })
    return () => abort.abort()
  }, [source, onCaptionError])
  const caption = cues.filter((cue) => cue.start <= time && time < cue.end)
    .map((cue) => cue.text.replace(/<[^>]+>/g, '')).join('\n')

  function toggle() {
    if (paused) void playback.play()
    else playback.pause()
  }

  return (
    <div className={'native-player ' + (video ? 'native-video' : 'audio-stage')}
      data-paused={!active} data-duration={duration} data-time={time}
      tabIndex={0} role="group" aria-label={video ? '视频播放' : '音频播放'}
      onKeyDown={(event) => {
        if (event.altKey || event.metaKey || event.ctrlKey ||
            (event.target as HTMLElement).closest('button,input')) return
        if (event.key === ' ') toggle()
        else if (event.key === 'ArrowLeft') seekTo(time - seek)
        else if (event.key === 'ArrowRight') seekTo(time + seek)
        else if (event.key.toLowerCase() === 'm') toggleMute(!muted)
        else return
        event.stopPropagation()
        event.preventDefault()
      }}>
      {video ? (
        <>
          <canvas ref={canvas} onPointerDown={(event) => {
            ignoreClick.current = false
            if (event.button || !active || event.pointerType !== 'mouse') return
            hold.current = window.setTimeout(() => {
              ignoreClick.current = true
              setBoost(true)
            }, 380)
          }} onClick={() => { if (!ignoreClick.current) toggle() }}
            onDoubleClick={(event) => {
              const surface = event.currentTarget.closest<HTMLElement>('[data-fullscreen]')
              if (surface) void toggleFullscreen(surface).catch(() => {})
            }} />
          {caption && <span className="native-caption">{caption}</span>}
          {boost && <span className="speed-hint">{Math.min(4, rate * 2)}× · 松开恢复</span>}
        </>
      ) : (
        <AudioArtwork {...{ entry, siblings, caption }} lyrics={!!source} onInfo={onAudioInfo} />
      )}
      {!quiet && (
        <div className="native-controls">
          <button className="icon-btn" title={paused ? '播放' : '暂停'} onClick={toggle}>
            {paused ? <Play /> : <Pause />}
          </button>
          <span className="native-clock">
            <bdi style={{ minWidth: Math.max(6, clock(duration).length) + 'ch' }}>{clock(time)}</bdi>
            {' / '}<bdi>{clock(duration)}</bdi>
          </span>
          <input className="native-seek" type="range" aria-label="播放进度" min={0} step={0.01}
            max={duration} value={time} disabled={!duration} onChange={(event) => seekTo(event.target.valueAsNumber)} />
          <button className="icon-btn" title={muted ? '取消静音' : '静音'} onClick={() => toggleMute(!muted)}>
            {muted ? <VolumeX /> : <Volume2 />}
          </button>
          <input type="range" aria-label="音量" min={0} max={1} step={0.01}
            value={muted ? 0 : volume} onChange={(event) => {
              const volume = event.target.valueAsNumber
              setVolume(volume)
              toggleMute(false)
              rememberPlayback(kind, { volume })
            }} />
        </div>
      )}
    </div>
  )
}
