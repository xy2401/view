import { findContentBounds, fullPage, scanEdge, type Bounds } from './contentBounds'

const measured = new WeakMap<HTMLImageElement, Bounds>()

// Analyse a small, white-backed copy. Keep the decoded image for display at
// every zoom level. When a remote source disallows canvas reads, show it whole.
export function imageBounds(image: HTMLImageElement, crop: boolean): Bounds {
  const { naturalWidth, naturalHeight } = image
  if (!crop || !naturalWidth || !naturalHeight) return fullPage
  const cached = measured.get(image)
  if (cached) return cached

  const canvas = document.createElement('canvas')
  let bounds = fullPage
  try {
    const scale = Math.min(1, scanEdge / Math.max(naturalWidth, naturalHeight))
    const width = canvas.width = Math.max(1, Math.round(naturalWidth * scale))
    const height = canvas.height = Math.max(1, Math.round(naturalHeight * scale))
    const ctx = canvas.getContext('2d')!
    ctx.fillStyle = 'white'
    ctx.fillRect(0, 0, width, height)
    ctx.drawImage(image, 0, 0, width, height)
    bounds = findContentBounds(ctx.getImageData(0, 0, width, height).data, width, height) ?? fullPage
  } catch {
    // A tainted canvas cannot be sampled.
  } finally {
    canvas.width = canvas.height = 0
  }
  measured.set(image, bounds)
  return bounds
}

// Interpolation can sample the white pixels just outside a cropped illustration.
// Extend the image slightly under the clip on trimmed sides only, leaving the
// measured page size, its aspect ratio and the requested inter-page gap intact.
function axis(span: number, start: number, end: number, pixels: number) {
  const fraction = end - start
  const bleed = Math.min(span * 0.005, Math.max(1, span / fraction / pixels / 2))
  const leading = start > 0 ? bleed : 0
  const size = (span + leading + (end < 1 ? bleed : 0)) / fraction
  return { size, offset: leading + start * size }
}

export function placeImage(image: HTMLImageElement, bounds: Bounds, width: number, height: number,
  rotation = 0, x = 0) {
  const horizontal = axis(rotation % 180 ? height : width, bounds.left, bounds.right, image.naturalWidth)
  const vertical = axis(rotation % 180 ? width : height, bounds.top, bounds.bottom, image.naturalHeight)
  // Rotate about the visible top-left corner. Adjacent pages then share one
  // layout boundary instead of independently rounded center translations.
  const left = x + (rotation === 90 || rotation === 180 ? width : 0)
  const top = rotation >= 180 ? height : 0
  Object.assign(image.style, {
    width: horizontal.size + 'px',
    height: vertical.size + 'px',
    left: left - horizontal.offset + 'px',
    top: top - vertical.offset + 'px',
    transformOrigin: horizontal.offset + 'px ' + vertical.offset + 'px',
    transform: rotation ? 'rotate(' + rotation + 'deg)' : '',
  })
}
