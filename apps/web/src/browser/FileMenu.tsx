import { useLayoutEffect, useRef, type MouseEvent, type ReactNode } from 'react'
import {
  CloudDownload,
  Copy,
  Download,
  ExternalLink,
  FolderOpen,
  FolderSearch,
  Play,
  RefreshCw,
  Star,
  TextCursorInput,
} from 'lucide-react'
import type { Entry, LocationRef } from '../sources'
import { downloadLabel, saveOriginal } from '../viewers/DownloadButton'
import type { TreeRow } from './useTree'

export type MenuPosition = { x: number; y: number }
export type FileMenuTarget = MenuPosition & { row: TreeRow }
export type FolderMenuTarget = MenuPosition & { folder: LocationRef }

export function menuPosition(event: MouseEvent<HTMLElement>): MenuPosition {
  event.preventDefault()
  const trigger = (event.target as Element).closest('button') ?? event.currentTarget
  trigger.focus({ preventScroll: true })
  const box = trigger.getBoundingClientRect()
  return { x: event.clientX || box.left, y: event.clientY || box.bottom }
}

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

export function ContextMenu({
  target,
  name,
  close,
  children,
}: {
  target: MenuPosition
  name: string
  close: () => void
  children: ReactNode
}) {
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
      {children}
    </div>
  )
}

type MenuProps = {
  target: MenuPosition
  close: () => void
  refresh: () => void
  error: (text: string) => void
}
type EntryActions = {
  entry: Entry
  open: () => void
  archive: boolean
  star?: () => void
  starred: boolean
  offline?: () => void
}

export function FileMenu(props: MenuProps & (EntryActions | { folder: LocationRef })) {
  const { target, close, refresh, error } = props
  const background = 'folder' in props
  const item = background ? props.folder : props.entry
  const { url, name } = item
  const inArchive = item.archiveRoot || item.archiveMember
  const local = url.startsWith('view-file:') ? window.viewDesktop : undefined
  function act(action: () => void | Promise<void>) {
    close()
    try {
      void Promise.resolve(action()).catch((err) => {
        if (err?.name !== 'AbortError')
          error(err?.message?.replace(/^Error invoking remote method 'view:reveal': Error: /, '') || '操作失败')
      })
    } catch {
      error('当前环境无法完成此操作。')
    }
  }
  const reveal = local?.reveal && (
    <button role="menuitem" onClick={() => act(() => local.reveal!(url, background ? 'openFolder' : 'select'))}>
      {background && !inArchive ? <FolderOpen /> : <FolderSearch />}
      {inArchive ? '定位所在压缩包' : background ? '在文件管理器中打开' : '在文件管理器中显示'}
    </button>
  )
  const reload = (
    <button role="menuitem" onClick={() => act(refresh)}>
      <RefreshCw />
      刷新
    </button>
  )
  if (background)
    return (
      <ContextMenu target={target} name={name} close={close}>
        {reveal}
        {reload}
      </ContextMenu>
    )
  const { entry, open, archive, star, starred, offline } = props
  const { directory } = entry
  const download = downloadLabel(entry)
  const desktop = inArchive ? undefined : local
  return (
    <ContextMenu target={target} name={name} close={close}>
      <button role="menuitem" onClick={() => act(open)}>
        {directory || entry.bookRoot || archive ? <FolderOpen /> : <Play />}
        {entry.bookRoot ? '浏览书内资源' : archive ? '进入压缩包' : directory ? '进入文件夹' : '打开预览'}
      </button>
      {desktop?.openInSystem &&
        !directory &&
        (entry.transportStream ||
          /\.(mp4|mov|mkv|webm|ogv|m4v|avi|mp3|wav|m4a|aac|flac|opus|ogg|oga|weba|jpg|jpeg|png|avif|tiff?|bmp|gif|webp|pdf|txt|md|docx|xlsx|pptx|epub|psd)$/i.test(name)) && (
          <button role="menuitem" onClick={() => act(() => desktop.openInSystem!(url))}>
            <ExternalLink />
            使用系统应用打开
          </button>
        )}
      {reveal}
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
      {download && (
        <button
          role="menuitem"
          onClick={() => act(() => saveOriginal(entry, new AbortController().signal))}
        >
          <Download />
          {download}
        </button>
      )}
      {reload}
    </ContextMenu>
  )
}
