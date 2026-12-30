import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import {
  ArrowUp,
  ArrowLeft,
  ArrowRight,
  ChevronRight,
  Ellipsis,
  File,
  Folder,
  FolderOpen,
  House,
  PanelLeft,
  PanelRight,
  PanelRightOpen,
  Pencil,
  Plus,
  RefreshCw,
  Settings,
  X,
} from 'lucide-react'
import { AppSelect } from '../AppSelect'
import { FolderOverview } from './FolderOverview'
import type { Entry, Place } from '../sources'
import { FullscreenButton } from '../viewers/FullscreenButton'
import { addressOf, type Directory } from './navigation'

const moreWidth = 28

function AddressTrail({
  directory,
  onCrumb,
  edit,
}: {
  directory: Directory
  onCrumb: (index: number) => void
  edit: () => void
}) {
  const trail = useRef<HTMLElement>(null)
  const [first, setFirst] = useState(0)
  useLayoutEffect(() => {
    const node = trail.current!
    // Keep a contiguous suffix of whole folder names, including the current folder.
    function fit() {
      const widths = Array.from(
        node.querySelectorAll('.crumb'),
        (part) => part.getBoundingClientRect().width,
      )
      let used = widths.reduce((sum, width) => sum + width, 0)
      let start = 0
      while (start < widths.length - 1 && used + (start ? moreWidth : 0) > node.clientWidth) {
        used -= widths[start++]
      }
      setFirst(start)
    }
    const observer = new ResizeObserver(fit)
    observer.observe(node)
    fit()
    return () => observer.disconnect()
  }, [directory])

  const names = directory.trail.map((part, i) =>
    i === 0 ? (directory.place.localPath ?? part.name) : part.name,
  )
  return (
    <nav ref={trail} className="breadcrumbs" aria-label="当前位置">
      {first > 0 && (
        <label className="crumb-overflow" style={{ width: moreWidth }} title="跳转到上级目录">
          <Ellipsis />
          <select
            aria-label="跳转到上级目录"
            value=""
            onChange={(e) => onCrumb(Number(e.target.value))}
          >
            <option hidden disabled value="">
              上级目录
            </option>
            {names.slice(0, first).map((name, i) => (
              <option key={i} value={i}>
                {name}
              </option>
            ))}
          </select>
        </label>
      )}
      {directory.trail.map((part, i) => {
        const last = i === directory.trail.length - 1
        return (
          <span className="crumb" data-collapsed={i < first || undefined} key={part.url}>
            {i > 0 && <ChevronRight />}
            <button
              type="button"
              title={last ? addressOf(directory) : names[i]}
              aria-current={last ? 'page' : undefined}
              onClick={last ? edit : () => onCrumb(i)}
            >
              {names[i]}
            </button>
          </span>
        )
      })}
    </nav>
  )
}

