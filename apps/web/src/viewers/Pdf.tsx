import { useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from 'react'
import {
  BookOpen,
  ChevronLeft,
  ChevronRight,
  Minus,
  MoveHorizontal,
  Plus,
  RotateCw,
} from 'lucide-react'
import {
  getDocument,
  GlobalWorkerOptions,
  type PDFDocumentProxy,
  type RenderTask,
} from 'pdfjs-dist'
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url'
import type { ChangeBar, FullscreenBar, ViewerPreferences } from '../settings/preferences'
import { FullscreenControls } from './FullscreenButton'
import { PreviewError } from './PreviewError'
import { localPdfSource } from './localPdfRange'
import type { ReportDetails } from '../sources/fileDetails'
import { readProgress, saveProgress } from './progress'

GlobalWorkerOptions.workerSrc = workerUrl

const gutter = 4

type Props = {
  url: string
  onDetails?: ReportDetails
  progressKey: string
  fullscreen?: { preferences: Pick<ViewerPreferences, FullscreenBar>; onBarChange: ChangeBar }
}

function PageNumber({
  first,
  last,
  count,
  vertical,
  go,
}: {
  first: number
  last: number
  count: number
  vertical: boolean
  go: (page: number) => void
}) {
  const [editing, setEditing] = useState(false)
  const range = first === last ? String(first) : first + '–' + last
  const label = `第 ${range} / ${count} 页`
  // Reserve enough space for the widest spread, even on the cover or while editing.
  const style = vertical ? { width: `max(46px, ${String(count).length * 2 + 2}ch)` } : undefined
  if (editing)
    return (
      <input
        className="pdf-jump"
        style={style}
        aria-label="跳转到页码"
        inputMode="numeric"
        autoFocus
        defaultValue={first}
        onFocus={(e) => e.currentTarget.select()}
        onBlur={() => setEditing(false)}
        onKeyDown={(e) => {
          if (e.key !== 'Enter' && e.key !== 'Escape') return
          e.preventDefault()
          e.stopPropagation()
          const number = Number(e.currentTarget.value)
          if (e.key === 'Enter') {
            if (!Number.isInteger(number) || number < 1 || number > count) return
            go(number)
          }
          e.currentTarget.closest<HTMLElement>('.fullscreen-controls, .pdf-preview')?.focus()
          setEditing(false)
        }}
      />
    )
  return (
    <button
      className="pdf-number"
      style={style}
      aria-label={label}
      title="跳转到页码"
      onClick={() => setEditing(true)}
    >
      {vertical ? (
        <>
          <span className="pdf-range">{range}</span>
          <span className="pdf-total">共 {count} 页</span>
        </>
      ) : (
        label
      )}
    </button>
  )
}

export default function Pdf({ url, progressKey, fullscreen, onDetails }: Props) {
  const [doc, setDoc] = useState<PDFDocumentProxy | null>(null)
  const [page, setPage] = useState(1)
  const [error, setError] = useState('')
  const container = useRef<HTMLDivElement>(null)
  const sheets = useRef<HTMLDivElement>(null)
  const [{ width, height }, setSize] = useState({ width: 0, height: 0 })
  const [aspect, setAspect] = useState(1)
  const [rotation, setRotation] = useState(0)
  const [dual, setDual] = useState<boolean>()
  const [fitWidth, setFitWidth] = useState(false)
  const [screenZoom, setScreenZoom] = useState(1)
  const [paneZoom, setPaneZoom] = useState(1)
  const full = !!fullscreen
  const toolbar = fullscreen?.preferences.toolbar
  const zoom = full ? screenZoom : paneZoom
  const setZoom = full ? setScreenZoom : setPaneZoom
  const count = doc?.numPages ?? 0
  const ratio = rotation % 180 ? 1 / aspect : aspect
  const autoSpread = height > 0 && width >= 2 * height * ratio + gutter
  const spread = full && count > 1 && (dual ?? autoSpread)
  // A magazine opens with a single cover, then even/odd facing pages.
  const first = !spread ? page : count === 2 || page === 1 ? 1 : page - (page % 2)
  const last = spread && (first > 1 || count === 2) ? Math.min(first + 1, count) : first
  const byWidth = !full || fitWidth

  useLayoutEffect(() => {
    const node = container.current!
    const observer = new ResizeObserver(([{ contentRect }]) => {
      const { width, height } = contentRect
      setSize((old) => (old.width === width && old.height === height ? old : { width, height }))
    })
    observer.observe(node)
    return () => observer.disconnect()
  }, [])

  useEffect(() => {
    if (!full) {
      setScreenZoom(1)
      setFitWidth(false)
    }
  }, [full])

  useEffect(() => {
    if (doc) saveProgress(progressKey, page === 1 ? 0 : page)
  }, [page, doc, progressKey])

  useEffect(() => {
    const controller = new AbortController()
    let task: ReturnType<typeof getDocument> | undefined
    setDoc(null)
    setError('')
    setPage(1)
    function fail() {
      if (controller.signal.aborted) return
      setError('无法打开 PDF，文件可能已变化、损坏或受密码保护。')
      controller.abort()
      void task?.destroy()
    }
    async function load() {
      const source =
        new URL(url).protocol === 'view-file:'
          ? await localPdfSource(url, controller.signal, fail)
          : { url }
      if (controller.signal.aborted) return
      task = getDocument({ ...source, isEvalSupported: false, useWasm: false })
      const result = await task.promise
      if (controller.signal.aborted) return
      const saved = readProgress(progressKey)
      const initial = Number.isInteger(saved) && saved > 1 && saved <= result.numPages ? saved : 1
      const sheet = await result.getPage(initial)
      if (controller.signal.aborted) return
      const raw = sheet.getViewport({ scale: 1 })
      setAspect(raw.width / raw.height)
      setPage(initial)
      setDoc(result)
      if (onDetails) {
        const basic = { 页数: result.numPages }
        onDetails(basic)
        void result.getMetadata().then(({ info }) => {
          if (controller.signal.aborted) return
          const fields = info as Record<string, string>
          onDetails({
            ...basic, 'PDF 版本': fields.PDFFormatVersion, 标题: fields.Title,
            作者: fields.Author, 主题: fields.Subject, 生成程序: fields.Creator, PDF生成器: fields.Producer,
          })
        }).catch(() => {})
      }
    }
    void load().catch(fail)
    return () => {
      controller.abort()
      void task?.destroy()
    }
  }, [url, progressKey, onDetails])

  useEffect(() => {
    const viewer = container.current
    const row = sheets.current
    if (!doc || !viewer || !row || !width || !height) return
    const pages = first === last ? [first] : [first, last]
    let active = true
    const tasks: RenderTask[] = []
    const draw = async () => {
      const pdfPages = await Promise.all(pages.map((n) => doc.getPage(n)))
      if (!active) return
      const sizes = pdfPages.map((sheet) => {
        const angle = (sheet.rotate + rotation) % 360
        const raw = sheet.getViewport({ scale: 1, rotation: angle })
        return { sheet, angle, aspect: raw.width / raw.height, height: raw.height }
      })
      const available = width - (sizes.length - 1) * gutter
      const widthFit = available / sizes.reduce((sum, size) => sum + size.aspect, 0)
      const displayHeight = Math.max(1, (byWidth ? widthFit : Math.min(widthFit, height)) * zoom)
      const canvases = sizes.map(({ sheet, angle, aspect, height: original }, i) => {
        const displayWidth = displayHeight * aspect
        const density = Math.min(
          window.devicePixelRatio || 1,
          2,
          4096 / Math.max(displayWidth, displayHeight),
        )
        const viewport = sheet.getViewport({
          scale: (displayHeight * density) / original,
          rotation: angle,
        })
        const canvas = document.createElement('canvas')
        canvas.width = Math.ceil(viewport.width)
        canvas.height = Math.ceil(viewport.height)
        canvas.style.width = displayWidth + 'px'
        canvas.style.height = displayHeight + 'px'
        canvas.setAttribute('aria-label', '第 ' + pages[i] + ' 页')
        tasks.push(sheet.render({ canvas, viewport }))
        return canvas
      })
      // Swap the whole spread at once so a slower page never leaves a blank half.
      await Promise.all(tasks.map((task) => task.promise))
      if (!active) return
      row.replaceChildren(...canvases)
      viewer.scrollTo(0, 0)
    }
    void draw().catch(() => {
      if (active) setError('无法渲染这一页。')
    })
    return () => {
      active = false
      for (const task of tasks) task.cancel()
    }
  }, [doc, first, last, width, height, byWidth, zoom, rotation])

  function turn(delta: number) {
    if (delta < 0 && first > 1) setPage(Math.max(1, first - (spread ? 2 : 1)))
    if (delta > 0 && last < count) setPage(last + 1)
  }

  const keyDown = useEffectEvent((event: KeyboardEvent) => {
    if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey || event.isComposing)
      return
    if (event.target instanceof Element && event.target.closest('input, select, textarea, dialog'))
      return
    if (event.key === 'ArrowLeft' || event.key === 'PageUp') turn(-1)
    else if (event.key === 'ArrowRight' || event.key === 'PageDown') turn(1)
    else if (event.key === 'Home') setPage(1)
    else if (event.key === 'End') setPage(count)
    else return
    event.preventDefault()
  })
  const wheelTurn = useEffectEvent(turn)
  useEffect(() => {
    const node = container.current!
    const surface = node.closest<HTMLElement>('[data-fullscreen]')
    if (!full || !doc || !surface) return
    let lastWheel = -Infinity
    function wheel(e: WheelEvent) {
      if (e.ctrlKey || e.metaKey || !e.deltaY || node.scrollHeight > node.clientHeight + 1) return
      e.preventDefault()
      if (e.timeStamp - lastWheel > 240) wheelTurn(e.deltaY)
      lastWheel = e.timeStamp
    }
    // Focus may fall back to the document when a page button becomes disabled.
    function shortcut(event: KeyboardEvent) {
      if (document.fullscreenElement === surface) keyDown(event)
    }
    window.addEventListener('keydown', shortcut)
    node.addEventListener('wheel', wheel, { passive: false })
    return () => {
      window.removeEventListener('keydown', shortcut)
      node.removeEventListener('wheel', wheel)
    }
  }, [full, doc])

  const tools = doc && !error && (
    <>
      <button
        className="icon-btn"
        aria-label="上一页"
        title="上一页"
        disabled={first <= 1}
        onClick={() => turn(-1)}
      >
        <ChevronLeft />
      </button>
      <PageNumber
        first={first}
        last={last}
        count={count}
        vertical={toolbar === 'left' || toolbar === 'right'}
        go={setPage}
      />
      <button
        className="icon-btn"
        aria-label="下一页"
        title="下一页"
        disabled={last >= count}
        onClick={() => turn(1)}
      >
        <ChevronRight />
      </button>
      {full && count > 1 && (
        <button
          className="icon-btn"
          aria-label="双页阅读"
          title={spread ? '切换为单页阅读' : '切换为双页阅读'}
          aria-pressed={spread}
          onClick={() => {
            setDual(!spread)
            setFitWidth(false)
            setZoom(1)
          }}
        >
          <BookOpen />
        </button>
      )}
      <button
        className="icon-btn"
        aria-label="缩小 PDF"
        title="缩小"
        disabled={zoom <= 0.5}
        onClick={() => setZoom(zoom - 0.25)}
      >
        <Minus />
      </button>
      <button
        className="text-btn"
        title={full ? '适应整页' : '适应宽度'}
        onClick={() => {
          setZoom(1)
          setFitWidth(false)
        }}
      >
        {full && zoom === 1 ? (byWidth ? '页宽' : '整页') : zoom * 100 + '%'}
      </button>
      <button
        className="icon-btn"
        aria-label="放大 PDF"
        title="放大"
        disabled={zoom >= 3}
        onClick={() => setZoom(zoom + 0.25)}
      >
        <Plus />
      </button>
      {full && (
        <button
          className="icon-btn"
          aria-label="适应宽度"
          aria-pressed={fitWidth}
          title="适应宽度"
          onClick={() => {
            setFitWidth(!fitWidth)
            setZoom(1)
          }}
        >
          <MoveHorizontal />
        </button>
      )}
      <button
        className="icon-btn"
        aria-label="旋转 PDF"
        title="顺时针旋转 90°"
        onClick={() => setRotation((rotation + 90) % 360)}
      >
        <RotateCw />
      </button>
    </>
  )
  return (
    <section className="pdf-preview" tabIndex={-1}>
      {fullscreen ? (
        <FullscreenControls scope="preview" {...fullscreen}>
          {tools}
        </FullscreenControls>
      ) : (
        tools && <div className="pdf-pagination">{tools}</div>
      )}
      {error ? (
        <PreviewError>{error}</PreviewError>
      ) : (
        !doc && (
          <p className="stage-message" role="status">
            正在读取 PDF…
          </p>
        )
      )}
      <div
        ref={container}
        className="pdf-page"
        data-fitted={(!byWidth && zoom <= 1) || undefined}
        hidden={!doc || !!error}
      >
        <div className="pdf-spread" ref={sheets} style={{ gap: gutter }} />
      </div>
    </section>
  )
}
