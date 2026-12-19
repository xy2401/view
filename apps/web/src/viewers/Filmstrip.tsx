import { useEffectEvent, useLayoutEffect, useRef, useState } from 'react'
import type { Entry } from '../sources'
import { Thumbnail, mediaKind } from '../browser/Files'

const pitch = 68
function firstVisible(offset: number) {
  return Math.max(0, Math.floor(offset / pitch) - 3)
}

export function Filmstrip({
  entries,
  index,
  last,
  vertical,
  choose,
}: {
  entries: Entry[]
  index: number
  last: number
  vertical: boolean
  choose: (index: number) => void
}) {
  const ref = useRef<HTMLDivElement>(null)
  const scroll = vertical ? 'scrollTop' : 'scrollLeft'
  const [first, setFirst] = useState(Math.max(0, index - 9))
  const center = useEffectEvent(() => {
    const node = ref.current
    if (!node) return
    const extent = vertical ? node.clientHeight : node.clientWidth
    node[scroll] = ((index + last + 1) * pitch - extent) / 2
    setFirst(firstVisible(node[scroll]))
  })
  useLayoutEffect(() => {
    center()
  }, [index, last, entries.length, vertical])
  useLayoutEffect(() => {
    const node = ref.current
    if (!node) return
    const observer = new ResizeObserver(center)
    observer.observe(node)
    const wheel = (e: WheelEvent) => {
      if (e.ctrlKey || !e.deltaY) return
      e.preventDefault()
      e.stopPropagation()
      node[scroll] += e.deltaY
    }
    node.addEventListener('wheel', wheel, { passive: false })
    return () => {
      observer.disconnect()
      node.removeEventListener('wheel', wheel)
    }
  }, [entries.length, scroll])
  if (entries.length < 2) return null
  return (
    <div
      className="filmstrip"
      ref={ref}
      role="navigation"
      aria-label="全屏胶片栏"
      data-no-hover
      onScroll={(e) => setFirst(firstVisible(e.currentTarget[scroll]))}
    >
      <div
        style={
          vertical
            ? { height: entries.length * pitch, paddingTop: first * pitch }
            : { width: entries.length * pitch, paddingLeft: first * pitch }
        }
      >
        {entries.slice(first, first + 22).map((entry, offset) => (
          <button
            key={entry.url}
            aria-current={first + offset === index}
            data-facing={(last !== index && first + offset === last) || undefined}
            title={entry.name}
            aria-label={'跳到 ' + entry.name}
            onClick={() => choose(first + offset)}
          >
            <Thumbnail
              entry={entry}
              siblings={entries}
              nearby="visible"
              allowOriginal={mediaKind(entry) === 'image' || entry.url.startsWith('blob:')}
            />
          </button>
        ))}
      </div>
    </div>
  )
}
