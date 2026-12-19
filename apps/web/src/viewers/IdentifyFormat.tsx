import { useEffect, useState } from 'react'
import { ScanSearch, X } from 'lucide-react'
import { formatOf, mediaKind, type Format, type MediaKind } from '../sources/fileQuery'
import type { Entry } from '../sources'
import { readMagikaSample } from '../sources/magikaSample'
import type { FormatResult } from './identify.worker'

type Props = { entry: Entry; currentKind: MediaKind; onOpenAs: (kind: MediaKind) => void }
const viewerName = { image: '图片', video: '视频', audio: '音频', pdf: 'PDF', text: '文本' }

// Only compare formats with unambiguous extensions. An ID3 tag alone does not imply MP3.
const suffixes = new Map([
  ['png', ['png']], ['jpeg', ['jpg', 'jpeg']], ['webp', ['webp']], ['gif', ['gif']],
  ['flac', ['flac']], ['wav', ['wav', 'wave']], ['mp3', ['mp3']], ['pdf', ['pdf']],
])
const extension = (name: string) => name.match(/^.+\.([^.]+)$/)?.[1].toLowerCase()

export function formatHint(
  entry: Entry, kind: MediaKind, format: Format | undefined, detected?: string,
) {
  const ext = extension(entry.name)
  if (!ext) return '文件没有扩展名'
  const actual = detected?.toLowerCase().replace(/^gif8[79]a$/, 'gif').replace(/^wave$/, 'wav')
  if (actual && suffixes.get(actual)?.includes(ext) === false)
    return '文件内容为 ' + actual.toUpperCase() + '，扩展名为 .' + ext
  // .ts is shared by MPEG transport streams and TypeScript sources.
  if (ext === 'ts' && (kind === 'video' || kind === 'text')) return
  const expected = mediaKind(entry)
  const registered = formatOf(entry.name)
  if (expected === 'other' && !registered) return '扩展名无法确定格式'
  if (kind !== expected || (kind === 'other' && format !== registered))
    return '文件内容与扩展名不符'
}

export function IdentifyFormat({ entry, currentKind, onOpenAs }: Props) {
  const { url, name } = entry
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

  let suggested = result ? mediaKind('file.' + (result.label === 'qt' ? 'mov' : result.label)) : 'other'
  if (suggested === 'other' && result?.isText) suggested = 'text'
  const extensions = result && suffixes.get(result.label)
  const ext = extension(name)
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
      {open && extensions && (
        <small>
          {ext && extensions.includes(ext) ? '与扩展名一致' : '建议扩展名 .' + extensions[0]}
        </small>
      )}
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
