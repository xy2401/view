import { useEffect, useEffectEvent, useLayoutEffect, useRef, useState, type RefObject } from 'react'
import { Ellipsis, Grid2X2, Maximize, RotateCw, ZoomIn, ZoomOut } from 'lucide-react'

import type { Entry } from '../sources'
import { cachedPhoto, photoKey, requestPhoto, type Photo } from './photoCache'
import type { Command } from '../settings/browsing'
import { useViewerSetting } from './useViewerSetting'
import { imageBounds, placeImage } from './imageCrop'
import { fullPage, type Bounds } from './contentBounds'

export type PhotoFrame = {
  nodes: HTMLElement[]
  display?: {
    width: number
    height: number
    left: number
    top: number
    checked: boolean
  }
}

export function PhotoPlaceholder({
  previous,
  entry,
}: {
  previous: PhotoFrame | null
  entry: Entry
}) {
  const host = useRef<HTMLDivElement>(null)
  const [display, setDisplay] = useState(previous?.display)
  useLayoutEffect(() => {
    // The outgoing canvas records its last geometry during unmount.
    if (previous?.display !== display) {
      setDisplay(previous?.display)
      return
    }
    if (previous && host.current) {
      host.current.replaceChildren(...previous.nodes)
      if (display) host.current.parentElement?.scrollTo(display.left, display.top)
    }
  }, [previous, display])
  if (display)
    return (
      <div className="image-frame holding" aria-hidden="true">
        <div
          ref={host}
          className={'image-canvas' + (display.checked ? ' checkerboard' : '')}
          style={{ width: display.width, height: display.height }}
        />
      </div>
    )
  return (
    <div aria-hidden="true" className="photo-hold" ref={host}>
      {!previous && entry.thumbnailUrl && <img src={entry.thumbnailUrl} alt="" />}
    </div>
  )
}

export type ImageCommand = Command | 'zoomIn' | 'zoomOut'
type Zoom = 'auto' | 'fit' | number

function readZoom(value: unknown, fallback: Zoom): Zoom {
  if (value === 'fit' || (typeof value === 'number' && value > 0 && value <= 8)) return value
  return fallback
}

export type ImageToolState = {
  percent: number
  mode: 'fit' | 'actual' | 'custom'
  resolution?: string
  upgradeFailed?: boolean
}

interface ImageToolProps {
  state: ImageToolState
  coverAction: React.ReactNode
  commands: RefObject<((cmd: ImageCommand) => void) | null>
  slideshow?: React.ReactNode
  checked: boolean
  onCheckerboard: (value: boolean) => void
}

export function ImageToolbar({ children, ...tools }: ImageToolProps & { children?: React.ReactNode }) {
  return (
    <div className="media-tools image-tools" role="toolbar" aria-label="图片工具">
      <ImageTools {...tools} />
      {tools.state.resolution && <small>{tools.state.resolution}</small>}
      {children}
    </div>
  )
}

// Keep the zoom and page controls on one line in a narrow split pane.
// At normal widths the same actions remain directly on the toolbar.
function ImageActions({ children }: { children: React.ReactNode }) {
  const [open, setOpen] = useState(false)
  const toggle = useRef<HTMLButtonElement>(null)
  function close() {
    if (!open) return
    setOpen(false)
    toggle.current?.focus({ preventScroll: true })
  }
  return (
    <div className="image-actions"
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) setOpen(false)
      }}
      onKeyDown={(event) => {
        if (open && event.key === 'Escape') {
          event.preventDefault()
          event.stopPropagation()
          close()
        }
      }}>
      <button ref={toggle} className="icon-btn image-more" aria-label="更多图片工具" title="更多图片工具"
        aria-expanded={open} onClick={() => setOpen(!open)}>
        <Ellipsis />
      </button>
      <div className="image-actions-list" onClick={(event) => {
        if (!(event.target as Element).closest('.slideshow-interval')) close()
      }}>{children}</div>
    </div>
  )
}

