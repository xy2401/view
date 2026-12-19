import { useRef, useState } from 'react'
import { Download, X } from 'lucide-react'
import type { Entry } from '../sources'

type SaveWindow = Window & {
  showSaveFilePicker?: (options: { suggestedName: string }) => Promise<FileSystemFileHandle>
}

export function downloadLabel(entry: Entry) {
  if (entry.directory) return
  if (entry.bookRoot) return '下载 EPUB'
  if (entry.archiveMember) return '提取文件'
  if (entry.pickedFromDisk || /^(view-file|file):/i.test(entry.url)) return
  return '下载原文件'
}

export async function saveOriginal(entry: Entry, signal: AbortSignal) {
  if (window.viewDesktop && entry.url.startsWith('view-file:'))
    return window.viewDesktop.downloadFile(entry.url)
  const link = document.createElement('a')
  const downloadBlob = (blob: Blob) => {
    const objectUrl = URL.createObjectURL(blob)
    try {
      link.href = objectUrl
      link.click()
    } finally {
      window.setTimeout(() => URL.revokeObjectURL(objectUrl), 60000)
    }
  }
  if (entry.bookRoot) {
    const book = await (await import('./saveBook')).saveBook(entry, signal)
    link.download = book.name
    return downloadBlob(book)
  }
  link.download = entry.name
  link.href = entry.url
  // A download navigation can bypass the DAV worker. Only a fetch from the owning
  // page can resolve a session URL. Cross-origin links also ignore 'download'.
  const temporary = entry.sourceUrl && entry.sourceUrl !== entry.url
  if (!temporary && link.origin === location.origin) {
    link.click()
    return
  }
  const picker = (window as SaveWindow).showSaveFilePicker
  const file =
    picker && (entry.size == null || entry.size >= 32 * 1024 ** 2)
      ? await picker.call(window, { suggestedName: entry.name })
      : undefined
  const response = await fetch(
    entry.url,
    entry.isolated
      ? { signal, credentials: 'omit', redirect: 'error', referrerPolicy: 'no-referrer' }
      : { signal },
  )
  if (response.status !== 200 || !response.body) {
    await response.body?.cancel()
    throw new Error('无法下载原文件')
  }
  if (file) {
    const output = await file.createWritable()
    await response.body.pipeTo(output, { signal })
    return
  }
  downloadBlob(await response.blob())
}

export function DownloadButton({ entry, showLabel }: { entry: Entry; showLabel?: boolean }) {
  const label = downloadLabel(entry)
  const request = useRef<AbortController | null>(null)
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)
  if (!label) return null
  async function download() {
    if (request.current) return request.current.abort()
    const controller = new AbortController()
    request.current = controller
    setBusy(true)
    setFailed(false)
    try {
      await saveOriginal(entry, controller.signal)
    } catch (err) {
      if (!controller.signal.aborted && !(err instanceof DOMException && err.name === 'AbortError'))
        setFailed(true)
    } finally {
      request.current = null
      setBusy(false)
    }
  }
  return (
    <>
      <button
        className={showLabel ? 'text-btn' : 'icon-btn'}
        title={busy ? '取消下载' : label}
        aria-label={busy ? '取消下载' : label}
        onClick={() => void download()}
      >
        {busy ? <X /> : <Download />}
        {showLabel && label}
      </button>
      {failed && <small role="alert">无法下载，请检查文件权限。</small>}
    </>
  )
}