export function ExplorerTools({
  directory,
  folderStar,
  desktop,
  hosted,
  busy,
  locked,
  sources,
  preview,
  canPreview,
  showPreviewFullscreen,
  onHome,
  onSettings,
  onSources,
  onPreview,
  onOpenFile,
  onFiles,
  onAdd,
  onAddress,
  onCrumb,
  onUp,
  onBack,
  onForward,
  onRefresh,
}: {
  directory: Directory | null
  folderStar?: ReactNode
  desktop: boolean
  hosted: boolean
  busy: boolean
  locked: boolean
  sources: boolean
  preview: boolean
  canPreview: boolean
  showPreviewFullscreen: boolean
  onHome: () => void
  onSettings?: () => void
  onSources: () => void
  onPreview: () => void
  onOpenFile: () => void
  onFiles: (files: File[]) => void
  onAdd: () => void
  onAddress: (address: string) => Promise<boolean>
  onCrumb: (index: number) => void
  onUp: () => void
  onBack?: () => void
  onForward?: () => void
  onRefresh: () => void
}) {
  const picker = useRef<HTMLInputElement>(null)
  const folder = useRef<HTMLInputElement>(null)
  function pick(input: HTMLInputElement) {
    const files = [...(input.files ?? [])]
    input.value = ''
    if (files.length) onFiles(files)
  }
  const address = directory ? addressOf(directory) : ''
  const [draft, setDraft] = useState<string | null>(null)
  const input = useRef<HTMLInputElement>(null)
  const editing = !directory || draft !== null
  function editAddress() {
    input.current?.focus()
    input.current?.select()
  }
  useEffect(() => {
    function shortcut(event: KeyboardEvent) {
      const key = event.key.toLowerCase()
      const command = event.ctrlKey || event.metaKey
      if (!(command && !event.altKey && key === 'l') && !(event.altKey && !command && key === 'd'))
        return
      if (
        event.defaultPrevented ||
        event.shiftKey ||
        document.querySelector('dialog[open]') ||
        (document.fullscreenElement && !document.fullscreenElement.contains(input.current))
      )
        return
      if (!input.current?.offsetWidth || input.current.disabled || input.current.closest('[inert]'))
        return
      event.preventDefault()
      editAddress()
    }
    window.addEventListener('keydown', shortcut)
    return () => window.removeEventListener('keydown', shortcut)
  }, [])
  return (
    <header className="topbar">
      <button
        className="icon-btn"
        aria-label="数据源栏"
        title="显示或隐藏数据源"
        aria-expanded={sources}
        onClick={onSources}
      >
        <PanelLeft />
      </button>
      <button
        className="icon-btn"
        aria-label="后退"
        title="后退（Alt + ←）"
        disabled={!onBack}
        onClick={onBack}
      >
        <ArrowLeft />
      </button>
      <button
        className="icon-btn"
        aria-label="前进"
        title="前进（Alt + →）"
        disabled={!onForward}
        onClick={onForward}
      >
        <ArrowRight />
      </button>
      <button
        className="icon-btn"
        aria-label="返回上一级"
        title="返回上一级"
        disabled={!directory}
        onClick={onUp}
      >
        <ArrowUp />
      </button>
      <button className="icon-btn" aria-label="刷新" title="刷新" onClick={onRefresh}>
        <RefreshCw />
      </button>
      <div className="location-tools">
        <form
          className="addressbar"
          onBlur={(e) => {
            if (!e.currentTarget.contains(e.relatedTarget)) setDraft(null)
          }}
          onSubmit={async (e) => {
            e.preventDefault()
            const next = (draft ?? address).trim()
            if (next && (await onAddress(next))) {
              input.current?.blur()
              setDraft(null)
            }
          }}
        >
          <div className="address-field">
            <button
              type="button"
              aria-label="返回首页"
              title="返回首页"
              disabled={locked}
              onClick={() => {
                setDraft(null)
                onHome()
              }}
            >
              <House />
            </button>
            <div className="address-entry" title={address}>
              <input
                ref={input}
                aria-label="地址栏"
                aria-keyshortcuts="Control+l Meta+l Alt+d"
                disabled={locked}
                spellCheck={false}
                autoComplete="off"
                placeholder={
                  desktop
                    ? '输入文件夹路径、播放地址（M3U8、MOV）、HTTP 目录或书架地址'
                    : hosted
                      ? '输入已共享的目录地址'
                      : '输入 HTTP、WebDAV、播放地址（M3U8、MOV）或书架地址'
                }
                value={draft ?? address}
                onFocus={(e) => {
                  if (draft !== null) return
                  setDraft(address)
                  e.currentTarget.select()
                }}
                onChange={(e) => setDraft(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Escape') {
                    e.preventDefault()
                    setDraft(null)
                    e.currentTarget.blur()
                  }
                }}
              />
              {directory && !editing && (
                <AddressTrail directory={directory} onCrumb={onCrumb} edit={editAddress} />
              )}
            </div>
            {!editing && folderStar}
            {editing ? (
              <button
                key="go"
                type="submit"
                aria-label="前往"
                title="前往（Enter）"
                disabled={locked || busy || !(draft ?? address).trim()}
                onMouseDown={(e) => e.preventDefault()}
              >
                <ArrowRight />
              </button>
            ) : (
              <button
                key="edit"
                type="button"
                aria-label="编辑地址"
                title="编辑地址（Ctrl+L）"
                onClick={editAddress}
              >
                <Pencil />
              </button>
            )}
          </div>
        </form>
        {!desktop && !locked && (
          <>
            <input
              type="file"
              hidden
              multiple
              ref={picker}
              aria-label="选择本地文件"
              onChange={(e) => pick(e.target)}
            />
            <input
              type="file"
              hidden
              multiple
              ref={folder}
              aria-label="选择本地文件夹"
              {...{ webkitdirectory: '' }}
              onChange={(e) => pick(e.target)}
            />
            <button
              className="btn tool-action"
              aria-label="打开文件"
              title="打开本地文件，不上传"
              disabled={busy}
              onClick={() => picker.current?.click()}
            >
              <File />
              <span>打开文件</span>
            </button>
            <button
              className="btn tool-action"
              aria-label="打开文件夹"
              title="打开本地文件夹，不上传"
              disabled={busy}
              onClick={() => folder.current?.click()}
            >
              <FolderOpen />
              <span>打开文件夹</span>
            </button>
          </>
        )}
        {desktop && (
          <button
            className="btn tool-action"
            aria-label="打开文件"
            title="打开文件"
            disabled={busy}
            onClick={onOpenFile}
          >
            <File />
            <span>打开文件</span>
          </button>
        )}
        {!hosted && (
          <button
            className="btn tool-action"
            aria-label={desktop ? '打开文件夹' : '添加位置'}
            title={desktop ? '打开文件夹' : '添加位置'}
            disabled={busy}
            onClick={onAdd}
          >
            {desktop ? <FolderOpen /> : <Plus />}
            <span>{desktop ? '打开文件夹' : '添加位置'}</span>
          </button>
        )}
      </div>
      <div className="toolbar-end">
        <div className="app-actions">
          <FullscreenButton scope="app" />
          <button
            className="icon-btn"
            aria-label="设置"
            title="设置（Ctrl + ,）"
            disabled={!onSettings}
            onClick={onSettings}
          >
            <Settings />
            <span>设置</span>
          </button>
        </div>
        {showPreviewFullscreen && <FullscreenButton scope="preview" />}
        {canPreview && (
          <button
            className="icon-btn"
            aria-label="预览栏"
            title={preview ? '关闭预览栏' : '打开预览栏'}
            aria-expanded={preview}
            onClick={onPreview}
          >
            <PanelRight />
          </button>
        )}
      </div>
    </header>
  )
}

