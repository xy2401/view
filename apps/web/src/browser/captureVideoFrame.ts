import { attachTransportStream } from '../sources/transportStream'

// Seek once, without starting playback. Release the decoder as soon as we have
// a reduced frame, including on timeout, failed CORS or cancellation.
export function captureVideoFrame(
  url: string,
  size: number,
  format: 'image/png' | 'image/webp',
  signal?: AbortSignal,
  transportStream = false,
) {
  return new Promise<{ image: string; duration?: number } | null>((resolve) => {
    if (signal?.aborted) return resolve(null)
    const video = document.createElement('video')
    let detach: (() => void) | undefined
    const cancel = () => finish(null)
    const timeout = window.setTimeout(cancel, 10000)
    function finish(result: string | null) {
      window.clearTimeout(timeout)
      signal?.removeEventListener('abort', cancel)
      video.onloadedmetadata = video.onloadeddata = video.onseeked = video.onerror = null
      const duration = Number.isFinite(video.duration) && video.duration > 0 ? video.duration : undefined
      if (detach) detach()
      else {
        video.removeAttribute('src')
        video.load()
      }
      resolve(result ? { image: result, duration } : null)
    }
    function draw() {
      const { videoWidth: w, videoHeight: h } = video
      if (!w || !h) return cancel()
      try {
        const canvas = document.createElement('canvas')
        const scale = Math.min(1, size / Math.max(w, h))
        canvas.width = Math.max(1, Math.round(w * scale))
        canvas.height = Math.max(1, Math.round(h * scale))
        canvas
          .getContext('2d', { alpha: false })!
          .drawImage(video, 0, 0, canvas.width, canvas.height)
        finish(canvas.toDataURL(format, 0.8))
      } catch {
        cancel()
      }
    }
    signal?.addEventListener('abort', cancel, { once: true })
    video.muted = true
    video.playsInline = true
    video.crossOrigin = 'anonymous'
    video.preload = 'auto'
    video.onloadedmetadata = () => {
      if (!transportStream && Number.isFinite(video.duration) && video.duration > 0.1) {
        video.onseeked = draw
        video.currentTime = Math.min(video.duration * 0.1, 3)
      } else if (video.readyState >= 2) draw()
      else video.onloadeddata = draw
    }
    video.onerror = cancel
    if (transportStream) detach = attachTransportStream(video, url, cancel)
    else video.src = url
  })
}
