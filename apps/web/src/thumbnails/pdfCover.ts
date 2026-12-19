import { getDocument, GlobalWorkerOptions, PDFWorker, type RenderTask } from 'pdfjs-dist'
import workerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url'
import { localPdfSource } from '../viewers/localPdfRange'
import { MiB } from '../sources/boundedFile'

GlobalWorkerOptions.workerSrc = workerUrl

// Keep one worker warm for a shelf of PDFs. The interactive viewer still
// owns its own worker and each thumbnail owns a separate loading task.
let worker: PDFWorker | undefined
let users = 0
let idle: number | undefined

export async function pdfCover(url: string, edge: number, signal: AbortSignal) {
  let task: ReturnType<typeof getDocument> | undefined
  let render: RenderTask | undefined
  let closing: Promise<void> | undefined
  const stop = () => {
    render?.cancel()
    if (task) closing ??= task.destroy().catch(() => {})
  }
  const source = await localPdfSource(url, signal, stop, 32 * MiB)
  signal.throwIfAborted()
  clearTimeout(idle)
  users++
  signal.addEventListener('abort', stop, { once: true })
  try {
    task = getDocument({
      ...source, worker: worker ??= new PDFWorker({ verbosity: 0 }),
      isEvalSupported: false, useWasm: false, enableXfa: false,
      maxImageSize: 64_000_000, canvasMaxAreaInBytes: 64 * MiB, verbosity: 0,
    })
    const doc = await task.promise
    const page = await doc.getPage(1)
    signal.throwIfAborted()
    const base = page.getViewport({ scale: 1 })
    const scale = edge / Math.max(base.width, base.height)
    if (!Number.isFinite(scale) || scale <= 0) return null
    const viewport = page.getViewport({ scale })
    const canvas = document.createElement('canvas')
    canvas.width = Math.max(1, Math.round(viewport.width))
    canvas.height = Math.max(1, Math.round(viewport.height))
    // A detached desktop surface never receives animation frames. Use PDF.js'
    // non-interactive render path so a background cache build can finish.
    render = page.render({ canvas, viewport, background: 'white', intent: 'print' })
    await render.promise
    render = undefined
    return canvas
  } catch (error) {
    signal.throwIfAborted()
    if (error instanceof Error && error.name === 'PasswordException') return null
    throw error
  } finally {
    signal.removeEventListener('abort', stop)
    stop()
    await closing
    if (--users === 0) idle = window.setTimeout(() => {
      worker?.destroy()
      worker = undefined
    }, 15_000)
  }
}
