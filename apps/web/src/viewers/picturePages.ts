import type { Book, ChapterContent } from './book'
import type { PageLayout } from './progress'
import type { SpreadPreferences } from './spreadPreferences'
import type { PageInfo } from './textPages'
import { imageBounds, placeImage } from './imageCrop'
import { minSpreadWidth, showPair } from './readingLayout'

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

// Use the cropped aspect for pairing and fitting, but keep displaying the
// original decoded image so the analysis thumbnail never limits resolution.
function pictureSize(img: HTMLImageElement, index: number, crop: boolean) {
  const bounds = imageBounds(img, crop)
  const w = bounds.right - bounds.left, h = bounds.bottom - bounds.top
  const aspect = img.naturalWidth * w / (img.naturalHeight * h)
  return {
    aspect,
    display(height: number) {
      const width = height * aspect
      img.alt ||= '第 ' + (index + 1) + ' 页'
      placeImage(img, bounds, width, height)
      if (w === 1 && h === 1) return img
      const clip = document.createElement('div')
      clip.className = 'picture-crop'
      clip.style.width = width + 'px'
      clip.style.height = height + 'px'
      clip.append(img)
      return clip
    },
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
  refresh: () => void,
) {
  const chapter = book.chapters[index]
  let other: ChapterContent | undefined
  let requested: number | undefined
  let controller: AbortController | undefined
  const row = document.createElement('div')
  row.className = 'picture-spread'
  area.dataset.flow = 'pictures'
  area.replaceChildren(row)

  function requestPartner(partner: number | undefined) {
    if (requested === partner) return
    controller?.abort()
    other?.release()
    other = undefined
    requested = partner
    if (partner === undefined) return
    controller = new AbortController()
    const { signal } = controller
    void loadSection(book, partner, signal).then((page) => {
      if (signal.aborted || !page.picture) return page.release()
      other = page
      refresh()
    }).catch(() => { /* An unavailable partner must not hide the readable page. */ })
  }

  function layout(selection: PageLayout | 'scroll', { cover, gap, crop }: SpreadPreferences) {
    const mode = selection === 'scroll' ? 'auto' : selection
    if (!area.clientWidth || !area.clientHeight || area.closest('[inert]')) return
    const css = getComputedStyle(area)
    const width = area.clientWidth - parseFloat(css.paddingInlineStart) - parseFloat(css.paddingInlineEnd)
    const height = area.clientHeight - parseFloat(css.paddingTop) - parseFloat(css.paddingBottom)
    const partner = cover ? chapter.partnerWithCover : chapter.partner
    const pair = partner != null && mode !== 'single' && width >= minSpreadWidth(gap) &&
      (!(chapter.landscape || book.chapters[partner].landscape) || width > height)
    requestPartner(pair ? partner : undefined)
    const images = [pictureSize(picture, index, crop)]
    let first = index, last = index
    if (pair && other?.picture) {
      const facing = pictureSize(other.picture, partner, crop)
      if (showPair(mode, { width, height }, [images[0].aspect, facing.aspect], gap)) {
        first = Math.min(index, partner)
        last = Math.max(index, partner)
        if ((partner < index) !== book.rtl) images.unshift(facing)
        else images.push(facing)
      }
    }
    const available = width - (images.length - 1) * gap
    const h = Math.min(height, available / images.reduce((sum, image) => sum + image.aspect, 0))
    row.style.gap = gap + 'px'
    row.replaceChildren(...images.map((image) => image.display(h)))
    changed({ first: first + 1, last: last + 1, total: book.chapters.length })
  }

  return {
    layout,
    turn: () => false,
    dispose() {
      requestPartner(undefined)
      row.remove()
      delete area.dataset.flow
    },
  }
}
