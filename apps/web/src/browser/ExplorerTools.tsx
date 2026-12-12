import { useState } from 'react'
import {
  ArrowUp,
  ArrowLeft,
  ArrowRight,
  File,
  Folder,
  FolderOpen,
  PanelLeft,
  PanelRight,
  PanelRightOpen,
  Plus,
  RefreshCw,
  X,
} from 'lucide-react'
import type { Entry } from '../sources'
import { addressOf, type Directory } from './navigation'

export function ExplorerTools({
  directory,
  desktop,
  hosted,
  busy,
  locked,
  sources,
  preview,
  canPreview,
  onSources,
  onPreview,
  onOpenFile,
  onAdd,
  onAddress,
  onUp,
  onBack,
  onForward,
  onRefresh,
}: {
  directory: Directory | null
  desktop: boolean
  hosted: boolean
  busy: boolean
  locked: boolean
  sources: boolean
  preview: boolean
  canPreview: boolean
  onSources: () => void
  onPreview: () => void
  onOpenFile: () => void
  onAdd: () => void
  onAddress: (address: string) => void
  onUp: () => void
  onBack?: () => void
  onForward?: () => void
  onRefresh: () => void
}) {
  const address = directory ? addressOf(directory) : ''
  const [draft, setDraft] = useState<string | null>(null)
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
      <form
        className="addressbar"
        onSubmit={(e) => {
          e.preventDefault()
          const next = (draft ?? address).trim()
          if (next) {
            onAddress(next)
            setDraft(null)
          }
        }}
      >
        <label>
          <FolderOpen size={16} />
          <input
            aria-label="地址栏"
            disabled={locked}
            spellCheck={false}
            autoComplete="off"
            placeholder={
              desktop
                ? '输入本地文件夹路径，或选择文件夹'
                : hosted
                  ? '输入已共享的目录地址'
                  : '输入 HTTP 或 WebDAV 目录地址'
            }
            value={draft ?? address}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Escape') {
                e.preventDefault()
                setDraft(null)
                e.currentTarget.blur()
              }
            }}
          />
        </label>
        <button className="btn primary" disabled={locked || busy || !(draft ?? address).trim()}>
          前往
        </button>
      </form>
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
    </header>
  )
}

export function FolderPreview({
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
  return (
    <div className="preview-content">
      <header className="pane-heading">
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
        {selected ? <FolderOpen size={42} /> : <PanelRightOpen size={40} />}
        <h2>{selected?.name ?? '选择文件进行预览'}</h2>
        {selected ? (
          <button className="btn primary" onClick={onEnter}>
            <FolderOpen />
            进入文件夹
          </button>
        ) : (
          <p>
            单击文件在这里查看，双击或按 Enter 放大。
            <br />
            点击文件夹旁的箭头可以展开子目录。
          </p>
        )}
        {(canExpand || scanning) && (
          <div className="scan-controls">
            {scanning ? (
              <button className="btn" onClick={onStop}>
                停止展开
              </button>
            ) : (
              <>
                <select
                  aria-label="展开深度"
                  value={depth}
                  onChange={(e) => setDepth(Number(e.target.value))}
                >
                  <option value={1}>1 层</option>
                  <option value={2}>2 层</option>
                  <option value={3}>3 层</option>
                  <option value={Infinity}>全部层级</option>
                </select>
                <button className="btn" onClick={() => onExpand(depth)}>
                  展开子目录
                </button>
              </>
            )}
          </div>
        )}
      </div>
    </div>
  )
}
