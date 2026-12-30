import { useEffect, useRef, useState } from 'react'
import { Minus, Plus, Maximize } from 'lucide-react'
import { checkOffice } from './packages'
import type { DetailFields } from '../sources/fileDetails'
import type { ViewerProps } from './registry'
import { PreviewError } from './PreviewError'
import { PreviewTools } from './PreviewTools'
import { useViewerSetting } from './useViewerSetting'

export default function OfficeView({ file, format, onDetails, onPackageInfo, toolbarHost }: ViewerProps) {
  const frame = useRef<HTMLIFrameElement>(null)
  const sent = useRef(false)
  const [zoom, setZoom] = useViewerSetting('office', 'zoom', (z) =>
    typeof z === 'number' && z >= 0.2 && z <= 3 ? z : null,
  )
  const [width, setWidth] = useState(0)
  const [src, setSrc] = useState('')
  const [error, setError] = useState('')
  const [ready, setReady] = useState(false)
  const scale = zoom ?? Math.max(0.2, Math.min(1, (width - 20) / (format === 'word' ? 920 : 800)))
  useEffect(() => {
    if (!src || !frame.current) return
    const observer = new ResizeObserver((entries) => setWidth(entries[0].contentRect.width))
    observer.observe(frame.current)
    return () => observer.disconnect()
  }, [src])
  useEffect(() => {
    const controller = new AbortController()
    let properties: DetailFields = {}
    function receive(e: MessageEvent) {
      if (e.source !== frame.current?.contentWindow) return
      if (format === 'word' && Number.isSafeInteger(e.data?.paragraphs) && e.data.paragraphs > 0)
        onDetails?.({
          ...properties, 正文段落: e.data.paragraphs,
          表格数: Number.isSafeInteger(e.data.tables) && e.data.tables > 0 && e.data.tables,
        })
      if (e.data === 'rendered') setReady(true)
      if (e.data === 'failed') setError('文档解析失败，请检查文件是否完整。')
    }
    window.addEventListener('message', receive)
    async function prepare() {
      const contents = await checkOffice(file, controller.signal, (fields) => {
        properties = fields
        onDetails?.(fields)
      })
      if (controller.signal.aborted) return
      onPackageInfo?.(contents)
      const { default: js } = await (format === 'word'
        ? import('virtual:office-word')
        : import('virtual:office-slides'))
      if (controller.signal.aborted) return
      const nonce = Array.from(crypto.getRandomValues(new Uint8Array(16)), (n) =>
        n.toString(16).padStart(2, '0'),
      ).join('')
      const policy =
        "default-src 'none'; base-uri 'none'; form-action 'none'; img-src data: blob:; font-src data: blob:; style-src 'unsafe-inline'; script-src 'nonce-" +
        nonce +
        "'"
      setSrc(
        '<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="' +
          policy +
          '"><style>body{margin:0}#document{margin:auto;width:max-content}section{color:black}</style><div id="document"></div><script nonce="' +
          nonce +
          '">' +
          js.replace(/<\/script/gi, '<\\/script') +
          '</script>',
      )
    }
    void prepare().catch((err) => {
      if (!controller.signal.aborted) setError(err.message || '读取文档失败')
    })
    return () => {
      controller.abort()
      window.removeEventListener('message', receive)
    }
  }, [file, format, onDetails, onPackageInfo])
  useEffect(() => {
    frame.current?.contentWindow?.postMessage({ zoom: scale }, '*')
  }, [scale, ready])
  if (error) return <PreviewError>{error}</PreviewError>
  return (
    <>
      <PreviewTools host={toolbarHost} className="office-tools">
        <button aria-label="缩小文档" onClick={() => setZoom(Math.max(0.2, scale - 0.1))}>
          <Minus />
        </button>
        <span className="count-percent">{Math.round(scale * 100)}%</span>
        <button aria-label="放大文档" onClick={() => setZoom(Math.min(3, scale + 0.1))}>
          <Plus />
        </button>
        <button onClick={() => setZoom(null)}>
          <Maximize />
          适应宽度
        </button>
        {!ready && <small role="status">正在排版…</small>}
      </PreviewTools>
      {/* Create the sandbox with its final content. Navigating from an empty
        srcdoc leaves the frame without a layout in packaged Electron. */}
      {src && (
        <iframe
          className="office-frame"
          title={format === 'word' ? 'Word 文档' : '演示文稿'}
          sandbox="allow-scripts"
          ref={frame}
          srcDoc={src}
          onLoad={(e) => {
            // Never send the document again if the frame navigates after rendering.
            if (sent.current) return
            sent.current = true
            e.currentTarget.contentWindow?.postMessage({ zoom: scale }, '*')
            e.currentTarget.contentWindow?.postMessage(file, '*')
          }}
        />
      )}
    </>
  )
}
