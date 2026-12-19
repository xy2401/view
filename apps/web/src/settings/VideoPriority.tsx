import { useState } from 'react'
import { ChevronLeft, ChevronRight, GripVertical } from 'lucide-react'
import { engineNames, type VideoOrder } from './videoEngines'

function move(order: VideoOrder, from: number, to: number): VideoOrder {
  if (from === to) return order
  const next = [...order]
  const [engine] = next.splice(from, 1)
  next.splice(to, 0, engine)
  return next
}

type Drag = { pointer: number; from: number; startX: number; step: number; position: number }

export function VideoPriority({ order, onChange }: {
  order: VideoOrder
  onChange: (order: VideoOrder) => void
}) {
  const [drag, setDrag] = useState<Drag>()
  const preview = drag ? move(order, drag.from, Math.round(drag.position)) : order

  return (
    <ol
      className="video-order"
      aria-label="视频播放优先级"
      onPointerMove={(event) => {
        if (drag?.pointer !== event.pointerId) return
        const position = drag.from + (event.clientX - drag.startX) / drag.step
        setDrag({ ...drag, position: Math.max(0, Math.min(order.length - 1, position)) })
      }}
      onPointerUp={(event) => {
        if (drag?.pointer !== event.pointerId) return
        setDrag(undefined)
        if (preview !== order) onChange(preview)
      }}
      onLostPointerCapture={() => setDrag(undefined)}
    >
      {preview.map((engine, index) => {
        const name = engineNames[engine]
        const held = drag && engine === order[drag.from]
        return (
          <li key={engine} aria-label={name} data-dragging={held || undefined}
            style={held ? { transform: `translateX(${(drag.position - index) * drag.step}px)` } : undefined}>
            <span className="video-order-handle" title={'左右拖动调整' + name + '的优先级'}
              onPointerDown={(event) => {
                if (event.button !== 0 || !event.isPrimary || order.length < 2) return
                const list = event.currentTarget.closest('ol')!
                // Measure the distance between slots, including the responsive gap.
                const step = list.children[1].getBoundingClientRect().left - list.children[0].getBoundingClientRect().left
                list.setPointerCapture(event.pointerId)
                setDrag({ pointer: event.pointerId, from: index, startX: event.clientX, step, position: index })
              }}>
              <GripVertical size={16} />
              <span className="video-rank">{index + 1}</span>
              <span>{name}</span>
              {index === 0 && <small>首选</small>}
            </span>
            <button type="button" aria-label={'左移 ' + name} title="左移，提高优先级" disabled={index === 0}
              onClick={() => onChange(move(order, index, index - 1))}>
              <ChevronLeft />
            </button>
            <button type="button" aria-label={'右移 ' + name} title="右移，降低优先级" disabled={index === order.length - 1}
              onClick={() => onChange(move(order, index, index + 1))}>
              <ChevronRight />
            </button>
          </li>
        )
      })}
    </ol>
  )
}
