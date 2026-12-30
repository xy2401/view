import type { ReadingOptions, PageLayout } from './progress'
import { columnCount } from './readingLayout'
import type { SpreadPreferences } from './spreadPreferences'

type Location = NonNullable<ReadingOptions['location']>
export type TextPosition = { location?: Location; fraction: number }
export type PageInfo = { first: number; last: number; total: number }

// The sanitized article stays mounted while changing the view. Only the current
// chapter is indexed. Empty lines and images are positions too (e.g. a title page).
function positions(article: HTMLElement) {
  const points: (Text | HTMLElement)[] = []
  const walker = document.createTreeWalker(article, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT)
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if ((node instanceof Text && /\S/.test(node.data)) || node instanceof HTMLImageElement || node instanceof HTMLBRElement)
      points.push(node)
  }
  const range = document.createRange()
  function rect(index: number, offset: number) {
    const node = points[index]
    if (!node) return
    if (!(node instanceof Text)) return node.getBoundingClientRect()
    if (offset < 0 || offset >= node.length) return
    range.setStart(node, offset)
    range.setEnd(node, offset + 1)
    return range.getClientRects()[0]
  }
  // Binary search by the last rendered character, then inside the matching
  // text node. A single paragraph may span hundreds of screens.
  function firstVisible(before: (r: DOMRect) => boolean): Location | undefined {
    let low = 0
    let high = points.length
    while (low < high) {
      const mid = (low + high) >>> 1
      const node = points[mid]
      const r = rect(mid, node instanceof Text ? node.length - 1 : 0)
      if (r && !before(r)) high = mid
      else low = mid + 1
    }
    const node = points[low]
    if (!node) return
    let start = 0
    if (node instanceof Text) {
      let end = node.length - 1
      while (start < end) {
        const mid = (start + end) >>> 1
        const r = rect(low, mid)
        if (r && !before(r)) end = mid
        else start = mid + 1
      }
    }
    return { node: low, offset: start }
  }
  function startOf(element: Element): Location | undefined {
    const node = points.findIndex((point) => element.contains(point))
    return node < 0 ? undefined : { node, offset: 0 }
  }
  return { rect, firstVisible, startOf }
}

export function textPages(
  area: HTMLElement,
  article: HTMLElement,
  initial: TextPosition & { fragment?: string; end?: boolean },
  changed: (position: TextPosition, info: PageInfo | undefined) => void,
) {
  const viewport = document.createElement('div')
  viewport.className = 'reader-viewport'
  viewport.append(article)
  area.replaceChildren(viewport)
  const points = positions(article)
  let current: TextPosition = initial
  let fragment = initial.fragment
  let atEnd = initial.end
  let columns = 0
  let total = 1
  let first = 0
  let stride = 0
  let top = 0
  let signature = ''

  function remember(explicit?: Location) {
    const box = viewport.getBoundingClientRect()
    const edge = area.getBoundingClientRect().top
    const location = explicit ?? points.firstVisible((r) =>
      columns ? r.right <= box.left + 0.5 : r.bottom <= edge + 0.5,
    )
    if (location && !columns) {
      const r = points.rect(location.node, location.offset)
      if (r) location.inset = r.top - box.top - area.scrollTop
    }
    const fraction = columns ? first / total : area.scrollTop / Math.max(1, area.scrollHeight - area.clientHeight)
    current = { location, fraction: Math.max(0, Math.min(0.999, fraction)) }
  }

  function show(page: number, keepLocation: boolean, explicit?: Location) {
    first = Math.floor(Math.min(total - 1, Math.max(0, page)) / columns) * columns
    // A translated strip can show an unpaired last column with a blank right
    // side. A scrollLeft clamped to scrollWidth would repeat the previous page.
    article.style.transform = 'translateX(' + (-stride * first) + 'px)'
    if (!keepLocation) remember(explicit)
    changed(current, { first: first + 1, last: Math.min(first + columns, total), total })
  }

  function scroll() {
    if (columns || top === area.scrollTop || !area.clientWidth || area.closest('[inert]')) return
    top = area.scrollTop
    remember()
    changed(current, undefined)
  }
  area.addEventListener('scroll', scroll)

  function layout(mode: PageLayout | 'scroll', { gap }: SpreadPreferences, force = false) {
    if (!area.clientWidth || !area.clientHeight || area.closest('[inert]')) return
    const css = getComputedStyle(area)
    const next = [mode, gap, area.clientWidth, area.clientHeight, css.font, css.lineHeight, css.fontFamily, css.fontSize].join('/')
    if (!force && next === signature) return
    signature = next
    area.dataset.flow = mode === 'scroll' ? 'scroll' : 'paged'
    const width = Math.floor(area.clientWidth - parseFloat(css.paddingLeft) - parseFloat(css.paddingRight))
    const font = parseFloat(css.fontSize)
    columns = mode === 'scroll' ? 0 : columnCount(mode, width, font, gap)
    article.style.removeProperty('transform')
    if (columns) {
      const column = Math.max(1, Math.min(Math.floor((width + gap) / columns) - gap, Math.round(36 * font)))
      stride = column + gap
      viewport.style.width = columns * stride - gap + 'px'
      article.style.columnCount = String(columns)
      article.style.columnGap = gap + 'px'
      article.style.columnRuleStyle = gap ? '' : 'none'
      article.style.setProperty('--column-height', viewport.clientHeight + 'px')
      // scrollWidth has at least the viewport width, even with a single short page.
      total = Math.max(1, Math.round((article.scrollWidth + gap) / stride))
      if (total === 2 && columns === 2) {
        const range = document.createRange()
        range.selectNodeContents(article)
        if (range.getBoundingClientRect().right <= viewport.getBoundingClientRect().left + column + 1) total = 1
      }
    } else {
      viewport.style.removeProperty('width')
      article.style.removeProperty('column-count')
      article.style.removeProperty('column-gap')
      article.style.removeProperty('column-rule-style')
      article.style.removeProperty('--column-height')
    }
    const link = fragment && [...article.querySelectorAll<HTMLElement>('[data-anchor]')]
      .find((element) => element.dataset.anchor === fragment)
    const explicit = link ? points.startOf(link) : undefined
    const saved = current.location
    const target = (link && link.getClientRects()[0]) || (saved && points.rect(saved.node, saved.offset))
    const box = viewport.getBoundingClientRect()
    if (columns) {
      area.scrollTop = 0
      const page = target ? Math.floor((target.left - box.left + 0.5) / stride) : current.fraction * total
      show(atEnd ? total - 1 : page, !!target && !link, explicit)
    } else {
      const max = Math.max(0, area.scrollHeight - area.clientHeight)
      const inset = link ? 0 : (saved?.inset ?? 0)
      area.scrollTop = atEnd ? max : target ? target.top - box.top - inset : max * current.fraction
      top = area.scrollTop
      if (!target || link) remember(explicit)
      changed(current, undefined)
    }
    fragment = undefined
    atEnd = false
  }

  function turn(direction: number) {
    if (!columns) return false
    const next = first + direction * columns
    if (next < 0 || next >= total) return false
    show(next, false)
    return true
  }
  return {
    layout, turn,
    dispose() {
      area.removeEventListener('scroll', scroll)
      viewport.remove()
      delete area.dataset.flow
    },
  }
}
