import { useEffect, useState } from 'react'
import { ChevronRight, History, X } from 'lucide-react'
import type { Entry, Place } from '../sources'
import { FileIcon } from './Files'
import { isVirtual } from '../sources/browserFiles'
import { addressOf, type Directory } from './navigation'
import type { TreeRow } from './useTree'

export type RecentItem = {
  kind: Place['kind']
  folder: string
  name: string
  file?: string
  time: number
}

function read(key: string): RecentItem[] {
  try {
    const items = JSON.parse(localStorage.getItem(key) ?? '[]')
    return items
      .filter(
        (v: RecentItem) =>
          v &&
          typeof v.folder === 'string' &&
          typeof v.name === 'string' &&
          Number.isFinite(v.time) &&
          ['local', 'webdav', 'autoindex', 'hosted'].includes(v.kind) &&
          (!v.file || typeof v.file === 'string'),
      )
      .slice(0, 60)
  } catch {
    return []
  }
}

function id(item: RecentItem) {
  return JSON.stringify([item.kind, item.folder, item.file])
}

export function useRecent(
  mode: string | null,
  directory: Directory | null,
  file: Entry | null,
  row: TreeRow | undefined,
  ready: boolean,
) {
  const key = 'view.recent.' + mode + '.v1'
  const [items, setItems] = useState<RecentItem[]>([])
  useEffect(() => setItems(read(key)), [key])
  function save(next: RecentItem[]) {
    setItems(next)
    try {
      localStorage.setItem(key, JSON.stringify(next))
    } catch {
      /* Private browsing. */
    }
  }
  const parent = row?.parents.at(-1)?.url
  useEffect(() => {
    if (!mode || !directory || !ready || isVirtual(directory.place)) return
    const kind = directory.place.kind
    const folder = addressOf({
      ...directory,
      trail: [...directory.trail, ...(file && row ? row.parents : [])],
    })
    const target = file ? (kind === 'local' ? file.name : (file.sourceUrl ?? file.url)) : undefined
    if (kind !== 'local' && (new URL(folder).search || (target && new URL(target).search))) return
    const item = {
      kind,
      folder,
      name: file?.name ?? directory.trail.at(-1)!.name,
      file: target,
      time: Date.now(),
    }
    save([item, ...read(key).filter((r) => id(r) !== id(item))].slice(0, 60))
  }, [key, mode, directory, file, parent, ready])
  return {
    items,
    remove: (item: RecentItem) => save(items.filter((r) => r !== item)),
    clear: () => save([]),
  }
}

export function Recent({
  items,
  onOpen,
  onRemove,
  onClear,
}: {
  items: RecentItem[]
  onOpen: (item: RecentItem) => void
  onRemove: (item: RecentItem) => void
  onClear: () => void
}) {
  const [confirming, setConfirming] = useState(false)
  return (
    <>
      <div className="history-tools">
        <span>
          {confirming
              ? '清除本机浏览历史、目录位置、阅读和播放进度？查看器设置会保留。'
            : '最近打开的文件和目录 · 仅保存在本机'}
        </span>
        {confirming && (
          <button className="text-btn" onClick={() => setConfirming(false)}>
            取消
          </button>
        )}
        <button
          className="btn"
          onClick={() => {
            if (confirming) {
              onClear()
              setConfirming(false)
            } else setConfirming(true)
          }}
        >
          {confirming ? '确认清除' : '清除历史'}
        </button>
      </div>
      {!items.length && (
        <div className="empty-state">
          <History />
          <h2>暂无浏览历史</h2>
        </div>
      )}
      <div className="location-grid">
        {items.map((item) => (
          <div key={id(item)} className="location-card">
            <button className="location-open" title={item.folder} onClick={() => onOpen(item)}>
              <FileIcon entry={{ name: item.name, url: item.folder, directory: !item.file }} />
              <span>
                <strong>{item.name}</strong>
                <small>{item.folder}</small>
                <small>{new Date(item.time).toLocaleString()}</small>
              </span>
              <ChevronRight size={16} />
            </button>
            <button
              className="icon-btn remove-place"
              aria-label={'移除历史 ' + item.name}
              onClick={() => onRemove(item)}
            >
              <X />
            </button>
          </div>
        ))}
      </div>
    </>
  )
}
