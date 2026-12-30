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
import type { ArchiveSource } from '../sources/archive'
import { formatOf, formats, type Format } from '../sources/fileQuery'
import type { Entry } from '../sources'
import type { ReportDetails } from '../sources/fileDetails'
import type { ArchiveLocation, Member, PackageInfo } from './packages'
import { PreviewError } from './PreviewError'

export type ViewerProps = {
  entry: Entry
  file: File
  format: Format
  browsingPackage?: boolean
  toolbarHost?: HTMLElement | null
  onDetails?: ReportDetails
  onPackageInfo?: (info: PackageInfo) => void
  resumeArchive?: ArchiveLocation
  onPlayMember?: (entry: Entry, siblings: Entry[], location: ArchiveLocation) => void
}
export type RegisteredProps = Omit<ViewerProps, 'file' | 'browsingPackage'> & {
  imagePreferences: { checked: boolean; onCheckerboard: (value: boolean) => void }
  mediaPreferences: (kind: 'audio' | 'video') => { autoplay: boolean; seek: number; suspended: boolean }
  archiveSource?: ArchiveSource
  documentMembers?: Member[]
}
const Archive = lazy(() => import('./ArchiveView'))
const office = lazy(() => import('./OfficeView'))
const viewers: Record<Exclude<Format, 'archive' | 'comic'>, ComponentType<ViewerProps>> = {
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
      <PreviewError>无法加载预览，请检查文件格式或使用其他应用打开。</PreviewError>
    ) : (
      this.props.children
    )
  }
}

export function RegisteredView({
  entry, format, archiveSource, documentMembers, onPackageInfo, onDetails, resumeArchive, onPlayMember,
  toolbarHost, imagePreferences, mediaPreferences,
}: RegisteredProps) {
  const [file, setFile] = useState<File>()
  const [error, setError] = useState('')
  const isArchive = format === 'archive' || format === 'comic'
  const View = isArchive ? null : viewers[format]
  useEffect(() => {
    if (isArchive) return
    const controller = new AbortController()
    void boundedFile(entry, controller.signal, formats[format].mb * MiB)
      .then((data) => {
        if (!controller.signal.aborted) setFile(data)
      })
      .catch((err) => {
        if (!controller.signal.aborted) setError(err.message)
      })
    return () => controller.abort()
  }, [entry.url, format, isArchive])
  if (error) return <PreviewError>{error}</PreviewError>
  const loading = (
    <p className="stage-message" role="status">
      正在读取{formats[format].label}…
    </p>
  )
  const preview = (
    <ViewerBoundary>
      <Suspense fallback={loading}>
        {isArchive ? (
          <Archive
            entry={entry} format={format} archiveSource={archiveSource} onPackageInfo={onPackageInfo}
            toolbarHost={toolbarHost} imagePreferences={imagePreferences} mediaPreferences={mediaPreferences}
            resumeArchive={resumeArchive} onPlayMember={onPlayMember}
          />
        ) : file && View ? (
          <View
            entry={entry} file={file} format={format} onPackageInfo={onPackageInfo}
            toolbarHost={documentMembers ? null : toolbarHost}
            onDetails={onDetails} browsingPackage={!!documentMembers}
          />
        ) : loading}
      </Suspense>
    </ViewerBoundary>
  )
  if (isArchive || format === 'psd') return preview
  // Keep the reader, its ZIP index and the current page alive while inspecting individual files.
  return (
    <>
      <div className="document-preview" inert={!!documentMembers}>{preview}</div>
      {documentMembers && (
        <ViewerBoundary>
          <Suspense fallback={<p className="stage-message" role="status">正在读取压缩包目录…</p>}>
            <Archive entry={entry} format="archive" documentMembers={documentMembers}
              toolbarHost={toolbarHost} imagePreferences={imagePreferences} mediaPreferences={mediaPreferences} />
          </Suspense>
        </ViewerBoundary>
      )}
    </>
  )
}
