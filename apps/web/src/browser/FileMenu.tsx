import { useLayoutEffect, useRef } from 'react'
import {
  CloudDownload,
  Copy,
  Download,
  ExternalLink,
  FolderOpen,
  Play,
  Star,
  TextCursorInput,
} from 'lucide-react'
import { saveOriginal } from '../viewers/DownloadButton'
import type { TreeRow } from './useTree'

export type FileMenuTarget = { row: TreeRow; x: number; y: number }

async function copyText(text: string) {
  if (navigator.clipboard?.writeText) return navigator.clipboard.writeText(text)
  // The Clipboard API is unavailable on plain HTTP LAN shares.
  const field = document.createElement('textarea')
  field.readOnly = true
  field.value = text
  field.style.cssText = 'position:fixed;left:0;top:0;opacity:0;pointer-events:none'
  document.body.append(field)
  try {
    field.select()
    if (!document.execCommand('copy')) throw new Error('浏览器不允许复制，请检查剪贴板权限。')
  } finally {
    field.remove()
  }
}

export function FileMenu({
  target,
  close,
  open,
  star,
  starred,
  offline,
  error,
}: {
  target: FileMenuTarget
  close: () => void
  open: () => void
  star?: () => void
  starred: boolean
  offline?: () => void
  error: (text: string) => void
}) {
  const { entry } = target.row
  const { url, name, directory } = entry
  const desktop = url.startsWith('view-file:') ? window.viewDesktop : undefined
  const menu = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const node = menu.current!
    const previous = document.activeElement
    node.style.left = Math.max(4, Math.min(target.x, innerWidth - node.offsetWidth - 5)) + 'px'
    node.style.top = Math.max(4, Math.min(target.y, innerHeight - node.offsetHeight - 5)) + 'px'
    node.querySelector('button')?.focus({ preventScroll: true })
    const dismiss = (e: Event) => {
      if (!node.contains(e.target as Node)) close()
    }
    window.addEventListener('pointerdown', dismiss, true)
    window.addEventListener('focusin', dismiss)
    window.addEventListener('resize', close)
    window.addEventListener('blur', close)
    return () => {
      window.removeEventListener('pointerdown', dismiss, true)
      window.removeEventListener('focusin', dismiss)
      window.removeEventListener('resize', close)
      window.removeEventListener('blur', close)
      if (
        previous instanceof HTMLElement &&
        previous.isConnected &&
        document.activeElement === document.body
      )
        previous.focus({ preventScroll: true })
    }
  }, [target])
  function act(action: () => void | Promise<void>) {
    close()
    try {
      void Promise.resolve(action()).catch((err) => {
        if (err?.name !== 'AbortError') error(err?.message || '操作失败')
      })
    } catch {
      error('当前环境无法完成此操作。')
    }
  }
  return (
    <div
      className="file-menu"
      ref={menu}
      role="menu"
      aria-label={name}
      onContextMenu={(e) => e.preventDefault()}
      onKeyDown={(e) => {
        e.stopPropagation()
        if (e.key === 'Escape') {
          e.preventDefault()
          close()
        }
        if (!['ArrowUp', 'ArrowDown', 'Home', 'End'].includes(e.key)) return
        e.preventDefault()
        const actions = [...e.currentTarget.querySelectorAll('button')]
        const i = actions.indexOf(document.activeElement as HTMLButtonElement)
        const next =
          e.key === 'Home'
            ? 0
            : e.key === 'End'
              ? actions.length - 1
              : i + (e.key === 'ArrowUp' ? -1 : 1)
        actions[(next + actions.length) % actions.length].focus()
      }}
    >
      <div className="menu-name" aria-hidden title={name}>
        {name}
      </div>
      <button role="menuitem" onClick={() => act(open)}>
        {directory || entry.bookRoot ? <FolderOpen /> : <Play />}
        {entry.bookRoot ? '浏览书内资源' : directory ? '进入文件夹' : '打开预览'}
      </button>
      {desktop?.openInSystem &&
        !directory &&
        /\.(mp4|mov|mkv|webm|ogv|m4v|avi|mp3|wav|m4a|aac|flac|opus|ogg|oga|weba|jpg|jpeg|png|avif|tiff?|bmp|gif|webp|pdf|txt|md|docx|xlsx|pptx|epub|psd)$/i.test(
          name,
        ) && (
          <button role="menuitem" onClick={() => act(() => desktop.openInSystem!(url))}>
            <ExternalLink />
            使用系统应用打开
          </button>
        )}
      {desktop?.reveal && (
        <button role="menuitem" onClick={() => act(() => desktop.reveal!(url))}>
          <FolderOpen />
          打开所在目录
        </button>
      )}
      {offline && (
        <button role="menuitem" onClick={() => act(offline)}>
          <CloudDownload />
          保存到离线收藏
        </button>
      )}
      {star && (
        <button role="menuitem" onClick={() => act(star)}>
          <Star />
          {starred ? '取消收藏' : '收藏'}
        </button>
      )}
      <button role="menuitem" onClick={() => act(() => copyText(name))}>
        <TextCursorInput />
        复制名称
      </button>
      {(desktop?.copyPath || /^https?:/.test(entry.sourceUrl ?? url)) && (
        <button
          role="menuitem"
          onClick={() =>
            act(() =>
              desktop?.copyPath ? desktop.copyPath(url) : copyText(entry.sourceUrl ?? url),
            )
          }
        >
          <Copy />
          {desktop ? '复制路径' : '复制链接'}
        </button>
      )}
      {!directory && (
        <button
          role="menuitem"
          onClick={() => act(() => saveOriginal(entry, new AbortController().signal))}
        >
          <Download />
          {entry.bookRoot ? '下载 EPUB' : '下载原文件'}
        </button>
      )}
    </div>
  )
}
