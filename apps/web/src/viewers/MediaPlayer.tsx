import { useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from 'react'
import { progressId, readProgress, saveProgress } from './progress'
import { Captions, FilePlus2, Music2 } from 'lucide-react'
import type { Entry } from '../sources'
import { readSubtitles, subtitleChoices, subtitleExtensions } from '../sources/subtitles'

export type Playback = { muted: boolean; volume: number; rate: number }

export function MediaPlayer({
  entry,
  siblings,
  kind,
  autoSubtitles,
  crossOrigin,
  suspended,
  player,
  playback,
  onEnded,
  quiet,
}: {
  entry: Entry
  siblings: Entry[]
  kind: 'video' | 'audio'
  autoSubtitles: boolean
  crossOrigin?: 'anonymous'
  suspended?: boolean
  player?: RefObject<HTMLMediaElement | null>
  playback?: RefObject<Playback>
  onEnded?: () => void
  quiet?: boolean
}) {
  const ownPlayer = useRef<HTMLMediaElement>(null)
  const media = player ?? ownPlayer
  const picker = useRef<HTMLInputElement>(null)
  const track = useRef<TextTrack | null>(null)
  const [manual, setManual] = useState<File | null>(null)
  const [choice, setChoice] = useState<string | null>(null)
  const [caption, setCaption] = useState('')
  const [error, setError] = useState('')
  const [failed, setFailed] = useState(false)
  const [rate, setRate] = useState(playback?.current.rate ?? 1)
  const options = useMemo(() => subtitleChoices(entry.name, siblings), [entry.name, siblings])
  const selected = choice ?? (autoSubtitles && options[0]?.rank < 3 ? options[0].url : '')
  const source = selected === 'manual' ? manual : siblings.find((e) => e.url === selected)
  const progress = progressId(entry, 'media')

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

  useEffect(() => {
    const element = media.current!
    if (playback) {
      element.muted = playback.current.muted
      element.volume = playback.current.volume
      element.playbackRate = playback.current.rate
      void element.play().catch(() => {
        if (!element.isConnected || element.muted) return
        element.muted = true
        void element.play().catch(() => {})
      })
    }
    return () => element.pause()
  }, [media, playback])

  useEffect(() => {
    if (suspended) media.current?.pause()
  }, [media, suspended])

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
    if (kind === 'audio') subtitles.addEventListener('cuechange', update)
    void readSubtitles(source, controller.signal)
      .then((cues) => {
        if (controller.signal.aborted) return
        for (const cue of cues) subtitles.addCue(new VTTCue(cue.start, cue.end, cue.text))
        if (kind === 'audio') update()
      })
      .catch((err) => {
        if (!controller.signal.aborted)
          setError(err instanceof Error ? err.message : '字幕加载失败。')
      })
    return () => {
      controller.abort()
      subtitles.removeEventListener('cuechange', update)
      for (const cue of Array.from(subtitles.cues ?? [])) subtitles.removeCue(cue)
      subtitles.mode = 'disabled'
    }
  }, [source, kind, media])

  const common = {
    controls: !quiet,
    crossOrigin,
    src: entry.url,
    onEnded,
    onError: () => setFailed(true),
    onVolumeChange: () => {
      if (playback && media.current) {
        playback.current.muted = media.current.muted
        playback.current.volume = media.current.volume
      }
    },
    onRateChange: () => {
      if (!media.current) return
      setRate(media.current.playbackRate)
      if (playback) playback.current.rate = media.current.playbackRate
    },
  }
  return (
    <div className={'media-player ' + kind}>
      <div className="caption-tools" hidden={quiet}>
        <Captions size={17} />
        <select
          aria-label="字幕"
          title="选择同目录字幕或关闭字幕"
          value={selected}
          onChange={(e) => setChoice(e.target.value)}
        >
          <option value="">关闭字幕</option>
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
          aria-label="选择本地字幕"
          onChange={(e) => {
            const file = e.target.files?.[0]
            if (file) {
              setManual(file)
              setChoice('manual')
            }
            e.target.value = ''
          }}
        />
        <button className="btn" title="加载本地字幕或歌词" onClick={() => picker.current?.click()}>
          <FilePlus2 />
          加载字幕
        </button>
        <select
          className="playback-rate"
          aria-label="播放倍速"
          value={rate}
          onChange={(e) => {
            media.current!.playbackRate = Number(e.target.value)
          }}
        >
          {[0.5, 0.75, 1, 1.25, 1.5, 1.75, 2].map((v) => (
            <option key={v} value={v}>
              {v}×
            </option>
          ))}
        </select>
        {error && <span role="alert">字幕加载失败。{error}</span>}
      </div>
      {failed && (
        <p className="stage-message" role="alert">
          无法播放此文件，请检查地址或媒体编码。
        </p>
      )}
      {kind === 'video' ? (
        <video
          {...common}
          hidden={failed}
          playsInline
          ref={media as RefObject<HTMLVideoElement | null>}
        />
      ) : (
        <div className="audio-stage" hidden={failed}>
          <Music2 size={52} />
          <p className="audio-lyrics">{caption}</p>
          <audio {...common} ref={media as RefObject<HTMLAudioElement | null>} />
        </div>
      )}
    </div>
  )
}