export function ImageTools({
  state,
  commands,
  checked,
  onCheckerboard,
  slideshow,
  coverAction,
}: ImageToolProps) {
  const fitted = state.mode === 'fit'
  const actual = state.mode === 'actual'
  return (
    <>
      <button
        className="icon-btn"
        title="缩小"
        aria-label="缩小"
        onClick={() => commands.current?.('zoomOut')}
      >
        <ZoomOut />
      </button>
      <button
        className="text-btn"
        title={actual ? '切换到适应窗口' : '原始尺寸（100%）'}
        aria-label="原始尺寸"
        aria-pressed={actual}
        onClick={() => commands.current?.(actual ? 'fit' : 'actual')}
      >
        <bdi className="count-percent">{state.percent}%</bdi>
      </button>
      <button
        className="icon-btn"
        title="放大"
        aria-label="放大"
        onClick={() => commands.current?.('zoomIn')}
      >
        <ZoomIn />
      </button>
      <ImageActions>
        <button
          className="icon-btn"
          title={fitted ? '切换到原始尺寸（100%）' : '适应窗口'}
          aria-label="适应窗口"
          aria-pressed={fitted}
          onClick={() => commands.current?.(fitted ? 'actual' : 'fit')}
        >
          <Maximize />
        </button>
        <button className="icon-btn" title="旋转 90°" aria-label="旋转 90°"
          onClick={() => commands.current?.('rotate')}>
          <RotateCw />
        </button>
        <button className="icon-btn" title="透明背景棋盘格" aria-label="透明背景棋盘格"
          aria-pressed={checked} onClick={() => onCheckerboard(!checked)}>
          <Grid2X2 />
        </button>
        {slideshow}
        {coverAction}
      </ImageActions>
      {state.upgradeFailed && <span role="status">原图加载失败，保留预览</span>}
    </>
  )
}

type PageState = {
  key?: string
  photo?: Photo
  failed?: boolean
  upgradeFailed?: boolean
}

function usePagePhoto(entry?: Entry, crossOrigin?: 'anonymous') {
  const key = entry && photoKey(entry)
  const initial = () => ({ key, photo: entry && cachedPhoto(entry) })
  const [state, setState] = useState<PageState>(initial)
  if (state.key !== key) setState(initial())
  useLayoutEffect(() => {
    if (!entry || state.photo || state.failed) return
    let active = true
    void requestPhoto(entry, false, crossOrigin)
      .then((photo) => {
        if (active) setState({ key, photo })
      })
      .catch(() => {
        if (active) setState({ key, failed: true })
      })
    return () => {
      active = false
    }
  }, [entry, key, crossOrigin, state])
  return { entry, crossOrigin, state, setState }
}

function useOriginal(
  { entry, crossOrigin, state, setState }: ReturnType<typeof usePagePhoto>,
  scale: number,
) {
  useEffect(() => {
    const { photo, upgradeFailed, key } = state
    if (!entry || !photo?.reduced || upgradeFailed || !scale) return
    const density = Math.max(1, devicePixelRatio)
    if (scale !== 1 && scale * density * photo.width <= photo.node.naturalWidth * 1.02) return
    let active = true
    void requestPhoto(entry, false, crossOrigin, true)
      .then((next) => {
        if (active) setState({ key, photo: next })
      })
      .catch(() => {
        if (active) setState({ ...state, upgradeFailed: true })
      })
    return () => {
      active = false
    }
  }, [state, scale, entry, crossOrigin, setState])
}

function pageSize(photo: Photo | undefined, bounds: Bounds, rotation: number) {
  const width = (photo?.width ?? 0) * (bounds.right - bounds.left)
  const height = (photo?.height ?? 0) * (bounds.bottom - bounds.top)
  return rotation % 180 ? [height, width] : [width, height]
}

function mountPhoto(photo: Photo, name: string, bounds: Bounds) {
  const img = photo.node
  img.alt = name
  if (bounds === fullPage) return img
  const clip = document.createElement('div')
  clip.className = 'photo-crop'
  clip.append(img)
  return clip
}

function placePhoto(photo: Photo, bounds: Bounds, rotation: number, x: number, width: number, height: number) {
  if (bounds !== fullPage) {
    const clip = photo.node.parentElement!
    clip.style.left = x + 'px'
    clip.style.width = width + 'px'
    x = 0
  }
  placeImage(photo.node, bounds, width, height, rotation, x)
}

