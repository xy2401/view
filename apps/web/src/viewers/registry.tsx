import {
  Component,
  lazy,
  Suspense,
  useEffect,
  useState,
  type ComponentType,
  type ReactNode,
} from 'react'
import { boundedFile, MiB } from '../sources/boundedFile'
import { formatOf, formats, type Format } from '../sources/fileQuery'
import type { Entry } from '../sources'
import { PreviewError } from './PreviewError'

export type ViewerProps = { entry: Entry; file: File; format: Format }
const archive = lazy(() => import('./ArchiveView'))
const office = lazy(() => import('./OfficeView'))
const viewers: Record<Format, ComponentType<ViewerProps>> = {
  archive,
  comic: archive,
  word: office,
  slides: office,
  epub: lazy(() => import('./EpubView')),
  sheet: lazy(() => import('./SheetView')),
  psd: lazy(() => import('./PsdView')),
}

export function detectFormat(name: string, bytes?: Uint8Array): Format | undefined {
  const ext = formatOf(name)
  if (!bytes) return ext
  const header = String.fromCharCode(...bytes.subarray(0, 12))
  if (
    header.startsWith('PK') &&
    String.fromCharCode(...bytes.subarray(30, 58)).startsWith('mimetypeapplication/epub+zip')
  )
    return 'epub'
  if (header.startsWith('8BPS')) return 'psd'
  if (/^PK(?:\x03\x04|\x05\x06|\x07\x08)/.test(header)) return ext ?? 'archive'
  if (header.startsWith('7z\xbc\xaf\x27\x1c') || header.startsWith('Rar!\x1a\x07'))
    return ext === 'comic' ? ext : 'archive'
  return ext
}

class ViewerBoundary extends Component<{ children: ReactNode }> {
  state = { failed: false }
  static getDerivedStateFromError() {
    return { failed: true }
  }
  render() {
    return this.state.failed ? (
      <PreviewError>无法加载预览，请尝试下载原文件。</PreviewError>
    ) : (
      this.props.children
    )
  }
}

export function RegisteredView({ entry, format }: { entry: Entry; format: Format }) {
  const [file, setFile] = useState<File>()
  const [error, setError] = useState('')
  const View = viewers[format]
  useEffect(() => {
    const controller = new AbortController()
    void boundedFile(entry, controller.signal, formats[format].mb * MiB)
      .then((data) => {
        if (!controller.signal.aborted) setFile(data)
      })
      .catch((err) => {
        if (!controller.signal.aborted) setError(err.message)
      })
    return () => controller.abort()
  }, [entry.url, format])
  if (error) return <PreviewError>{error}</PreviewError>
  const loading = (
    <p className="stage-message" role="status">
      正在读取{formats[format].label}…
    </p>
  )
  return file ? (
    <ViewerBoundary>
      <Suspense fallback={loading}>
        <View entry={entry} file={file} format={format} />
      </Suspense>
    </ViewerBoundary>
  ) : (
    loading
  )
}
