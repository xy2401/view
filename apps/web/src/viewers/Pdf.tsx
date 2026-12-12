import { useEffect, useRef, useState } from 'react'
import { ChevronLeft, ChevronRight, Minus, Plus, RotateCw } from 'lucide-react'
import {
  getDocument,
  GlobalWorkerOptions,
  type PDFDocumentProxy,
  type RenderTask,
} from 'pdfjs-dist'
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url'
import { localPdfSource } from './localPdfRange'
import { readProgress, saveProgress } from './progress'

GlobalWorkerOptions.workerSrc = workerUrl

export default function Pdf({ url, progressKey }: { url: string; progressKey: string }) {
  const [doc, setDoc] = useState<PDFDocumentProxy | null>(null)
  const [page, setPage] = useState(1)
  const [error, setError] = useState('')
  const container = useRef<HTMLDivElement>(null)
  const [width, setWidth] = useState(0)
  const [zoom, setZoom] = useState(1)
  const [rotation, setRotation] = useState(0)
  useEffect(() => {
    const node = container.current!
    const observer = new ResizeObserver(() => setWidth(Math.max(1, node.clientWidth - 20)))
    observer.observe(node)
    return () => observer.disconnect()
  }, [])
  useEffect(() => {
    container.current?.scrollTo(0, 0)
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
      if (!controller.signal.aborted) {
        const saved = readProgress(progressKey)
        if (Number.isInteger(saved) && saved > 1 && saved <= result.numPages) setPage(saved)
        setDoc(result)
      }
    }
    void load().catch(fail)
    return () => {
      controller.abort()
      void task?.destroy()
    }
  }, [url, progressKey])

  useEffect(() => {
    if (!doc || !container.current || !width) return
    const viewer = container.current
    let active = true
    let task: RenderTask | undefined
    async function draw() {
      const pdfPage = await doc!.getPage(page)
      if (!active) return
      const angle = (pdfPage.rotate + rotation) % 360
      const raw = pdfPage.getViewport({ scale: 1, rotation: angle })
      const displayWidth = width * zoom
      const ratio = Math.min(
        window.devicePixelRatio || 1,
        2,
        4096 / displayWidth,
        (4096 * raw.width) / (displayWidth * raw.height),
      )
      const viewport = pdfPage.getViewport({
        scale: (displayWidth * ratio) / raw.width,
        rotation: angle,
      })
      const canvas = document.createElement('canvas')
      canvas.width = Math.ceil(viewport.width)
      canvas.height = Math.ceil(viewport.height)
      canvas.style.width = displayWidth + 'px'
      canvas.setAttribute('aria-label', '第 ' + page + ' 页')
      viewer.replaceChildren(canvas)
      task = pdfPage.render({ canvas, viewport })
      await task.promise
    }
    void draw().catch(() => {
      if (active) setError('无法渲染这一页。')
    })
    return () => {
      active = false
      task?.cancel()
    }
  }, [doc, page, width, zoom, rotation])
  if (error) return <p role="alert">{error}</p>
  return (
    <section className="pdf-preview">
      {!doc && <p role="status">正在读取 PDF…</p>}
      {doc && (
        <div className="pdf-pagination">
          <button
            className="icon-btn"
            aria-label="上一页"
            disabled={page <= 1}
            onClick={() => setPage((p) => p - 1)}
          >
            <ChevronLeft />
          </button>
          <span>
            第 {page} / {doc.numPages} 页
          </span>
          <button
            className="icon-btn"
            aria-label="下一页"
            disabled={page >= doc.numPages}
            onClick={() => setPage((p) => p + 1)}
          >
            <ChevronRight />
          </button>
          <button
            className="icon-btn"
            aria-label="缩小 PDF"
            disabled={zoom <= 0.5}
            onClick={() => setZoom(zoom - 0.25)}
          >
            <Minus />
          </button>
          <button className="text-btn" title="适应宽度" onClick={() => setZoom(1)}>
            {zoom * 100}%
          </button>
          <button
            className="icon-btn"
            aria-label="放大 PDF"
            disabled={zoom >= 3}
            onClick={() => setZoom(zoom + 0.25)}
          >
            <Plus />
          </button>
          <button
            className="icon-btn"
            aria-label="旋转 PDF"
            onClick={() => setRotation((rotation + 90) % 360)}
          >
            <RotateCw />
          </button>
        </div>
      )}
      <div ref={container} className="pdf-page" />
    </section>
  )
}
