import { useState } from 'react'
import { Download } from 'lucide-react'
import type { Entry } from '../sources'

export function DownloadButton({ entry, showLabel }: { entry: Entry; showLabel?: boolean }) {
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)
  async function download() {
    setBusy(true)
    setFailed(false)
    try {
      if (window.viewDesktop) return await window.viewDesktop.downloadFile(entry.url)
      const link = document.createElement('a')
      link.download = entry.name
      link.href = entry.url
      // Browsers ignore the download attribute on cross-origin links.
      if (link.origin !== location.origin) {
        const res = await fetch(entry.url)
        if (!res.ok) throw new Error()
        const objectUrl = URL.createObjectURL(await res.blob())
        link.href = objectUrl
        window.setTimeout(() => URL.revokeObjectURL(objectUrl), 60000)
      }
      link.click()
    } catch {
      setFailed(true)
    } finally {
      setBusy(false)
    }
  }
  return (
    <>
      <button
        className={showLabel ? 'text-btn' : 'icon-btn'}
        title="下载原文件"
        aria-label="下载原文件"
        disabled={busy}
        onClick={() => void download()}
      >
        <Download />
        {showLabel && '下载原文件'}
      </button>
      {failed && <small role="alert">无法下载，请检查文件权限。</small>}
    </>
  )
}
