import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Grid2X2, Maximize, RotateCw, ZoomIn, ZoomOut } from 'lucide-react'

export function ImagePreview({
  fullscreen,
  url,
  name,
  checked,
  onCheckerboard,
  crossOrigin,
  onError,
}: {
  fullscreen: boolean
  url: string
  name: string
  checked: boolean
  onCheckerboard: (value: boolean) => void
  crossOrigin?: 'anonymous'
  onError: () => void
}) {
  const frame = useRef<HTMLDivElement>(null)
  const drag = useRef<[number, number] | null>(null)
  const [size, setSize] = useState<[number, number]>([0, 0])
  const [viewport, setViewport] = useState([0, 0])
  const [rotation, setRotation] = useState(0)
  // Enter fullscreen fitted to the display and keep the pane's zoom for the return trip.
  const paneZoom = useState<number | null>(null)
  const screenZoom = useState<number | null>(null)
  const [zoom, setZoom] = fullscreen ? screenZoom : paneZoom
  const anchor = useRef<{ x: number; y: number; u: number; v: number } | null>(null)
  useEffect(() => {
    const node = frame.current!
    const observer = new ResizeObserver(() => setViewport([node.clientWidth, node.clientHeight]))
    observer.observe(node)
    return () => observer.disconnect()
  }, [])
  const [w, h] = rotation % 180 ? [size[1], size[0]] : size
  const fit = w && h ? Math.min(viewport[0] / w, viewport[1] / h) : 1
  const scale = zoom ?? (fullscreen ? fit : Math.min(1, fit))
  function change(factor: number, clientX?: number, clientY?: number) {
    const node = frame.current!
    const rect = node.getBoundingClientRect()
    const canvas = node.firstElementChild!.getBoundingClientRect()
    const x = clientX ?? rect.left + node.clientWidth / 2
    const y = clientY ?? rect.top + node.clientHeight / 2
    if (!canvas.width || !canvas.height) return
    anchor.current = {
      x,
      y,
      u: (x - canvas.left) / canvas.width,
      v: (y - canvas.top) / canvas.height,
    }
    setZoom((previous) => Math.min(8, Math.max(1 / (w || 100), (previous ?? scale) * factor)))
  }
  useLayoutEffect(() => {
    const node = frame.current!
    const point = anchor.current
    if (!point) return
    anchor.current = null
    const rect = node.firstElementChild!.getBoundingClientRect()
    node.scrollBy(
      rect.left + point.u * rect.width - point.x,
      rect.top + point.v * rect.height - point.y,
    )
  }, [scale])
  useEffect(() => {
    const node = frame.current!
    function wheel(event: WheelEvent) {
      if (!(event.ctrlKey || event.metaKey || event.altKey) || !event.deltaY) return
      event.preventDefault()
      change(event.deltaY < 0 ? 1.125 : 1 / 1.125, event.clientX, event.clientY)
    }
    node.addEventListener('wheel', wheel, { passive: false })
    return () => node.removeEventListener('wheel', wheel)
  })
  return (
    <>
      <div className="media-tools" role="toolbar" aria-label="图片工具">
        <button className="icon-btn" title="缩小" aria-label="缩小" onClick={() => change(0.8)}>
          <ZoomOut />
        </button>
        <button
          className="text-btn"
          title="原始尺寸"
          aria-label="原始尺寸"
          onClick={() => setZoom(1)}
        >
          {Math.round(scale * 100)}%
        </button>
        <button className="icon-btn" title="放大" aria-label="放大" onClick={() => change(1.25)}>
          <ZoomIn />
        </button>
        <button
          className="icon-btn"
          title="适应窗口"
          aria-label="适应窗口"
          aria-pressed={zoom === null}
          onClick={() => setZoom(null)}
        >
          <Maximize />
        </button>
        <button
          className="icon-btn"
          title="旋转 90°"
          aria-label="旋转 90°"
          onClick={() => setRotation((rotation + 90) % 360)}
        >
          <RotateCw />
        </button>
        <button
          className="icon-btn"
          title="透明背景棋盘格"
          aria-label="透明背景棋盘格"
          aria-pressed={checked}
          onClick={() => onCheckerboard(!checked)}
        >
          <Grid2X2 />
        </button>
        {!!w && (
          <small>
            {size[0]} × {size[1]}
          </small>
        )}
      </div>
      <div
        className="image-frame"
        ref={frame}
        onPointerDown={(e) => {
          const node = e.currentTarget
          if (
            e.pointerType !== 'mouse' ||
            e.button !== 0 ||
            (node.scrollWidth <= node.clientWidth && node.scrollHeight <= node.clientHeight)
          )
            return
          drag.current = [e.clientX + node.scrollLeft, e.clientY + node.scrollTop]
          node.setPointerCapture(e.pointerId)
        }}
        onPointerMove={(e) => {
          if (drag.current && e.currentTarget.hasPointerCapture(e.pointerId))
            e.currentTarget.scrollTo(drag.current[0] - e.clientX, drag.current[1] - e.clientY)
        }}
        onLostPointerCapture={() => {
          drag.current = null
        }}
      >
        <div
          className={'image-canvas' + (checked ? ' checkerboard' : '')}
          style={{ width: w * scale, height: h * scale }}
        >
          <img
            src={url}
            alt={name}
            crossOrigin={crossOrigin}
            draggable={false}
            style={{
              width: size[0] * scale,
              height: size[1] * scale,
              transform: 'translate(-50%, -50%) rotate(' + rotation + 'deg)',
            }}
            onLoad={(e) => setSize([e.currentTarget.naturalWidth, e.currentTarget.naturalHeight])}
            onError={onError}
          />
        </div>
      </div>
    </>
  )
}
