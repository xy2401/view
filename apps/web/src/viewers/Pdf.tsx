import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import {
  BookOpen,
  ChevronDown,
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
import type { BarPositions, ChangeBar } from '../settings/preferences'
import { FullscreenControls } from './FullscreenButton'
import { PreviewError } from './PreviewError'
import { localPdfSource } from './localPdfRange'
import type { ReportDetails } from '../sources/fileDetails'
import { readProgress, saveProgress, type PageLayout } from './progress'
import { readPdfPreferences } from './readerPreferences'
import { useAppliedViewerSettings } from './useViewerSetting'
import { saveViewerSettings } from './viewerSettings'
import { facingPages, minSpreadWidth, showPair } from './readingLayout'
import { measurePage, pageGeometry, renderPage, type MeasuredPage } from './pdfPage'
import { LayoutSelect, useReaderNavigation } from './ReadingControls'
import { PageCount } from './PageCount'
import { useSoundTurn } from './useSoundTurn'

GlobalWorkerOptions.workerSrc = workerUrl

type Props = {
  url: string
  onDetails?: ReportDetails
  progressKey: string
  fullscreen?: { preferences: BarPositions; onBarChange: ChangeBar }
}

function PageNumber({
  first,
  last,
  count,
  vertical,
  reserveRange,
  go,
}: {
  first: number
  last: number
  count: number
  vertical: boolean
  reserveRange: boolean
  go: (page: number) => void
}) {
  const [editingWidth, setEditingWidth] = useState<number>()
  const range = first === last ? String(first) : first + '–' + last
  const label = `第 ${range} / ${count} 页`
  // The vertical toolbar stacks the range and total on separate lines.
  const digits = Math.max(3, String(count).length)
  const verticalWidth = digits === 3 ? 52 : `calc(${digits * 2 + 1}ch + 6px)`
  if (editingWidth !== undefined)
    return (
      <input
        className="pdf-jump"
        style={{ width: editingWidth }}
        aria-label="跳转到页码"
        inputMode="numeric"
        autoFocus
        defaultValue={first}
        onFocus={(e) => e.currentTarget.select()}
        onBlur={() => setEditingWidth(undefined)}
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
          setEditingWidth(undefined)
        }}
      />
    )
  return (
    <button
      className="pdf-number"
      style={vertical ? { width: verticalWidth } : undefined}
      aria-label={label}
      title="跳转到页码"
      onClick={(event) => setEditingWidth(event.currentTarget.getBoundingClientRect().width)}
    >
      {vertical ? (
        <>
          <span className="pdf-range">{range}</span>
          <span className="pdf-total">共 {count} 页</span>
        </>
      ) : (
        <PageCount
          first={first}
          last={last}
          total={count}
          prefix={<span className="pdf-unit">第 </span>}
          suffix={<span className="pdf-unit"> 页</span>}
          reserveRange={reserveRange}
        />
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
  const [savedPage] = useState(() => readProgress(progressKey))
  const [settings, setSettings] = useState(readPdfPreferences)
  useAppliedViewerSettings('pdf', () => setSettings(readPdfPreferences()))
  const { rotation, layout: choice, fit, gap, cover, crop } = settings
  const [pair, setPair] = useState<MeasuredPage[]>([])
  const drawnPage = useRef(0)
  const full = !!fullscreen
  const toolbar = fullscreen?.preferences.toolbar
  const zoom = full ? settings.screenZoom : settings.paneZoom
  const count = doc?.numPages ?? 0
  const roomForSpread = width >= minSpreadWidth(gap)
  const candidates = choice === 'single' || !roomForSpread ? [page] : facingPages(page, count, cover)
  const ready = pair.length === candidates.length && pair.every((p, i) =>
    p.sheet.pageNumber === candidates[i] && (p.bounds !== undefined) === crop)
  const pages = useMemo(() => pair.map((p) => pageGeometry(p, rotation)), [pair, rotation])
  const spread = ready && showPair(choice, { width, height }, pages.map((p) => p.aspect), gap)
  const first = spread ? candidates[0] : page
  const last = spread ? candidates[1] : page
  const byWidth = fit ? fit === 'width' : !full

  function changeSettings(change: Partial<typeof settings>) {
    setSettings((previous) => ({ ...previous, ...change }))
    saveViewerSettings('pdf', change)
  }
  function setZoom(value: number) {
    changeSettings(full ? { screenZoom: value } : { paneZoom: value })
  }
  function chooseLayout(mode: PageLayout) {
    changeSettings({ layout: mode, paneZoom: 1, screenZoom: 1 })
  }
  function chooseFit(next: 'page' | 'width') {
    changeSettings({ fit: next, paneZoom: 1, screenZoom: 1 })
  }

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
    if (doc) saveProgress(progressKey, page === 1 ? 0 : page)
  }, [page, doc, progressKey])

  useEffect(() => {
    const controller = new AbortController()
    let task: ReturnType<typeof getDocument> | undefined
    setDoc(null)
    setError('')
    setPair([])
    drawnPage.current = 0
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
      setPage(Number.isInteger(savedPage) && savedPage > 1 && savedPage <= result.numPages ? savedPage : 1)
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
  }, [url, savedPage, onDetails])

  // Measure only the target pair. Never infer the rest of the document
  // from the orientation of the cover, or from the previous spread.
  const [left, right] = candidates
  useEffect(() => {
    if (!doc) return
    const controller = new AbortController()
    const { signal } = controller
    const numbers = right ? [left, right] : [left]
    void Promise.all(numbers.map(async (n) => measurePage(await doc.getPage(n), crop, signal))).then((result) => {
      if (!signal.aborted) setPair(result)
    }).catch(() => {
      if (!signal.aborted) setError('无法读取这一页。')
    })
    return () => controller.abort()
  }, [doc, left, right, crop])

  useEffect(() => {
    const viewer = container.current
    const row = sheets.current
    if (!doc || !viewer || !row || !width || !height || !ready) return
    let active = true
    const tasks: RenderTask[] = []
    const draw = async () => {
      const sizes = pages.filter(({ sheet }) => sheet.pageNumber >= first && sheet.pageNumber <= last)
      const available = width - (sizes.length - 1) * gap
      const widthFit = available / sizes.reduce((sum, size) => sum + size.aspect, 0)
      const displayHeight = Math.max(1, (byWidth ? widthFit : Math.min(widthFit, height)) * zoom)
      const canvases = sizes.map((size) => {
        const displayWidth = displayHeight * size.aspect
        const density = Math.min(
          window.devicePixelRatio || 1,
          2,
          4096 / Math.max(displayWidth, displayHeight),
        )
        const canvas = document.createElement('canvas')
        canvas.width = Math.ceil(displayWidth * density)
        canvas.height = Math.ceil(displayHeight * density)
        canvas.style.width = displayWidth + 'px'
        canvas.style.height = displayHeight + 'px'
        canvas.setAttribute('aria-label', '第 ' + size.sheet.pageNumber + ' 页')
        tasks.push(renderPage(canvas, size))
        return canvas
      })
      // Swap the whole spread at once so a slower page never leaves a blank half.
      await Promise.all(tasks.map((task) => task.promise))
      if (!active) return
      const same = drawnPage.current === page
      const x = same ? viewer.scrollLeft / Math.max(1, viewer.scrollWidth - viewer.clientWidth) : 0
      const y = same ? viewer.scrollTop / Math.max(1, viewer.scrollHeight - viewer.clientHeight) : 0
      row.replaceChildren(...canvases)
      viewer.scrollTo(x * (viewer.scrollWidth - viewer.clientWidth), y * (viewer.scrollHeight - viewer.clientHeight))
      drawnPage.current = page
    }
    void draw().catch(() => {
      if (active) setError('无法渲染这一页。')
    })
    return () => {
      active = false
      for (const task of tasks) task.cancel()
    }
  }, [doc, ready, pages, first, last, page, width, height, byWidth, zoom, gap])

  function turn(delta: number) {
    if (!ready) return
    if (delta < 0 && first > 1) setPage(first - 1)
    if (delta > 0 && last < count) setPage(last + 1)
  }
  useReaderNavigation(container, !!doc && !error, true, turn, (end) => setPage(end ? count : 1))
  const sound = useSoundTurn('pdf', count > 1 && !error, () => {
    if (drawnPage.current === page) turn(1)
  })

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
        reserveRange={roomForSpread}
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
      {sound.button}
      {count > 1 && (
        <LayoutSelect
          value={choice}
          change={(next) => { if (next !== 'scroll') chooseLayout(next) }}
          paired={spread}
        >
          {full && (
            <button
              className="icon-btn" aria-label="双页阅读"
              title={spread ? '切换为单页阅读' : '切换为双页阅读'}
              aria-pressed={spread}
              onClick={() => chooseLayout(spread ? 'single' : 'double')}
            >
              <BookOpen />
            </button>
          )}
        </LayoutSelect>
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
      {full ? (
        <button className="text-btn" title="适应整页" onClick={() => chooseFit('page')}>
          {zoom === 1 ? (byWidth ? '页宽' : '整页') : zoom * 100 + '%'}
        </button>
      ) : (
        <label className="pdf-fit" title="缩放方式">
          <span>{zoom === 1 ? (byWidth ? '页宽' : '整页') : zoom * 100 + '%'}</span>
          <ChevronDown />
          <select
            aria-label="缩放方式"
            value={zoom !== 1 ? 'zoom' : byWidth ? 'width' : 'page'}
            onChange={(e) => chooseFit(e.target.value === 'page' ? 'page' : 'width')}
          >
            {zoom !== 1 && <option hidden disabled value="zoom">{zoom * 100}%</option>}
            <option value="page">适应整页</option>
            <option value="width">适应宽度</option>
          </select>
        </label>
      )}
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
          aria-pressed={byWidth}
          title="适应宽度"
          onClick={() => chooseFit(byWidth ? 'page' : 'width')}
        >
          <MoveHorizontal />
        </button>
      )}
      <button
        className="icon-btn"
        aria-label="旋转 PDF"
        title="顺时针旋转 90°"
        onClick={() => changeSettings({ rotation: (rotation + 90) % 360 })}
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
        tabIndex={0}
        aria-label="PDF 阅读区"
        data-fitted={(!byWidth && zoom <= 1) || undefined}
        hidden={!doc || !!error}
      >
        <div className="pdf-spread" ref={sheets} style={{ gap }} />
      </div>
      {sound.dialog}
    </section>
  )
}
