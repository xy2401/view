import {
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from 'react'
import { createPortal } from 'react-dom'
import { AppSelect, selectWithKeys } from '../AppSelect'
import { progressId, readProgress, saveProgress } from './progress'
import { MediaFailure, useVideoGestures } from './MediaActions'
import type { PlaybackInfo } from '../sources/fileDetails'
import type { AudioInfo } from '../sources/audio'
import { Captions, CircleAlert, FilePlus2, Gauge } from 'lucide-react'
import { AudioArtwork } from './AudioArtwork'
import type { Entry } from '../sources'
import { attachTransportStream } from '../sources/transportStream'
import { attachPlaylist, isPlaylist } from '../sources/hls'
import { readSubtitles, subtitleChoices, subtitleExtensions } from '../sources/subtitles'

import { NativePlayer, nativeSource, type PlaybackControl } from './NativePlayer'
import { EnginePicker, usePlaybackEngine } from './PlaybackEngine'
import { defaultVideoOrder, type VideoOrder } from '../settings/videoEngines'
import { playbackRates, playbackSettings, rememberPlayback } from './playback'
import { readViewerSettings, saveViewerSettings } from './viewerSettings'
import { useAppliedViewerSettings } from './useViewerSetting'

function CaptionMenu({
  label,
  active,
  error,
  children,
}: {
  label: string
  active: boolean
  error: string
  children: ReactNode
}) {
  const [open, setOpen] = useState(false)
  const id = useId()
  const menu = useRef<HTMLDivElement>(null)
  const toggle = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    if (!open) return
    const dismiss = (event: Event) => {
      if (!menu.current?.contains(event.target as Node)) setOpen(false)
    }
    function escape(event: KeyboardEvent) {
      if (event.key !== 'Escape' || event.defaultPrevented) return
      event.preventDefault()
      setOpen(false)
      toggle.current?.focus({ preventScroll: true })
    }
    document.addEventListener('pointerdown', dismiss, true)
    document.addEventListener('focusin', dismiss)
    document.addEventListener('fullscreenchange', dismiss)
    document.addEventListener('keydown', escape)
    return () => {
      document.removeEventListener('pointerdown', dismiss, true)
      document.removeEventListener('focusin', dismiss)
      document.removeEventListener('fullscreenchange', dismiss)
      document.removeEventListener('keydown', escape)
    }
  }, [open])

  return (
    <div className="caption-menu" ref={menu}>
      <button
        ref={toggle}
        className="icon-btn caption-toggle"
        aria-label={label}
        title={error || label + '设置'}
        aria-controls={id}
        aria-expanded={open}
        data-active={active || undefined}
        onClick={() => setOpen(!open)}
      >
        {error ? <CircleAlert /> : <Captions />}
        <span>{label}</span>
      </button>
      <div
        className="caption-tools"
        role="group"
        aria-label={label + '设置'}
        id={id}
        hidden={!open}
      >
        {children}
        {error && <span role="alert">{error}</span>}
      </div>
    </div>
  )
}

