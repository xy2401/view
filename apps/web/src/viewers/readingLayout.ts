import type { PageLayout } from './progress'

export type Size = { width: number; height: number }

export const gutter = 4
const minPageWidth = 240
export const minSpreadWidth = minPageWidth * 2 + gutter

// Use the original pairing on both forward and backward navigation. A cover
// stands alone, except that a two-page document can show both pages together.
export function facingPages(page: number, count: number) {
  if (count === 2) return [1, 2]
  if (page === 1) return [page]
  const first = page - page % 2
  return first < count ? [first, first + 1] : [first]
}

export function showPair(layout: PageLayout, size: Size, ratios: number[]) {
  if (layout === 'single' || ratios.length !== 2 || size.height <= 0) return false
  const height = (size.width - gutter) / (ratios[0] + ratios[1])
  // In auto, two full-height pages must fit. A manual spread may shrink,
  // but neither page should end up narrower than a small preview pane.
  return height * Math.min(...ratios) >= minPageWidth &&
    (layout === 'double' || height >= size.height)
}

export function columnCount(layout: PageLayout, width: number, font: number, gap: number) {
  // Measure text space in em so increasing the font can also reduce the column count.
  const minimum = layout === 'double' ? 14 : 22
  return layout !== 'single' && width >= minimum * font * 2 + gap ? 2 : 1
}
