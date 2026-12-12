import { useLayoutEffect, useRef, useState } from 'react'
import { Image, Music2, Video } from 'lucide-react'
import type { FeedItem } from './useMediaFeed'

const rowHeight = 58
const buffer = 10

export function FeedPlaylist({
  items,
  current,
  onChoose,
  query,
  onQuery,
  more,
  scanningAll,
  onScan,
  onMore,
}: {
  items: FeedItem[]
  current?: FeedItem
  onChoose: (item: FeedItem) => void
  query: string
  onQuery: (value: string) => void
  more: boolean
  scanningAll: boolean
  onScan: () => void
  onMore: () => void
}) {
  const ref = useRef<HTMLDivElement>(null)
  const [window, setWindow] = useState({ top: 0, height: 700 })
  const active = current ? items.indexOf(current) : -1
  const offset = Math.floor(window.top / rowHeight)
  const start = Math.max(0, offset - buffer)
  const end = offset + Math.ceil(window.height / rowHeight) + buffer
  useLayoutEffect(() => {
    const node = ref.current!
    const measure = () => setWindow({ top: node.scrollTop, height: node.clientHeight })
    const observer = new ResizeObserver(measure)
    observer.observe(node)
    node.addEventListener('scroll', measure)
    return () => {
      observer.disconnect()
      node.removeEventListener('scroll', measure)
    }
  }, [])
  useLayoutEffect(() => {
    const node = ref.current!
    node.scrollTop = query ? 0 : Math.max(0, (active + 0.5) * rowHeight - node.clientHeight / 2)
    setWindow({ top: node.scrollTop, height: node.clientHeight })
  }, [active, query])
  return (
    <nav className="feed-list" aria-label="媒体播放列表">
      <input
        type="search"
        value={query}
        placeholder="搜索文件名或文件夹"
        aria-label="搜索播放列表"
        onChange={(event) => onQuery(event.target.value)}
      />
      <div
        className="playlist-rows"
        ref={ref}
        onScroll={(event) => {
          const node = event.currentTarget
          if (more && node.scrollTop + node.clientHeight >= node.scrollHeight - 3 * rowHeight)
            onMore()
        }}
      >
        <div style={{ height: rowHeight * items.length }}>
          <div style={{ paddingTop: start * rowHeight }}>
            {items.slice(start, end).map((item) => {
              const Icon = item.kind === 'image' ? Image : item.kind === 'video' ? Video : Music2
              return (
                <button
                  key={item.entry.url}
                  style={{ height: rowHeight }}
                  aria-current={item === current}
                  onClick={() => onChoose(item)}
                >
                  <Icon />
                  <span>
                    <strong>{item.entry.name}</strong>
                    <small>{item.folder}</small>
                  </span>
                </button>
              )
            })}
          </div>
        </div>
        {!items.length && <p>{more ? '搜索中…' : '没有匹配的媒体'}</p>}
      </div>
      {more && (
        <button className="scan-more" onClick={onScan}>
          {scanningAll ? '停止扫描' : '扫描全部子目录'}
        </button>
      )}
    </nav>
  )
}
