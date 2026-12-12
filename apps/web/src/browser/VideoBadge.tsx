import { Play } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'

export function clockTime(duration: number) {
  if (!Number.isFinite(duration) || duration <= 0) return ''
  const seconds = Math.max(1, Math.round(duration))
  const pad = (n: number) => String(n).padStart(2, '0')
  return (
    (seconds >= 3600 ? Math.floor(seconds / 3600) + ':' : '') +
    pad(Math.floor(seconds / 60) % 60) +
    ':' +
    pad(seconds % 60)
  )
}

export function VideoBadge({ url, duration }: { url: string; duration?: number }) {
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
      {playing && <HoverClip url={url} />}
      <span className="video-badge" ref={badge} aria-hidden>
        <Play fill="currentColor" size={12} />
        {time}
      </span>
    </>
  )
}

function HoverClip({ url }: { url: string }) {
  const ref = useRef<HTMLVideoElement>(null)
  useEffect(() => {
    const video = ref.current!
    video.src = url
    void video.play().catch(() => {})
    return () => {
      video.pause()
      video.removeAttribute('src')
      video.load()
    }
  }, [url])
  return (
    <video
      ref={ref}
      aria-hidden
      muted
      playsInline
      loop
      className="hover-clip"
      onPlaying={(event) => {
        event.currentTarget.dataset.ready = 'true'
      }}
    />
  )
}
