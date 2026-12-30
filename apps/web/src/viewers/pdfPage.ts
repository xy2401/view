import type { PDFPageProxy } from 'pdfjs-dist'
import { findContentBounds, fullPage, scanEdge, type Bounds } from './contentBounds'

const margins = new WeakMap<PDFPageProxy, Bounds>()

export type MeasuredPage = { sheet: PDFPageProxy; bounds?: Bounds }

// Measure in the PDF's original orientation. Retain only four coordinates
// with the page, so zooming, turning back and rotating don't require rescans.
export async function measurePage(sheet: PDFPageProxy, crop: boolean, signal: AbortSignal): Promise<MeasuredPage> {
  signal.throwIfAborted()
  if (!crop) return { sheet }
  const saved = margins.get(sheet)
  if (saved) return { sheet, bounds: saved }

  const canvas = document.createElement('canvas')
  try {
    const page = pageGeometry({ sheet }, 0)
    const scale = scanEdge / Math.max(page.width, page.height)
    canvas.width = Math.max(1, Math.round(page.width * scale))
    canvas.height = Math.max(1, Math.round(page.height * scale))
    const task = renderPage(canvas, page)
    const cancel = () => task.cancel()
    signal.addEventListener('abort', cancel, { once: true })
    try {
      await task.promise
    } finally {
      signal.removeEventListener('abort', cancel)
    }
    signal.throwIfAborted()
    const { width, height } = canvas
    const pixels = canvas.getContext('2d')!.getImageData(0, 0, width, height)
    const bounds = findContentBounds(pixels.data, width, height) ?? fullPage
    margins.set(sheet, bounds)
    return { sheet, bounds }
  } catch {
    signal.throwIfAborted()
    // Cropping is optional. A failed measurement must not prevent reading.
    return { sheet, bounds: fullPage }
  } finally {
    canvas.width = canvas.height = 0
  }
}

export function pageGeometry({ sheet, bounds = fullPage }: MeasuredPage, rotation: number) {
  const viewport = sheet.getViewport({ scale: 1, rotation: (sheet.rotate + rotation) % 360 })
  let { left, top, right, bottom } = bounds
  for (let angle = 0; angle < rotation; angle += 90) {
    [left, top, right, bottom] = [1 - bottom, left, 1 - top, right]
  }
  const width = viewport.width * (right - left)
  const height = viewport.height * (bottom - top)
  return { sheet, viewport, x: left * viewport.width, y: top * viewport.height, width, height, aspect: width / height }
}

// Render directly from PDF vectors into the exact integer pixel bounds. A
// fractional unpainted strip at the edge would show as a seam at zero gap.
export function renderPage(canvas: HTMLCanvasElement, page: ReturnType<typeof pageGeometry>) {
  const sx = canvas.width / page.width
  const sy = canvas.height / page.height
  return page.sheet.render({
    canvas, viewport: page.viewport,
    transform: [sx, 0, 0, sy, -page.x * sx, -page.y * sy],
  })
}
