import type { PageLayout } from './progress'

export type Size = { width: number; height: number }

const minPageWidth = 240
export const minSpreadWidth = (gap: number) => minPageWidth * 2 + gap

// Anchor pairs to the document, never to the direction of travel or the last
// single page shown in a narrow pane. A two-page document is always a pair.
export function facingPages(page: number, count: number, cover: boolean) {
  const start = cover && count > 2 ? 2 : 1
  if (page < start) return [page]
  const first = page - (page - start) % 2
  return first < count ? [first, first + 1] : [first]
}

// Archive quick preview and the image browser both keep the selected file
// as the target, even when it moves to the right side of a pair.
export function photoPages<T>(items: T[], index: number, dual: boolean, cover: boolean) {
  const [first, last = first] = dual ? facingPages(index + 1, items.length, cover) : [index + 1]
  const companionFirst = first < index + 1
  const companion = first === last ? undefined : items[(companionFirst ? first : last) - 1]
  const before = dual && first > 1 ? facingPages(first - 1, items.length, cover)[0] - 1 : first - 2
  return { first, last, companion, companionFirst, before, after: last }
}

export function showPair(layout: PageLayout, size: Size, ratios: number[], gap: number) {
  if (layout === 'single' || ratios.length !== 2 || size.height <= 0) return false
  const height = (size.width - gap) / (ratios[0] + ratios[1])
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
