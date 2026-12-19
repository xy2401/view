import type { Book, ChapterContent } from './book'
import type { PageLayout } from './progress'
import type { PageInfo } from './textPages'
import { gutter, minSpreadWidth, showPair } from './readingLayout'

export async function loadSection(book: Book, index: number, signal: AbortSignal) {
  const result = await book.chapter(book.chapters[index].path, signal)
  try {
    await Promise.all([...result.content.querySelectorAll('img')].map((img) => img.decode().catch(() => {})))
    signal.throwIfAborted()
    if (result.picture && !result.picture.naturalWidth) result.picture = undefined
    return result
  } catch (error) {
    result.release()
    throw error
  }
}

// Fixed-layout reading order entries each represent one page. Only combine
// flattened pictures, never turn a reflowable chapter into a picture spread.
export function picturePages(
  area: HTMLElement,
  book: Book,
  index: number,
  picture: HTMLImageElement,
  changed: (info: PageInfo) => void,
) {
  const { partner, landscape } = book.chapters[index]
  let other: ChapterContent | undefined
  let requested = false
  let mode: PageLayout = 'auto'
  const controller = new AbortController()
  const row = document.createElement('div')
  row.className = 'picture-spread'
  row.style.gap = gutter + 'px'
  area.dataset.flow = 'pictures'
  area.replaceChildren(row)

  function layout(selection: PageLayout | 'scroll') {
    mode = selection === 'scroll' ? 'auto' : selection
    if (!area.clientWidth || !area.clientHeight || area.closest('[inert]')) return
    const css = getComputedStyle(area)
    const width = area.clientWidth - parseFloat(css.paddingInlineStart) - parseFloat(css.paddingInlineEnd)
    const height = area.clientHeight - parseFloat(css.paddingTop) - parseFloat(css.paddingBottom)
    const ratio = (img: HTMLImageElement) => img.naturalWidth / img.naturalHeight
    const images = [picture]
    let first = index, last = index
    if (partner != null && mode !== 'single' && width >= minSpreadWidth &&
        (!(landscape || book.chapters[partner].landscape) || width > height)) {
      if (!requested) {
        requested = true
        void loadSection(book, partner, controller.signal).then((page) => {
          if (controller.signal.aborted || !page.picture) return page.release()
          other = page
          layout(mode)
        }).catch(() => { /* An unavailable partner must not hide the readable page. */ })
      }
      if (other?.picture && showPair(mode, { width, height }, [ratio(picture), ratio(other.picture)])) {
        first = Math.min(index, partner)
        last = Math.max(index, partner)
        if ((partner < index) !== book.rtl) images.unshift(other.picture)
        else images.push(other.picture)
      }
    }
    const available = width - (images.length - 1) * gutter
    const h = Math.min(height, available / images.reduce((sum, image) => sum + ratio(image), 0))
    for (const img of images) {
      const number = img === picture ? index : partner!
      img.style.width = h * ratio(img) + 'px'
      img.style.height = h + 'px'
      img.alt ||= '第 ' + (number + 1) + ' 页'
    }
    row.replaceChildren(...images)
    changed({ first: first + 1, last: last + 1, total: book.chapters.length })
  }

  return {
    layout,
    turn: () => false,
    dispose() {
      controller.abort()
      other?.release()
      row.remove()
      delete area.dataset.flow
    },
  }
}