export function MediaPlayer({
  controlsHost,
  engineHost,
  entry,
  embedded,
  videoOrder = defaultVideoOrder,
  audioEngine = 'mpv',
  transportStream = entry.transportStream,
  siblings,
  kind,
  autoSubtitles,
  crossOrigin,
  suspended,
  player,
  feedMuted,
  onFeedMute,
  onEnded,
  autoplay,
  onMetadata,
  onAudioInfo,
  seek = 5,
  quiet,
}: {
  controlsHost: HTMLDivElement | null
  engineHost?: HTMLDivElement | null
  entry: Entry
  embedded?: boolean
  videoOrder?: VideoOrder
  audioEngine?: 'mpv' | 'browser'
  transportStream?: boolean
  siblings: Entry[]
  kind: 'video' | 'audio'
  autoSubtitles: boolean
  crossOrigin?: 'anonymous'
  suspended?: boolean
  player?: RefObject<PlaybackControl | null>
  feedMuted?: RefObject<boolean>
  onFeedMute?: (muted: boolean) => void
  onEnded?: (element: PlaybackControl) => void
  autoplay?: boolean
  seek?: number
  onMetadata?: (info: PlaybackInfo) => void
  onAudioInfo?: (info: Omit<AudioInfo, 'image'>) => void
  quiet?: boolean
}) {
  const media = useRef<HTMLMediaElement>(null)
  const localPlayer = useRef<PlaybackControl>(null)
  const control = player ?? localPlayer
  const local = nativeSource(entry)
  const switchable = kind === 'video' && local
  const playback = usePlaybackEngine(switchable ? videoOrder
    : local && audioEngine === 'mpv' ? ['software', 'browser'] : ['browser'], control, switchable, suspended)
  const { id: attempt, error: failed, engine, fail, resume } = playback
  const native = engine !== 'browser'
  const pickerHost = engineHost ?? controlsHost
  useLayoutEffect(() => {
    if (native) return
    control.current = media.current
    return () => { control.current = null }
  }, [native, control, attempt])
  const picker = useRef<HTMLInputElement>(null)
  const [manual, setManual] = useState<File | null>(null)
  const options = useMemo(() => subtitleChoices(entry.name, siblings), [entry.name, siblings])
  const [captions, setCaptions] = useState(() => readViewerSettings(kind))
  const [choice, setChoice] = useState<string | null>(null)
  function choose(value: string) {
    // Only a recognized language can follow another file, never the caption URL.
    const track = options.find((option) => option.url === value)
    const next = {
      captionsOff: !value,
      captionLanguage: track ? track.language ?? null : captions.captionLanguage,
    }
    saveViewerSettings(kind, next)
    setCaptions(next)
    setChoice(value)
  }
  const [caption, setCaption] = useState('')
  const [error, setError] = useState('')
  const ts = kind === 'video' && transportStream
  const hls = kind === 'video' && !embedded && isPlaylist(entry)
  const mov = kind === 'video' && !ts && /\.mov$/i.test(entry.name)
  const [playlistReady, setPlaylistReady] = useState(false)
  const { boosting, badge } = useVideoGestures(media, suspended || native || failed !== undefined)
  const settings = playbackSettings[kind]
  const [rate, setRate] = useState(settings.rate)
  const preferred = captions.captionLanguage
    ? options.find((item) => item.rank < 3 && item.language === captions.captionLanguage)
    : undefined
  const selected = choice ?? (autoSubtitles && captions.captionsOff !== true && options[0]?.rank < 3
    ? (preferred ?? options[0]).url : '')
  const source = selected === 'manual' ? manual : siblings.find((e) => e.url === selected)
  const progress = progressId(entry, 'media')
  const captionLabel = kind === 'audio' ? '歌词' : '字幕'
  const selectId = useId()
  const restored = useRef(-1)

  function refreshCaptions() {
    const next = readViewerSettings(kind)
    if ((next.captionsOff === true) !== (captions.captionsOff === true) ||
        (next.captionLanguage ?? null) !== (captions.captionLanguage ?? null)) {
      setChoice(null)
      setCaptions(next)
    }
  }

  // A feed can change the same viewer's settings while a preview is suspended.
  useLayoutEffect(() => {
    if (suspended) return
    setRate(settings.rate)
    refreshCaptions()
  }, [kind, suspended, autoSubtitles])

  useEffect(() => {
    const element = media.current
    if (!switchable || native || suspended || !(element instanceof HTMLVideoElement)) return
    if (failed !== undefined) {
      element.pause()
      return
    }
    if (element.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA && element.videoWidth) return
    const timer = window.setTimeout(() => fail(3), 12000)
    const loaded = () => {
      window.clearTimeout(timer)
      if (!element.videoWidth) fail(3)
    }
    element.addEventListener('loadeddata', loaded, { once: true })
    return () => {
      window.clearTimeout(timer)
      element.removeEventListener('loadeddata', loaded)
    }
  }, [switchable, native, suspended, failed, attempt])

  // Only the foreground player owns progress when the feed covers a preview.
  useLayoutEffect(() => {
    if (native || (!progress && (!resume || restored.current === attempt)) || suspended) return
    const element = media.current!
    let ready = false,
      last = 0
    function restore() {
      if (ready || !Number.isFinite(element.duration) || !element.duration) return
      if (switchable && element instanceof HTMLVideoElement && !element.videoWidth) return
      const saved = restored.current !== attempt && resume ? resume.currentTime : readProgress(progress)
      restored.current = attempt
      ready = true
      if (saved > 0 && saved < element.duration) element.currentTime = saved
      else if (element.paused && !saved) element.currentTime = 0
    }
    function save() {
      if (!ready) return
      last = performance.now()
      saveProgress(
        progress,
        element.ended || element.currentTime >= element.duration ? 0 : element.currentTime,
      )
    }
    const tick = () => {
      if (performance.now() - last > 3000) save()
    }
    if (element.readyState >= 1) restore()
    element.addEventListener('loadedmetadata', restore)
    element.addEventListener('loadeddata', restore)
    element.addEventListener('timeupdate', tick)
    element.addEventListener('pause', save)
    element.addEventListener('seeked', save)
    element.addEventListener('ended', save)
    window.addEventListener('pagehide', save)
    return () => {
      save()
      element.removeEventListener('loadedmetadata', restore)
      element.removeEventListener('loadeddata', restore)
      element.removeEventListener('timeupdate', tick)
      element.removeEventListener('pause', save)
      element.removeEventListener('seeked', save)
      element.removeEventListener('ended', save)
      window.removeEventListener('pagehide', save)
    }
  }, [media, progress, suspended, attempt, native])

  useLayoutEffect(() => {
    if (native) return
    if (hls) {
      setPlaylistReady(false)
      return attachPlaylist(media.current!, entry, () => setPlaylistReady(true), fail)
    }
    if (ts) return attachTransportStream(media.current!, entry.url, fail)
  }, [media, ts, hls, native, entry.url, entry.playlistUrl, entry.playlistSession, attempt])

  // Returning from the media feed should respect a manual pause in the preview.
  const resumePlayback = useRef<boolean | null>(null)
  const lastMuted = useRef(false)
  useAppliedViewerSettings(kind, (changes) => {
    if ('rate' in changes) setRate(settings.rate)
    if ('captionsOff' in changes || 'captionLanguage' in changes) refreshCaptions()
    const element = media.current
    if (!element || suspended) return
    if ('volume' in changes) element.volume = settings.volume
    if ('rate' in changes) element.playbackRate = settings.rate
    if ('muted' in changes && !feedMuted) {
      lastMuted.current = settings.muted
      element.muted = settings.muted
    }
  })
  function rememberMute(muted: boolean) {
    if (feedMuted) {
      feedMuted.current = muted
      onFeedMute?.(muted)
    } else rememberPlayback(kind, { muted })
  }
  useLayoutEffect(() => {
    if (native) return
    const element = media.current!
    return () => element.pause()
  }, [media, kind, native, attempt])

  useLayoutEffect(() => {
    if (native || (hls && !playlistReady)) return
    const element = media.current!
    if (suspended) {
      resumePlayback.current ??= !element.paused && !element.ended
      element.pause()
      return
    }
    const transfer = resumePlayback.current === null ? resume : undefined
    element.volume = transfer?.volume ?? settings.volume
    element.playbackRate = settings.rate
    setRate(element.playbackRate)
    element.muted = transfer?.muted ?? feedMuted?.current ?? settings.muted
    lastMuted.current = element.muted
    const shouldPlay = resumePlayback.current ?? (transfer ? !transfer.paused : feedMuted || autoplay)
    resumePlayback.current = null
    if (!shouldPlay) {
      element.pause()
      return
    }
    let active = true
    void element.play().catch((error) => {
      if (!active || error.name !== 'NotAllowedError' || element.muted) return
      // Keep the play button usable when the browser blocks audible playback.
      if (kind === 'audio' && !feedMuted) return
      // A browser's autoplay restriction is not the user's mute preference.
      lastMuted.current = true
      element.muted = true
      void element.play().catch(() => {})
    })
    return () => {
      active = false
    }
  }, [media, feedMuted, suspended, kind, autoplay, attempt, hls, playlistReady, native])

  useEffect(() => {
    if (native) return
    setCaption('')
    setError('')
    if (!source) return
    const controller = new AbortController()
    const element = media.current!
    const subtitles = Array.from(element.textTracks).find((track) => track.label === '外挂字幕')
      ?? element.addTextTrack('subtitles', '外挂字幕')
    subtitles.mode = kind === 'video' ? 'showing' : 'hidden'
    const update = () => {
      // Chromium can leave activeCues empty until the first play or seek.
      const cues = Array.from(subtitles.activeCues ?? [])
      if (!cues.length && element.paused) {
        for (const cue of Array.from(subtitles.cues ?? [])) {
          if (cue.startTime <= element.currentTime && element.currentTime < cue.endTime)
            cues.push(cue)
        }
      }
      setCaption(cues.map((cue) => (cue as VTTCue).getCueAsHTML().textContent).join('\n'))
    }
    // When both bars share the bottom edge the toolbar sits above the filmstrip.
    const surface = element.closest<HTMLElement>('[data-fullscreen]')
    let lastLine: number | 'auto' | undefined
    function position() {
      if (kind !== 'video') return
      const bottomBar = surface?.querySelector(
        '[data-toolbar="bottom"] .fullscreen-toolbar, [data-filmstrip="bottom"] .filmstrip',
      )
      const rect = element.getBoundingClientRect()
      const line =
        bottomBar && !surface?.hasAttribute('data-idle') && rect.height
          ? Math.max(
              5,
              Math.floor(
                (100 * (bottomBar.getBoundingClientRect().top - rect.top - 14)) / rect.height,
              ) - 7,
            )
          : 'auto'
      if (line === lastLine) return
      lastLine = line
      for (const cue of Array.from(subtitles.cues ?? []) as VTTCue[]) {
        cue.snapToLines = line === 'auto'
        cue.line = line
      }
    }
    const observer = new ResizeObserver(position)
    const placement = new MutationObserver(position)
    if (kind === 'audio') subtitles.addEventListener('cuechange', update)
    else if (surface) {
      observer.observe(element)
      placement.observe(surface, {
        attributes: true,
        subtree: true,
        attributeFilter: ['data-idle', 'data-filmstrip', 'data-toolbar'],
      })
    }
    void readSubtitles(source, controller.signal)
      .then((cues) => {
        if (controller.signal.aborted) return
        for (const cue of cues) subtitles.addCue(new VTTCue(cue.start, cue.end, cue.text))
        if (kind === 'audio') update()
        else {
          lastLine = undefined
          position()
        }
      })
      .catch((err) => {
        if (!controller.signal.aborted)
          setError(err instanceof Error ? err.message : '字幕加载失败。')
      })
    return () => {
      controller.abort()
      observer.disconnect()
      placement.disconnect()
      subtitles.removeEventListener('cuechange', update)
      for (const cue of Array.from(subtitles.cues ?? [])) subtitles.removeCue(cue)
      subtitles.mode = 'disabled'
    }
  }, [source, kind, media, native, attempt])

  // Chromium keeps key events inside its native play button after a click.
  // Return focus to the player without stealing it from the list or toolbar.
  function focusPlayer(event: React.SyntheticEvent<HTMLMediaElement>) {
    const element = event.currentTarget
    if (!suspended && !element.seeking && document.activeElement === element &&
      element.matches(':hover:not(:focus)')) {
      element.focus({ preventScroll: true })
    }
  }
  const common = {
    controls: !quiet,
    crossOrigin,
    src: ts || hls ? undefined : entry.url,
    onPlay: focusPlayer,
    onPause: focusPlayer,
    onEnded: () => {
      if (!suspended && media.current) onEnded?.(media.current)
    },
    onError: (event: React.SyntheticEvent<HTMLMediaElement>) => {
      if (event.currentTarget === media.current) fail(event.currentTarget.error?.code ?? 0)
    },
    onLoadedMetadata: () => {
      const element = media.current!
      const video = element instanceof HTMLVideoElement ? element : undefined
      if ((mov || switchable) && video && !video.videoWidth && !ts) return fail(9)
      onMetadata?.({ duration: element.duration, width: video?.videoWidth, height: video?.videoHeight })
    },
    onKeyDown: (event: React.KeyboardEvent<HTMLMediaElement>) => {
      if (
        !['ArrowLeft', 'ArrowRight'].includes(event.key) ||
        event.altKey ||
        event.metaKey ||
        event.ctrlKey
      )
        return
      event.preventDefault()
      event.stopPropagation()
      const node = event.currentTarget
      node.currentTime = Math.max(0, node.currentTime + (event.key === 'ArrowLeft' ? -seek : seek))
    },
    onVolumeChange: () => {
      if (!media.current || suspended) return
      if (lastMuted.current !== media.current.muted) {
        lastMuted.current = media.current.muted
        rememberMute(media.current.muted)
      }
      if (media.current.volume !== settings.volume)
        rememberPlayback(kind, { volume: media.current.volume })
    },
    onRateChange: () => {
      if (!media.current || suspended || boosting.current) return
      setRate(media.current.playbackRate)
      if (media.current.playbackRate !== settings.rate)
        rememberPlayback(kind, { rate: media.current.playbackRate })
    },
  }
  const audio = <audio key={attempt} {...common} ref={media as RefObject<HTMLAudioElement | null>} />
  // An extracted archive member has a temporary URL and no backing directory.
  // Keep its inline controls without probing for artwork or playlist resources.
  if (embedded && kind === 'audio') return audio
  return (
    <div className={'media-player ' + kind}>
      {/* Keep the player mounted while its tools live in the surrounding toolbar. */}
      {controlsHost &&
        !quiet &&
        !suspended &&
        createPortal(
          <>
            <CaptionMenu label={captionLabel} active={!!selected} error={error}>
              <div className="caption-heading">
                <label htmlFor={selectId}>{captionLabel}</label>
                <button
                  className="text-btn"
                  title="加载本地字幕或歌词"
                  onClick={() => picker.current?.click()}
                >
                  <FilePlus2 />
                  加载{captionLabel}
                </button>
              </div>
              <AppSelect id={selectId} value={selected} onChange={(e) => choose(e.target.value)}>
                <option value="">关闭{captionLabel}</option>
                {options.map((item) => (
                  <option key={item.url} value={item.url}>
                    {item.label}
                  </option>
                ))}
                {manual && <option key={manual.name} value="manual">本地 · {manual.name}</option>}
              </AppSelect>
              <input
                ref={picker}
                type="file"
                hidden
                accept={subtitleExtensions}
                aria-label={'选择本地' + captionLabel}
                onChange={(e) => {
                  const file = e.target.files?.[0]
                  if (file) {
                    setManual(file)
                    choose('manual')
                  }
                  e.target.value = ''
                }}
              />
            </CaptionMenu>
            <label className="rate-control" title="播放倍速">
              <span>
                <Gauge size={17} />
                倍速
              </span>
              <AppSelect
                className="playback-rate"
                aria-label="播放倍速"
                onKeyDown={selectWithKeys}
                value={rate}
                onChange={(e) => {
                  const nextRate = Number(e.target.value)
                  if (media.current) media.current.playbackRate = nextRate
                  setRate(nextRate)
                  rememberPlayback(kind, { rate: nextRate })
                }}
              >
                {!playbackRates.includes(rate) && <option value={rate}>{rate}×</option>}
                {playbackRates.map((v) => (
                  <option key={v} value={v}>
                    {v}×
                  </option>
                ))}
              </AppSelect>
            </label>
          </>,
          controlsHost,
        )}
      {switchable && pickerHost && !quiet && !suspended &&
        createPortal(<EnginePicker state={playback} order={videoOrder} />, pickerHost)}
      {badge && <span className="speed-hint">{badge} · 松开恢复</span>}
      {playback.message && !badge && !quiet && failed === undefined &&
        <span className="speed-hint" role="status">{playback.message}</span>}
      {failed !== undefined && (
        <MediaFailure
          entry={entry}
          code={failed}
          retry={playback.retry}
        />
      )}
      {native ? (
        failed === undefined && <NativePlayer key={attempt} hardware={engine === 'hardware'}
          {...{ entry, kind, siblings, source, onAudioInfo, onMetadata,
            onEnded, feedMuted, autoplay, suspended, rate, quiet, seek, resume }}
          player={control} onDecoder={playback.reportDecoder} onMute={rememberMute}
          onCaptionError={setError} onFailure={() => fail(3)}
        />
      ) : kind === 'video' ? (
        <video
          key={attempt}
          {...common}
          hidden={failed !== undefined}
          playsInline
          ref={media as RefObject<HTMLVideoElement | null>}
        />
      ) : (
        <div className="audio-stage" hidden={failed !== undefined}>
          <AudioArtwork key={entry.url} entry={entry} siblings={siblings} caption={caption} lyrics={!!source} onInfo={onAudioInfo} />
          {audio}
        </div>
      )}
    </div>
  )
}
