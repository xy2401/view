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
import { progressId, readProgress, saveProgress } from './progress'
import { MediaFailure, useVideoGestures } from './MediaActions'
import { clockTime } from '../browser/VideoBadge'
import { Captions, CircleAlert, FilePlus2, Gauge, Music2 } from 'lucide-react'
import type { Entry } from '../sources'
import { readSubtitles, subtitleChoices, subtitleExtensions } from '../sources/subtitles'

import { captionsOff, playbackSettings, rememberPlayback } from './playback'

const playbackRates = [0.5, 0.75, 1, 1.25, 1.5, 1.75, 2]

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
  entry,
  siblings,
  kind,
  autoSubtitles,
  crossOrigin,
  suspended,
  player,
  feedMuted,
  onEnded,
  autoplay,
  onMetadata,
  seek = 5,
  quiet,
}: {
  controlsHost: HTMLDivElement | null
  entry: Entry
  siblings: Entry[]
  kind: 'video' | 'audio'
  autoSubtitles: boolean
  crossOrigin?: 'anonymous'
  suspended?: boolean
  player?: RefObject<HTMLMediaElement | null>
  feedMuted?: RefObject<boolean>
  onEnded?: (element: HTMLMediaElement) => void
  autoplay?: boolean
  seek?: number
  onMetadata?: (summary: string) => void
  quiet?: boolean
}) {
  const ownPlayer = useRef<HTMLMediaElement>(null)
  const media = player ?? ownPlayer
  const picker = useRef<HTMLInputElement>(null)
  const track = useRef<TextTrack | null>(null)
  const [manual, setManual] = useState<File | null>(null)
  const [choice, setChoice] = useState<string | null>(() => (captionsOff[kind] ? '' : null))
  function choose(value: string) {
    captionsOff[kind] = value === ''
    setChoice(value)
  }
  const [caption, setCaption] = useState('')
  const [error, setError] = useState('')
  const [failed, setFailed] = useState<number | null>(null)
  const { boosting, badge } = useVideoGestures(media, suspended)
  const [rate, setRate] = useState(playbackSettings.rate)
  const options = useMemo(() => subtitleChoices(entry.name, siblings), [entry.name, siblings])
  const selected = choice ?? (autoSubtitles && options[0]?.rank < 3 ? options[0].url : '')
  const source = selected === 'manual' ? manual : siblings.find((e) => e.url === selected)
  const progress = progressId(entry, 'media')
  const captionLabel = kind === 'audio' ? '歌词' : '字幕'
  const selectId = useId()

  // Only the foreground player owns progress when the feed covers a preview.
  useLayoutEffect(() => {
    if (!progress || suspended) return
    const element = media.current!
    let ready = false,
      last = 0
    function restore() {
      if (ready || !Number.isFinite(element.duration) || !element.duration) return
      const saved = readProgress(progress)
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
    element.addEventListener('timeupdate', tick)
    element.addEventListener('pause', save)
    element.addEventListener('seeked', save)
    element.addEventListener('ended', save)
    window.addEventListener('pagehide', save)
    return () => {
      save()
      element.removeEventListener('loadedmetadata', restore)
      element.removeEventListener('timeupdate', tick)
      element.removeEventListener('pause', save)
      element.removeEventListener('seeked', save)
      element.removeEventListener('ended', save)
      window.removeEventListener('pagehide', save)
    }
  }, [media, progress, suspended])

  // Returning from the media feed should respect a manual pause in the preview.
  const resumePlayback = useRef<boolean | null>(null)
  useLayoutEffect(() => {
    const element = media.current!
    return () => element.pause()
  }, [media, kind])

  useLayoutEffect(() => {
    const element = media.current!
    if (suspended) {
      resumePlayback.current ??= !element.paused && !element.ended
      element.pause()
      return
    }
    element.volume = playbackSettings.volume
    element.playbackRate = playbackSettings.rate
    setRate(element.playbackRate)
    if (captionsOff[kind]) setChoice('')
    else setChoice((old) => (old === '' ? null : old))
    if (feedMuted) {
      element.muted = feedMuted.current
    }
    const shouldPlay = resumePlayback.current ?? (feedMuted || autoplay)
    resumePlayback.current = null
    if (!shouldPlay) {
      element.pause()
      return
    }
    let active = true
    void element.play().catch((error) => {
      if (!active || error.name !== 'NotAllowedError' || element.muted) return
      element.muted = true
      void element.play().catch(() => {})
    })
    return () => {
      active = false
    }
  }, [media, feedMuted, suspended, kind, autoplay])

  useEffect(() => {
    setCaption('')
    setError('')
    if (!source) return
    const controller = new AbortController()
    const element = media.current!
    const subtitles = (track.current ??= element.addTextTrack('subtitles', '外挂字幕'))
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
  }, [source, kind, media])

  const common = {
    controls: !quiet,
    crossOrigin,
    src: entry.url,
    onEnded: () => {
      if (!suspended && media.current) onEnded?.(media.current)
    },
    onError: () => setFailed(media.current?.error?.code ?? 0),
    onLoadedMetadata: () => {
      const element = media.current!
      const size =
        element instanceof HTMLVideoElement && element.videoWidth
          ? element.videoWidth + ' × ' + element.videoHeight
          : ''
      onMetadata?.([size, clockTime(element.duration)].filter(Boolean).join(' · '))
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
      if (feedMuted) feedMuted.current = media.current.muted
      if (media.current.volume !== playbackSettings.volume)
        rememberPlayback({ volume: media.current.volume })
    },
    onRateChange: () => {
      if (!media.current || suspended || boosting.current) return
      setRate(media.current.playbackRate)
      if (media.current.playbackRate !== playbackSettings.rate)
        rememberPlayback({ rate: media.current.playbackRate })
    },
  }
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
              <select id={selectId} value={selected} onChange={(e) => choose(e.target.value)}>
                <option value="">关闭{captionLabel}</option>
                {options.map((item) => (
                  <option key={item.url} value={item.url}>
                    {item.label}
                  </option>
                ))}
                {manual && <option value="manual">本地 · {manual.name}</option>}
              </select>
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
              <select
                className="playback-rate"
                aria-label="播放倍速"
                value={rate}
                onChange={(e) => {
                  const nextRate = Number(e.target.value)
                  media.current!.playbackRate = nextRate
                  setRate(nextRate)
                  rememberPlayback({ rate: nextRate })
                }}
              >
                {!playbackRates.includes(rate) && <option value={rate}>{rate}×</option>}
                {playbackRates.map((v) => (
                  <option key={v} value={v}>
                    {v}×
                  </option>
                ))}
              </select>
            </label>
          </>,
          controlsHost,
        )}
      {badge && <span className="speed-hint">{badge} · 松开恢复</span>}
      {failed !== null && (
        <MediaFailure
          entry={entry}
          code={failed}
          retry={() => {
            setFailed(null)
            if (media.current) {
              media.current.src = entry.url
              media.current.load()
            }
            if (feedMuted || autoplay) void media.current?.play().catch(() => {})
          }}
        />
      )}
      {kind === 'video' ? (
        <video
          {...common}
          hidden={failed !== null}
          playsInline
          ref={media as RefObject<HTMLVideoElement | null>}
        />
      ) : (
        <div className="audio-stage" hidden={failed !== null}>
          <Music2 size={52} />
          <p className="audio-lyrics">{caption}</p>
          <audio {...common} ref={media as RefObject<HTMLAudioElement | null>} />
        </div>
      )}
    </div>
  )
}
