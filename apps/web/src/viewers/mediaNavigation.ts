import { useEffect, useEffectEvent, type RefObject } from 'react'

export function mediaStep(key: string) {
  switch (key) {
    case 'ArrowUp':
    case 'ArrowLeft':
    case 'PageUp':
      return -1
    case 'ArrowDown':
    case 'ArrowRight':
    case 'PageDown':
      return 1
    default:
      return 0
  }
}

// The listener stays on the surrounding surface when a new file replaces the
// player. A trackpad gesture should not skip items across a media transition.
export function useMediaWheel(
  surface: RefObject<HTMLElement | null>,
  onStep: ((delta: number) => void) | undefined,
) {
  const step = useEffectEvent((delta: number) => onStep?.(delta))
  const enabled = !!onStep
  useEffect(() => {
    const node = surface.current
    if (!enabled || !node) return
    let last = -Infinity
    let direction = 0
    function wheel(event: WheelEvent) {
      if (
        event.defaultPrevented ||
        event.ctrlKey ||
        event.metaKey ||
        event.altKey ||
        event.shiftKey ||
        !event.deltaY ||
        Math.abs(event.deltaX) > Math.abs(event.deltaY)
      )
        return
      const target = event.target as Element
      if (target.closest('input, select, textarea')) return
      const image = target.closest<HTMLElement>('.image-frame:not(.holding)')
      if (!image && !target.closest('.media-player, .feed-rail')) return
      if (image && image.scrollHeight > image.clientHeight + 1) return
      for (const selector of ['.audio-lyrics', '.audio-artwork']) {
        const area = target.closest<HTMLElement>(selector)
        if (area && area.scrollHeight > area.clientHeight + 1) return
      }
      // Keep native scrolling for enlarged images and long lyrics. Otherwise
      // suppress native scroll snapping so the feed advances exactly once.
      event.preventDefault()
      if (image && image.scrollWidth > image.clientWidth + 1) {
        const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? image.clientWidth : 1
        image.scrollLeft += event.deltaY * unit
        return
      }
      const sign = Math.sign(event.deltaY)
      if (sign === direction && event.timeStamp - last < 220) return
      last = event.timeStamp
      direction = sign
      step(sign)
    }
    node.addEventListener('wheel', wheel, { passive: false })
    return () => node.removeEventListener('wheel', wheel)
  }, [enabled, surface])
}
