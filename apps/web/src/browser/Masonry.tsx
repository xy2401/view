import { useState, type CSSProperties, type ReactNode } from 'react'
import type { TreeRow } from './useTree'

// Work in small, independent groups so loading a thumbnail far down the page
// cannot reshuffle earlier photos. Unknown dimensions start square and are kept
// after the lazy loader releases the image.
export function MasonryBlock({
  rows,
  columns,
  ratios,
  render,
}: {
  rows: TreeRow[]
  columns: number
  ratios: Map<string, number>
  render: (
    row: TreeRow,
    style: CSSProperties,
    onRatio: (heightOverWidth: number) => void,
  ) => ReactNode
}) {
  const [, redraw] = useState(0)
  const heights = Array<number>(Math.min(columns, rows.length)).fill(0)
  const tiles = rows.map((row) => {
    const column = heights.indexOf(Math.min(...heights))
    const height = ratios.get(row.entry.url) ?? 1
    const top = heights[column]
    heights[column] += height
    return { row, column, top, height }
  })

  // Pack into the shortest column, then scale each whole column to the same
  // height. Its width is the reciprocal of its stack height at unit width.
  // This closes the bottom edge without cropping images or adding spacers.
  const edges = [0]
  for (const height of heights) edges.push(edges[edges.length - 1] + 1 / height)
  const width = edges[edges.length - 1]
  return (
    <div className="masonry-block" style={{ aspectRatio: width }}>
      {tiles.map(({ row, column, top, height }) => {
        const style = {
          left: (100 * edges[column]) / width + '%',
          right: 100 * (1 - edges[column + 1] / width) + '%',
          top: (100 * top) / heights[column] + '%',
          bottom: 100 * (1 - (top + height) / heights[column]) + '%',
        }
        return render(row, style, (ratio) => {
          const url = row.entry.url
          if (ratios.get(url) !== ratio) {
            ratios.set(url, ratio)
            redraw((n) => n + 1)
          }
        })
      })}
    </div>
  )
}

// Rows have different heights, so moving by a fixed number of items can skip
// the photo directly above or below. Prefer the closest edge in the key direction.
export function masonryNeighbor(
  buttons: HTMLButtonElement[],
  current: HTMLButtonElement,
  key: string,
) {
  const vertical = key === 'ArrowUp' || key === 'ArrowDown'
  const forward = key === 'ArrowRight' || key === 'ArrowDown'
  const start = vertical ? 'top' : 'left'
  const end = vertical ? 'bottom' : 'right'
  const crossStart = vertical ? 'left' : 'top'
  const crossEnd = vertical ? 'right' : 'bottom'
  const origin = current.getBoundingClientRect()
  const center = (origin[crossStart] + origin[crossEnd]) / 2
  let best: HTMLButtonElement | undefined
  let distance = Infinity
  for (const button of buttons) {
    if (button === current) continue
    const rect = button.getBoundingClientRect()
    const gap = forward ? rect[start] - origin[end] : origin[start] - rect[end]
    if (gap < -1) continue
    const offset = Math.max(0, rect[crossStart] - center, center - rect[crossEnd])
    const score = gap + 2 * offset
    if (score < distance) {
      distance = score
      best = button
    }
  }
  return best
}
