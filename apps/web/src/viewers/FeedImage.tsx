import { useLayoutEffect, useRef, useState } from 'react'
import type { Entry } from '../sources'
import { onViewerSettingsApplied, readViewerSettings, saveViewerSettings } from './viewerSettings'

function readScale() {
  const saved = readViewerSettings('feed').imageZoom
  return typeof saved === 'number' && saved >= 1 && saved <= 8 ? saved : 1
}

type Point = { x: number; y: number }
const center = (a: Touch, b?: Touch) => ({
  x: b ? (a.clientX + b.clientX) / 2 : a.clientX,
  y: b ? (a.clientY + b.clientY) / 2 : a.clientY,
  distance: b ? Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY) : 0,
})

export function FeedImage({ entry }: { entry: Entry }) {
  const ref = useRef<HTMLImageElement>(null)
  const [failed, setFailed] = useState(false)
  useLayoutEffect(() => {
    const img = ref.current
    const frame = img?.parentElement
    if (!img || !frame) return
    let prior: ReturnType<typeof center> | undefined
    let drag: Point | undefined
    // Feed zoom is a multiple of the fitted image, unlike normal preview zoom.
    let scale = readScale()
    let x = 0, y = 0
    function apply(point: Point, next: Point, factor: number) {
      const rect = frame!.getBoundingClientRect()
      const zoom = Math.min(8, Math.max(1, scale * factor))
      const fit = Math.min(rect.width / img!.naturalWidth, rect.height / img!.naturalHeight)
      function pan(delta: number, start: number, end: number, mid: number, limit: number) {
        const bound = Math.max(0, limit / 2)
        const offset = end - mid - ((start - mid - delta) * zoom) / scale
        return Math.min(bound, Math.max(-bound, offset))
      }
      x = pan(
        x,
        point.x,
        next.x,
        rect.left + rect.width / 2,
        img!.naturalWidth * fit * zoom - rect.width,
      )
      y = pan(
        y,
        point.y,
        next.y,
        rect.top + rect.height / 2,
        img!.naturalHeight * fit * zoom - rect.height,
      )
      if (scale !== zoom) {
        scale = zoom
        saveViewerSettings('feed', { imageZoom: scale }, 150)
      }
      render()
    }
    function render() {
      img!.style.transform =
        scale > 1 ? 'translate(' + x + 'px,' + y + 'px) scale(' + scale + ')' : ''
      img!.style.touchAction = scale > 1 ? 'none' : 'pan-y'
      img!.style.cursor = scale > 1 ? 'grab' : 'zoom-in'
    }
    function recenter() {
      x = y = 0
      render()
    }
    function double(e: MouseEvent) {
      if (!img!.naturalWidth) return
      const point = { x: e.clientX, y: e.clientY }
      apply(point, point, scale > 1 ? 0 : 2.5)
    }
    function start(e: TouchEvent) {
      if (e.touches.length > 1 && e.cancelable) e.preventDefault()
      prior = e.touches.length ? center(e.touches[0], e.touches[1]) : undefined
    }
    function touch(e: TouchEvent) {
      if (!img!.naturalWidth || !prior || (!prior.distance && scale === 1)) return
      if (e.cancelable) e.preventDefault()
      const next = center(e.touches[0], e.touches[1])
      apply(prior, next, next.distance && prior.distance ? next.distance / prior.distance : 1)
      prior = next
    }
    function down(e: PointerEvent) {
      if (e.pointerType !== 'mouse' || e.button || scale === 1) return
      drag = { x: e.clientX, y: e.clientY }
      img!.setPointerCapture(e.pointerId)
    }
    function move(e: PointerEvent) {
      if (!drag || !img!.hasPointerCapture(e.pointerId)) return
      const next = { x: e.clientX, y: e.clientY }
      apply(drag, next, 1)
      drag = next
    }
    const events = new AbortController()
    const options = { signal: events.signal, passive: false }
    img.addEventListener('touchstart', start, options)
    img.addEventListener('touchend', start, options)
    img.addEventListener('touchcancel', start, options)
    img.addEventListener('touchmove', touch, options)
    img.addEventListener('dblclick', double, options)
    img.addEventListener('pointerdown', down, options)
    img.addEventListener('pointermove', move, options)
    img.addEventListener(
      'lostpointercapture',
      () => {
        drag = undefined
      },
      options,
    )
    render()
    window.addEventListener('resize', recenter, options)
    const unsubscribe = onViewerSettingsApplied((viewer, changes) => {
      if (viewer !== 'feed' || !('imageZoom' in changes)) return
      scale = readScale()
      recenter()
    })
    return () => {
      unsubscribe()
      events.abort()
    }
  }, [entry.url])
  return failed ? (
    <p role="alert">无法显示这张图片。</p>
  ) : (
    <img
      ref={ref}
      src={entry.url}
      alt={entry.name}
      draggable={false}
      onError={() => setFailed(true)}
    />
  )
}
