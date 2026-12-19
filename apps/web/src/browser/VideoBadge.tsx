import { NativeHover, nativeSource } from '../viewers/NativePlayer'
import { Play } from 'lucide-react'
import type { Entry } from '../sources'
import { attachTransportStream } from '../sources/transportStream'
import { useEffect, useRef, useState } from 'react'

export function clockTime(duration: number, kind: 'audio' | 'video' = 'video') {
  if (!Number.isFinite(duration) || duration <= 0) return ''
  // Native audio controls display elapsed whole seconds, including the total.
  const seconds = kind === 'audio' ? Math.floor(duration) : Math.max(1, Math.round(duration))
  const pad = (n: number) => String(n).padStart(2, '0')
  return (
    (seconds >= 3600 ? Math.floor(seconds / 3600) + ':' : '') +
    pad(Math.floor(seconds / 60) % 60) +
    ':' +
    pad(seconds % 60)
  )
}

export function VideoBadge({ entry, duration }: { entry: Entry; duration?: number }) {
  const badge = useRef<HTMLSpanElement>(null)
  const [playing, setPlaying] = useState(false)
  useEffect(() => {
    const card = badge.current?.closest('button')
    if (!card) return
    let timer = 0
    const leave = () => {
      clearTimeout(timer)
      setPlaying(false)
    }
    function enter(event: PointerEvent) {
      if (
        card?.closest('[data-no-hover]') ||
        event.pointerType !== 'mouse' ||
        event.buttons ||
        matchMedia('(prefers-reduced-motion: reduce)').matches
      )
        return
      clearTimeout(timer)
      timer = window.setTimeout(() => {
        if (card?.matches(':hover') && !document.hidden) setPlaying(true)
      }, 550)
    }
    card.addEventListener('pointerenter', enter)
    card.addEventListener('pointerleave', leave)
    card.addEventListener('pointerdown', leave)
    document.addEventListener('visibilitychange', leave)
    return () => {
      clearTimeout(timer)
      card.removeEventListener('pointerenter', enter)
      card.removeEventListener('pointerleave', leave)
      card.removeEventListener('pointerdown', leave)
      document.removeEventListener('visibilitychange', leave)
    }
  }, [])
  const time = clockTime(duration ?? 0)
  return (
    <>
      {playing && (nativeSource(entry) ? <NativeHover entry={entry} /> : <HoverClip entry={entry} />)}
      <span className="video-badge" ref={badge} aria-hidden>
        <Play fill="currentColor" size={12} />
        {time}
      </span>
    </>
  )
}

function HoverClip({ entry }: { entry: Entry }) {
  const ref = useRef<HTMLVideoElement>(null)
  useEffect(() => {
    const video = ref.current!
    const detach = entry.transportStream ? attachTransportStream(video, entry.url, () => {}) : null
    if (!detach) video.src = entry.url
    void video.play().catch(() => {})
    return () => {
      video.onerror = video.onloadedmetadata = null
      video.pause()
      if (detach) return detach()
      video.removeAttribute('src')
      video.load()
    }
  }, [entry.url, entry.name, entry.archiveMember, entry.transportStream])
  return (
    <video
      ref={ref}
      aria-hidden
      muted
      playsInline
      loop
      className="hover-clip"
      onPlaying={(event) => {
        if (event.currentTarget.videoWidth) event.currentTarget.dataset.ready = 'true'
      }}
    />
  )
}
