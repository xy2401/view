import { useEffect, useState } from 'react'
import { ScanSearch, X } from 'lucide-react'
import { mediaKind, type MediaKind } from '../browser/Files'
import { readMagikaSample } from '../sources/magikaSample'
import type { FormatResult } from './identify.worker'

type Props = { url: string; currentKind: MediaKind; onOpenAs: (kind: MediaKind) => void }
const viewerName = { image: '图片', video: '视频', audio: '音频', pdf: 'PDF', text: '文本' }

export function IdentifyFormat({ url, currentKind, onOpenAs }: Props) {
  const [open, setOpen] = useState(false)
  const [result, setResult] = useState<FormatResult | null>(null)
  const [error, setError] = useState('')
  useEffect(() => {
    if (!open || result || error) return
    const controller = new AbortController()
    let worker: Worker | undefined
    async function identify() {
      const sample = await readMagikaSample(url, controller.signal)
      if (controller.signal.aborted) return
      worker = new Worker(new URL('./identify.worker.ts', import.meta.url), { type: 'module' })
      worker.onmessage = (event: MessageEvent<FormatResult | { error: string }>) => {
        if (controller.signal.aborted) return
        if ('error' in event.data) setError(event.data.error)
        else setResult(event.data)
      }
      worker.onerror = () => {
        if (!controller.signal.aborted) setError('无法加载格式识别工具。')
      }
      const modelBase = new URL('./models/standard_v3_3/', document.baseURI).href
      worker.postMessage({ modelBase, sample }, [sample.buffer])
    }
    void identify().catch((cause: unknown) => {
      if (!controller.signal.aborted) {
        setError(cause instanceof Error ? cause.message : '无法读取文件样本。')
      }
    })
    return () => {
      controller.abort()
      worker?.terminate()
    }
  }, [open, result, error, url])

  let suggested = result ? mediaKind('file.' + result.label) : 'other'
  if (suggested === 'other' && result?.isText) suggested = 'text'
  const format =
    result &&
    (result.label === 'unknown' || result.label === 'undefined'
      ? '格式未知'
      : result.label.toUpperCase())
  const busy = open && !result && !error
  const title = !open ? '识别格式' : error ? '重试识别' : busy ? '取消识别' : '收起识别结果'
  return (
    <>
      <span className="format-status" role="status" data-open={open || undefined}>
        <button
          className="icon-btn"
          title={title}
          aria-label={open && format ? '识别结果 ' + format + '，点击收起' : title}
          onClick={() => {
            if (error) setError('')
            else setOpen(!open)
          }}
        >
          <ScanSearch />
          {open && format ? <strong>{format}</strong> : <span>{busy ? '识别中…' : title}</span>}
        </button>
      </span>
      {open && suggested !== 'other' && suggested !== currentKind && (
        <button
          className="btn primary"
          onClick={() => {
            onOpenAs(suggested)
            setOpen(false)
          }}
        >
          以{viewerName[suggested]}打开
        </button>
      )}
      {error && (
        <span className="format-error" role="alert">
          {error}
          <button
            className="icon-btn"
            aria-label="关闭识别提示"
            onClick={() => {
              setOpen(false)
              setError('')
            }}
          >
            <X />
          </button>
        </span>
      )}
    </>
  )
}
