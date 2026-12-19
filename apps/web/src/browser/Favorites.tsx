import { useState, type MouseEvent } from 'react'
import { ChevronRight, Star, StarOff, Trash2 } from 'lucide-react'
import { normalizeRemoteUrl, type Entry, type Place } from '../sources'
import { ContextMenu, type MenuPosition } from './FileMenu'
import { FileIcon } from './Files'

export function StarButton({
  active,
  onClick,
  label = active ? '取消收藏' : '收藏文件',
  disabled,
}: {
  active: boolean
  onClick: () => void
  label?: string
  disabled?: boolean
}) {
  return (
    <button
      type="button"
      className="icon-btn star-button"
      title={label}
      aria-label={label}
      aria-pressed={active}
      disabled={disabled}
      onClick={onClick}
    >
      <Star fill={active ? 'currentColor' : 'none'} />
    </button>
  )
}

type RemoteFavorite = { place: Place; name: string; url: string; directory: boolean }
const storageKey = 'view.favorites.v1'

function readFavorites(): RemoteFavorite[] {
  try {
    const list = JSON.parse(localStorage.getItem(storageKey) ?? '[]')
    return list.filter((item: RemoteFavorite) => {
      try {
        const { place, url, name, directory } = item
        const root = new URL(normalizeRemoteUrl(place.url))
        const target = new URL(url)
        return (
          ['hosted', 'autoindex', 'webdav'].includes(place.kind) &&
          typeof place.name === 'string' &&
          typeof name === 'string' &&
          typeof directory === 'boolean' &&
          !target.username &&
          !target.password &&
          target.origin === root.origin &&
          target.pathname.startsWith(root.pathname) &&
          (place.kind !== 'hosted' ||
            (target.origin === location.origin && root.pathname.startsWith('/files/')))
        )
      } catch {
        return false
      }
    })
  } catch {
    return []
  }
}

export function useRemoteFavorites(hosted: boolean, onError: (message: string) => void) {
  const [all, setAll] = useState(readFavorites)
  const items = all.filter((item) => (item.place.kind === 'hosted') === hosted)
  function save(next: RemoteFavorite[]) {
    try {
      localStorage.setItem(storageKey, JSON.stringify(next))
      setAll(next)
    } catch {
      onError('无法保存收藏，请检查浏览器存储权限或剩余空间。')
    }
  }
  function remove(item: RemoteFavorite) {
    save(all.filter((other) => other !== item))
  }
  const byUrl = new Map(items.map((item) => [item.place.kind + item.url, item]))
  function find(place: Place, entry: Entry) {
    return byUrl.get(place.kind + (entry.sourceUrl ?? entry.url))
  }
  function toggle(place: Place, entry: Entry) {
    const previous = find(place, entry)
    if (previous) return remove(previous)
    // Never persist a session handle or credentials.
    save([
      ...all,
      {
        place: { name: place.name, url: place.url, kind: place.kind },
        name: entry.name,
        url: entry.sourceUrl ?? entry.url,
        directory: entry.directory,
      },
    ])
  }
  return { items, find, toggle, remove }
}

export type FavoriteRow = {
  offline?: boolean
  id: string
  name: string
  path: string
  directory: boolean
  open: () => void
  remove: () => void
}

export type FavoriteMenuTarget = MenuPosition & { favoriteId: string }
export type FavoriteMenuHandler = (event: MouseEvent<HTMLElement>, id: string) => void

export function FavoriteMenu({
  target,
  items,
  close,
}: {
  target: FavoriteMenuTarget
  items: FavoriteRow[]
  close: () => void
}) {
  const item = items.find((row) => row.id === target.favoriteId)
  if (!item) return null
  return (
    <ContextMenu target={target} name={item.name} close={close}>
      <button
        role="menuitem"
        onClick={() => {
          close()
          item.remove()
        }}
      >
        <StarOff />
        取消收藏
      </button>
    </ContextMenu>
  )
}

export function Favorites({ items, onMenu }: { items: FavoriteRow[]; onMenu: FavoriteMenuHandler }) {
  const [confirm, setConfirm] = useState('')
  if (!items.length)
    return (
      <div className="empty-state">
        <Star size={32} className="empty-icon" />
        <h2>还没有收藏</h2>
        <p>点文件或文件夹旁的星标，就能从这里再次打开。</p>
      </div>
    )
  return (
    <div className="location-grid favorites">
      {items.map((item) => (
        <div
          className="location-card"
          key={item.id}
          onContextMenu={item.offline ? undefined : (event) => onMenu(event, item.id)}
        >
          <button className="location-open" title={item.path} onClick={item.open}>
            <FileIcon entry={{ name: item.name, directory: item.directory, url: item.id }} />
            <span>
              <strong>{item.name}</strong>
              <small>{item.path}</small>
            </span>
            <ChevronRight size={16} />
          </button>
          {item.offline ? (
            confirm === item.id ? (
              <>
                <button className="text-btn" onClick={() => setConfirm('')}>
                  取消
                </button>
                <button
                  className="btn"
                  onClick={() => {
                    setConfirm('')
                    item.remove()
                  }}
                >
                  确认移除
                </button>
              </>
            ) : (
              <button
                className="icon-btn"
                title="移除离线副本"
                aria-label={'移除离线副本 ' + item.name}
                onClick={() => setConfirm(item.id)}
              >
                <Trash2 />
              </button>
            )
          ) : (
            <StarButton active onClick={item.remove} />
          )}
        </div>
      ))}
    </div>
  )
}
