import { formatOf, formats } from '../sources/fileQuery'
import { useEffect, useState } from 'react'
import { Clapperboard, FolderOpen } from 'lucide-react'
import { listEntries, type Entry, type Place } from '../sources'
import { mediaKind, readableSize, Thumbnail } from './Files'

export function FolderOverview({
  folder,
  place,
  open,
  feed,
  enter,
}: {
  folder: Entry
  place: Place
  open: (file: Entry) => void
  feed: (items: Entry[]) => void
  enter: () => void
}) {
  const [items, setItems] = useState<Entry[]>()
  const [error, setError] = useState('')
  useEffect(() => {
    const controller = new AbortController()
    const timer = setTimeout(() => {
      void listEntries(place, folder.url, controller.signal)
        .then((data) => {
          if (!controller.signal.aborted) setItems(data)
        })
        .catch(() => {
          if (!controller.signal.aborted) setError('无法读取文件夹内容')
        })
    }, 200)
    return () => {
      clearTimeout(timer)
      controller.abort()
    }
  }, [place, folder.url])
  const samples: Entry[] = []
  const counts: Record<string, number> = {
    图片: 0,
    视频: 0,
    音频: 0,
    文档: 0,
    压缩包: 0,
    其他: 0,
    子文件夹: 0,
  }
  let bytes = 0
  let known = true
  for (const file of items ?? []) {
    if (file.directory) {
      counts.子文件夹++
      continue
    }
    const kind = mediaKind(file.name)
    if ((kind === 'image' || kind === 'video') && samples.length < 12) samples.push(file)
    const format = file.bookRoot ? 'epub' : kind === 'other' ? formatOf(file.name) : undefined
    if (format)
      counts[{ archive: '压缩包', document: '文档', image: '图片' }[formats[format].group]]++
    else
      counts[
        (
          {
            image: '图片',
            video: '视频',
            audio: '音频',
            pdf: '文档',
            text: '文档',
            other: '其他',
          } as const
        )[kind]
      ]++
    if (file.size == null) known = false
    else bytes += file.size
  }
  return (
    <div className="folder-overview">
      <p role="status">
        {items
          ? items.length
            ? Object.entries(counts)
                .filter(([, n]) => n)
                .map(([type, n]) => type + ' ' + n)
                .join(' · ')
            : '空文件夹'
          : error || '正在读取…'}
      </p>
      {!!samples.length && (
        <div className="folder-samples">
          {samples.map((item) => (
            <button
              key={item.url}
              className="thumbnail"
              title={item.name}
              aria-label={'预览 ' + item.name}
              onClick={() => open(item)}
            >
              <Thumbnail entry={item} nearby="visible" allowOriginal />
            </button>
          ))}
        </div>
      )}
      <small>
        {items && known && !!bytes && '本层文件 ' + readableSize(bytes) + ' · '}
        {folder.modified && '修改于 ' + new Date(folder.modified).toLocaleString()}
      </small>
      <div className="folder-actions">
        <button className="btn primary" onClick={enter}>
          <FolderOpen />
          进入文件夹
        </button>
        {items && !!(samples.length || counts.音频 || counts.子文件夹) && (
          <button className="btn" onClick={() => feed(items)}>
            <Clapperboard />
            播放此文件夹
          </button>
        )}
      </div>
    </div>
  )
}