export function ImagePreview({
  fullscreen,
  onToolsChange,
  entry,
  companion,
  spread,
  previous,
  commands,
  ready,
  checked,
  crossOrigin,
  onError,
}: {
  fullscreen: boolean
  checked: boolean
  commands: ImageToolProps['commands']
  onToolsChange: (state: ImageToolState) => void
  entry: Entry
  companion?: Entry
  spread?: { gap: number; crop: boolean; companionFirst?: boolean }
  previous: PhotoFrame | null
  ready: (photo: PhotoFrame, size: Pick<Photo, 'width' | 'height'>) => void
  crossOrigin?: 'anonymous'
  onError: () => void
}) {
  const frame = useRef<HTMLDivElement>(null)
  const touches = useRef(new Map<number, { x: number; y: number }>())
  const drag = useRef<[number, number] | null>(null)
  const left = usePagePhoto(entry, crossOrigin)
  const right = usePagePhoto(companion, crossOrigin)
  const photo = left.state.photo
  const other = right.state.photo
  const companionFirst = !!spread?.companionFirst
  const bounds = photo ? imageBounds(photo.node, !!spread?.crop) : fullPage
  const facingBounds = other ? imageBounds(other.node, !!spread?.crop) : fullPage
  const host = useRef<HTMLDivElement>(null)
  const failed = useEffectEvent(onError)
  const shown = useEffectEvent(ready)
  // Keep the outgoing spread until both new pages have decoded. Toggling the
  // book button on an already visible page should never clear that page.
  const visible =
    !!photo && (!companion || !!other || !!right.state.failed || previous?.nodes.some((node) => node.contains(photo.node)))
  useLayoutEffect(() => {
    if (left.state.failed) failed()
  }, [left.state.failed])
  const [viewport, setViewport] = useState([0, 0])
  const [rotation, setRotation] = useViewerSetting<number>('image', 'rotation', (n) =>
    n === 90 || n === 180 || n === 270 ? n : 0,
  )
  // Save the user's zoom mode, not the computed size of a fitted photo.
  const paneZoom = useViewerSetting('image', 'paneZoom', (z) => readZoom(z, 'auto'), 150)
  const screenZoom = useViewerSetting('image', 'screenZoom', (z) => readZoom(z, 'fit'), 150)
  const [zoom, setZoom] = fullscreen ? screenZoom : paneZoom
  const anchor = useRef<{ x: number; y: number; u: number; v: number } | null>(null)
  useLayoutEffect(() => {
    const node = frame.current
    if (!node || !visible) return
    // Split panes can be fractional CSS pixels wide. Rounding up via clientWidth
    // can create scrollbars even in fit mode on high-DPI screens.
    const measure = () => {
      const { width, height } = node.getBoundingClientRect()
      setViewport((size) => (size[0] === width && size[1] === height ? size : [width, height]))
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(node)
    return () => observer.disconnect()
  }, [visible])
  // Match the height of each scan after rotation, keeping the original aspect ratios.
  const [w, h] = pageSize(photo, bounds, rotation)
  const [otherWidth, otherHeight] = pageSize(other, facingBounds, rotation)
  const ratio = otherHeight ? h / otherHeight : 0
  const facingWidth = otherWidth * ratio
  const gap = other ? spread?.gap ?? 0 : 0
  const fit = w && h ? Math.min((viewport[0] - gap) / (w + facingWidth), viewport[1] / h) : 1
  // Leave small images at native size on opening. An explicit fit can enlarge them.
  const fitted = zoom === 'fit' || (zoom === 'auto' && fit <= 1)
  const minimumZoom = 1 / (w || 100)
  const scale = typeof zoom === 'number' ? Math.max(minimumZoom, zoom) : fitted ? Math.max(0, fit) : 1
  const mode = fitted ? 'fit' : scale === 1 ? 'actual' : 'custom'
  useOriginal(left, scale)
  useOriginal(right, scale * ratio)
  const upgradeFailed = left.state.upgradeFailed || right.state.upgradeFailed
  useLayoutEffect(() => {
    if (!visible || !photo || !host.current) return
    const nodes = [mountPhoto(photo, entry.name, bounds)]
    if (other && companion) {
      nodes.push(mountPhoto(other, companion.name, facingBounds))
      if (companionFirst) nodes.reverse()
    }
    host.current.replaceChildren(...nodes)
    const current: PhotoFrame = { nodes }
    shown(current, photo)
    const node = frame.current!
    const canvas = host.current.parentElement!
    return () => {
      // Rounding a fractional spread size shifts the outgoing image while
      // the next page decodes, especially at non-integer display scales.
      const { width, height } = canvas.getBoundingClientRect()
      current.display = {
        width,
        height,
        left: node.scrollLeft,
        top: node.scrollTop,
        checked: canvas.classList.contains('checkerboard'),
      }
    }
  }, [visible, entry, photo, other, companion, bounds, facingBounds, companionFirst])
  useLayoutEffect(() => {
    if (!visible || !photo) return
    placePhoto(photo, bounds, rotation, companionFirst && other ? facingWidth * scale + gap : 0, w * scale, h * scale)
    if (other) placePhoto(other, facingBounds, rotation, companionFirst ? 0 : w * scale + gap, facingWidth * scale, h * scale)
  }, [visible, scale, photo, other, rotation, w, h, facingWidth, gap, bounds, facingBounds, companionFirst, entry, companion])
  useLayoutEffect(() => {
    if (!visible) return
    commands.current = (cmd) => {
      if (cmd === 'zoomOut') change(0.8)
      if (cmd === 'zoomIn') change(1.25)
      if (cmd === 'fit') setZoom('fit')
      if (cmd === 'actual') change('actual')
      if (cmd === 'rotate') setRotation((v) => (v + 90) % 360)
    }
    return () => {
      commands.current = null
    }
  }, [commands, visible, fullscreen, scale, w])
  function change(factor: number | 'actual', clientX?: number, clientY?: number, dx = 0, dy = 0) {
    if (factor === 'actual' && scale === 1) {
      setZoom(1)
      return
    }
    const node = frame.current!
    const rect = node.getBoundingClientRect()
    const canvas = node.firstElementChild!.getBoundingClientRect()
    const x = clientX ?? rect.left + node.clientWidth / 2
    const y = clientY ?? rect.top + node.clientHeight / 2
    if (!canvas.width || !canvas.height) return
    anchor.current = {
      x: x + dx,
      y: y + dy,
      u: (x - canvas.left) / canvas.width,
      v: (y - canvas.top) / canvas.height,
    }
    if (factor === 'actual') setZoom(1)
    else setZoom((previous) => {
      const current = typeof previous === 'number' ? Math.max(minimumZoom, previous) : scale
      return Math.min(8, Math.max(minimumZoom, current * factor))
    })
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
    const node = frame.current
    if (!node) return
    function wheel(event: WheelEvent) {
      if (!(event.ctrlKey || event.metaKey || event.altKey) || !event.deltaY) return
      event.preventDefault()
      change(event.deltaY < 0 ? 1.125 : 1 / 1.125, event.clientX, event.clientY)
    }
    node.addEventListener('wheel', wheel, { passive: false })
    return () => node.removeEventListener('wheel', wheel)
  })
  const percent = Math.round(scale * 100)
  useLayoutEffect(() => {
    if (visible && photo && scale)
      onToolsChange({ percent, mode, upgradeFailed, resolution: photo.width + ' × ' + photo.height })
  }, [visible, photo, scale, percent, mode, upgradeFailed, onToolsChange])
  if (!visible) return <PhotoPlaceholder previous={previous} entry={entry} />
  return (
    <div
      className="image-frame"
      ref={frame}
      onDoubleClick={(e) => {
        const rect = e.currentTarget.firstElementChild!.getBoundingClientRect()
        if (
          e.clientX < rect.left ||
          e.clientX > rect.right ||
          e.clientY < rect.top ||
          e.clientY > rect.bottom
        )
          return
        e.preventDefault()
        e.stopPropagation()
        if (typeof zoom === 'number') setZoom(fullscreen ? 'fit' : 'auto')
        else change(Math.max(2, 1 / scale), e.clientX, e.clientY)
      }}
      onMouseDown={(e) => {
        if (e.button === 1) {
          e.preventDefault()
          if (mode === 'actual') setZoom('fit')
          else change('actual')
        }
      }}
      onAuxClick={(e) => {
        if (e.button === 1) e.preventDefault()
      }}
      onPointerDown={(e) => {
        const node = e.currentTarget
        if (e.pointerType === 'touch') {
          touches.current.set(e.pointerId, { x: e.clientX, y: e.clientY })
          node.setPointerCapture(e.pointerId)
          return
        }
        if (
          e.button !== 0 ||
          (node.scrollWidth <= node.clientWidth && node.scrollHeight <= node.clientHeight)
        )
          return
        drag.current = [e.clientX + node.scrollLeft, e.clientY + node.scrollTop]
        node.setPointerCapture(e.pointerId)
      }}
      onPointerMove={(e) => {
        const points = touches.current
        const prev = points.get(e.pointerId)
        if (prev) {
          const dx = e.clientX - prev.x
          const dy = e.clientY - prev.y
          const other = [...points].find(([id]) => id !== e.pointerId)?.[1]
          if (other && points.size === 2) {
            const old = Math.hypot(other.x - prev.x, other.y - prev.y)
            const distance = Math.hypot(other.x - e.clientX, other.y - e.clientY)
            if (old > 2 && distance > 2)
              change(
                distance / old,
                (prev.x + other.x) / 2,
                (prev.y + other.y) / 2,
                dx / 2,
                dy / 2,
              )
          } else if (!other) e.currentTarget.scrollBy(-dx, -dy)
          points.set(e.pointerId, { x: e.clientX, y: e.clientY })
        } else if (drag.current && e.currentTarget.hasPointerCapture(e.pointerId))
          e.currentTarget.scrollTo(drag.current[0] - e.clientX, drag.current[1] - e.clientY)
      }}
      onLostPointerCapture={(e) => {
        touches.current.delete(e.pointerId)
        drag.current = null
      }}
    >
      <div
        className={'image-canvas' + (checked ? ' checkerboard' : '')}
        style={{ width: (w + facingWidth) * scale + gap, height: h * scale }}
      >
        <div ref={host} />
      </div>
      {right.state.failed && (
        <span className="speed-hint" role="status">
          {companionFirst ? '左页加载失败' : '右页加载失败'}
        </span>
      )}
    </div>
  )
}