export function FolderPreview({
  place,
  coverRules,
  openChild,
  playFolder,
  name,
  count,
  selected,
  canExpand,
  scanning,
  onExpand,
  onStop,
  onEnter,
  onClose,
}: {
  place?: Place
  coverRules: string
  openChild: (entry: Entry) => void
  playFolder: (items: Entry[]) => void
  name?: string
  count?: number
  selected: Entry | null
  canExpand: boolean
  scanning: boolean
  onExpand: (depth: number) => void
  onStop: () => void
  onEnter: () => void
  onClose: () => void
}) {
  const [depth, setDepth] = useState(1)
  const scanControls = (canExpand || scanning) && (
    <div className="scan-controls">
      {scanning ? (
        <button className="btn" onClick={onStop}>
          停止展开
        </button>
      ) : (
        <>
          <AppSelect
            aria-label="展开深度"
            value={depth}
            onChange={(e) => setDepth(Number(e.target.value))}
          >
            <option value={1}>1 层</option>
            <option value={2}>2 层</option>
            <option value={3}>3 层</option>
            <option value={Infinity}>全部层级</option>
          </AppSelect>
          <button className="btn" onClick={() => onExpand(depth)}>
            展开子目录
          </button>
        </>
      )}
    </div>
  )
  return (
    <div className="preview-content">
      <header className="pane-heading preview-heading">
        <span className={'file-icon' + (name ? ' folder' : '')}>
          {name ? <Folder /> : <PanelRightOpen />}
        </span>
        <div className="heading-text">
          <h2 title={name}>{name ?? '预览'}</h2>
          <small>
            {name ? (count === undefined ? '文件夹' : count + ' 个项目') : '文件查看器'}
          </small>
        </div>
        <button className="icon-btn" title="关闭预览栏" aria-label="关闭预览栏" onClick={onClose}>
          <X />
        </button>
      </header>
      <div className="folder-preview">
        {!selected && <PanelRightOpen size={36} />}
        {selected && place ? (
          <FolderOverview
            key={selected.url}
            coverRules={coverRules}
            place={place}
            folder={selected}
            open={openChild}
            feed={playFolder}
            enter={onEnter}
          >
            {scanControls}
          </FolderOverview>
        ) : (
          <>
            <p>
              单击文件在这里查看，双击或按 Enter 放大。
              <br />
              双击文件夹进入，点左侧目录树的箭头查看子目录。
            </p>
            {scanControls}
          </>
        )}
      </div>
    </div>
  )
}
