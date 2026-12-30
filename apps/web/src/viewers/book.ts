import { boundedFile, MiB } from '../sources/boundedFile'
import type { Entry } from '../sources'
import { packageContents } from '../sources/packageContents'
import { documentInfo, openZip, type DocumentInfo, type Package } from './packages'

export const children = (node: Document | Element, name: string) => [
  ...node.getElementsByTagNameNS('*', name),
]
export function xml(source: string) {
  if (/<!ENTITY\b/i.test(source)) throw new Error('不支持自定义 XML 实体。')
  const doc = new DOMParser().parseFromString(
    source.replaceAll('&nbsp;', '\u00a0'),
    'application/xml',
  )
  if (doc.getElementsByTagName('parsererror').length) throw new Error('电子书正文或目录无法解析。')
  return doc
}

// Bind links to a book-local origin even for unpacked OPF packages.
export function resolve(path: string, ref: string) {
  if (/^(?:[a-z][a-z0-9+.-]*:|[\\/])/i.test(ref) || ref.includes('\\')) return ''
  try {
    const url = new URL(ref, new URL(path, 'https://book.invalid/'))
    const parts = url.pathname.slice(1).split('/').map(decodeURIComponent)
    if (
      url.origin !== 'https://book.invalid' ||
      parts.some((p) => !p || p === '.' || p === '..' || /[/\\\0]/.test(p))
    )
      return ''
    return parts.join('/')
  } catch {
    return ''
  }
}

export type Chapter = {
  path: string
  title: string
  fixed: boolean
  partner?: number
  partnerWithCover?: number
  landscape?: boolean
}

type Placement = 'single' | 'first' | 'last' | 'auto'

// Resolve the two cover choices once in spine order, including forced pages
// and breaks in mixed-layout books. Explicit sides take priority over a cover.
function pairChapters(chapters: Chapter[], sides: Placement[]) {
  const cover = chapters.length > 2 && sides[0] === 'auto' && sides[1] !== 'last'
  for (const key of ['partner', 'partnerWithCover'] as const) {
    const start = cover && key === 'partnerWithCover' ? 1 : 0
    for (let i = start; i + 1 < chapters.length; i++) {
      if (sides[i] === 'single' || sides[i] === 'last' ||
          sides[i + 1] === 'single' || sides[i + 1] === 'first') continue
      chapters[i][key] = i + 1
      chapters[i + 1][key] = i
      i++
    }
  }
}

export type ChapterContent = {
  content: HTMLElement
  release: () => void
  picture?: HTMLImageElement
}
export type Book = {
  title: string
  author?: string
  language?: string
  publisher?: string
  chapters: Chapter[]
  rtl: boolean
  files: string[]
  contents: DocumentInfo
  chapter: (
    path: string,
    signal: AbortSignal,
  ) => Promise<ChapterContent>
  close: () => void
}

export function resource(root: string, path: string) {
  const url = new URL(path.split('/').map(encodeURIComponent).join('/'), root)
  if (!/^https?:$/.test(url.protocol) || !url.href.startsWith(root))
    throw new Error('无效的书籍资源地址')
  return url.href
}

export async function openBook(entry: Entry, file: File, signal: AbortSignal): Promise<Book> {
  let pack: Package | undefined
  const root = entry.bookRoot
  const close = () => pack?.close()
  try {
    if (!root) pack = await openZip(file, signal)
    const members = new Map(pack?.items.map((item) => [item.path, item]))
    async function read(path: string, signal: AbortSignal, max = 6 * MiB) {
      signal.throwIfAborted()
      if (root)
        return boundedFile(
          { url: resource(root, path), name: path, directory: false, isolated: true },
          signal,
          max,
        )
      const item = members.get(path)
      if (!item) throw new Error('电子书缺少资源 ' + path)
      return item.read(signal, max)
    }
    let path = 'content.opf'
    if (!root) {
      const container = xml(await (await read('META-INF/container.xml', signal)).text())
      path = children(container, 'rootfile')[0]?.getAttribute('full-path') || ''
    }
    if (!path) throw new Error('找不到 EPUB 目录文件。')
    const opf = xml(await (root ? file : await read(path, signal)).text())
    const title = children(opf, 'title')[0]?.textContent?.trim() || entry.name
    const names = new Map<string, string>()
    const manifest = new Map<string, string>()
    let nav = ''
    let ncx = ''
    for (const item of children(opf, 'item')) {
      const target = resolve(path, item.getAttribute('href') || '')
      const id = item.getAttribute('id')
      if (!id || !target) continue
      names.set(id, target)
      const mediaType = item.getAttribute('media-type') ?? ''
      manifest.set(target, mediaType)
      if (item.getAttribute('properties')?.split(/\s+/).includes('nav')) nav = target
      if (mediaType === 'application/x-dtbncx+xml') ncx = target
    }
    const labels = new Map<string, string>()
    const toc = nav || ncx
    if (toc) {
      try {
        const source = xml(await (await read(toc, signal)).text())
        for (const link of children(source, nav ? 'a' : 'content')) {
          const href = link.getAttribute(nav ? 'href' : 'src')
          const target = href && resolve(toc, href)
          const label = (nav ? link : children(link.parentElement!, 'text')[0])?.textContent?.trim()
          if (target && label && !labels.has(target)) labels.set(target, label)
        }
      } catch {
        signal.throwIfAborted()
      }
    }
    const meta = (property: string) => children(opf, 'meta')
      .find((node) => node.getAttribute('property') === property)?.textContent?.trim()
    const fixed = meta('rendition:layout') === 'pre-paginated'
    const spread = meta('rendition:spread')
    const rtl = children(opf, 'spine')[0]?.getAttribute('page-progression-direction') === 'rtl'
    const chapters: Chapter[] = []
    const sides: Placement[] = []
    for (const ref of children(opf, 'itemref')) {
      const target = names.get(ref.getAttribute('idref') || '')
      if (!target) continue
      const props = (ref.getAttribute('properties') ?? '').split(/\s+/)
      const page = props.includes('rendition:layout-pre-paginated') ||
        (fixed && !props.includes('rendition:layout-reflowable'))
      const pairing = props.find((p) => p.startsWith('rendition:spread-'))?.slice('rendition:spread-'.length) ?? spread
      const item: Chapter = {
        path: target,
        title: labels.get(target) || target.split('/').at(-1)!.replace(/\.[^.]+$/, ''),
        fixed: page,
        landscape: pairing === 'landscape',
      }
      const side = props.find((p) => p.includes('page-spread-'))?.split('-').at(-1)
      if (!page || pairing === 'none' || side === 'center') sides.push('single')
      else if (side === 'left' || side === 'right') sides.push(side === (rtl ? 'right' : 'left') ? 'first' : 'last')
      else sides.push('auto')
      chapters.push(item)
    }
    if (!chapters.length) throw new Error('这本电子书没有可阅读的章节。')
    pairChapters(chapters, sides)
    const tags = new Set(
      'p div article section blockquote h1 h2 h3 h4 h5 h6 span b em i u strong small sub sup ul ol li figure figcaption table tr th td tbody thead ruby rt br pre code hr aside'.split(
        ' ',
      ),
    )
    async function chapter(path: string, abort: AbortSignal): Promise<ChapterContent> {
      const direct = /^image\/(?:png|jpeg|gif|webp|avif)$/.test(manifest.get(path) ?? '')
      const content = document.createElement('article')
      const urls: string[] = []
      const release = () => urls.forEach((url) => URL.revokeObjectURL(url))
      const images: { node: HTMLImageElement; path: string }[] = []
      // Check the original page, before sanitizing. A page with positioned
      // captions, background layers or vector art isn't a flattened picture.
      let simple = true
      let imageCount = 0
      let count = 0
      // Copy only reading content. Never mount book scripts, styles, event handlers or external URLs.
      function append(source: Element, target: HTMLElement, depth = 0) {
        if (depth > 80) return
        for (const node of source.childNodes) {
          if (++count > 60000) throw new Error('章节过大。')
          if (node.nodeType === Node.TEXT_NODE) {
            if (node.textContent?.trim()) simple = false
            target.append(node.textContent || '')
            continue
          }
          if (!(node instanceof Element)) continue
          const tag = node.localName.toLowerCase()
          if (!['div', 'figure', 'span', 'p', 'a', 'svg', 'g', 'img', 'image', 'br'].includes(tag))
            simple = false
          if (
            [
              'style',
              'script',
              'link',
              'iframe',
              'object',
              'form',
              'audio',
              'video',
              'embed',
            ].includes(tag)
          )
            continue
          if (tag === 'img' || tag === 'image') {
            imageCount++
            const ref =
              node.getAttribute('src') ||
              node.getAttribute('href') ||
              node.getAttribute('xlink:href')
            const src = ref && resolve(path, ref)
            if (
              !src ||
              !manifest.has(src) ||
              !/\.(?:png|jpe?g|gif|webp|avif|svg)$/i.test(src) ||
              images.length >= 64
            )
              continue
            const img = document.createElement('img')
            img.alt = node.getAttribute('alt') || ''
            if (node.id) img.dataset.anchor = node.id
            target.append(img)
            images.push({ node: img, path: src })
            continue
          }
          const el = document.createElement(tags.has(tag) ? tag : 'span')
          if (node.id) el.dataset.anchor = node.id
          if (tag === 'a') {
            const href = node.getAttribute('href') || ''
            const dest = resolve(path, href)
            if (href && chapters.some((ch) => ch.path === dest)) {
              el.dataset.chapter = dest
            const fragment = href.split('#')[1] || ''
            try { el.dataset.fragment = decodeURIComponent(fragment) }
            catch { el.dataset.fragment = fragment }
              el.tabIndex = 0
              el.setAttribute('role', 'link')
            }
          }
          append(node, el, depth + 1)
          target.append(el)
        }
      }
      if (direct) {
        const node = document.createElement('img')
        content.append(node)
        images.push({ node, path })
        imageCount++
      } else {
        const source = xml(await (await read(path, abort)).text())
        const body = children(source, 'body')[0] ?? source.documentElement
        append(body, content)
      }
      let total = 0
      try {
        for (const img of images) {
          if (total > 40 * MiB) break
          try {
            const blob = await read(img.path, abort, 12 * MiB)
            total += blob.size
            const type = img.path.toLowerCase().endsWith('.svg')
              ? 'image/svg+xml'
              : 'application/octet-stream'
            const url = URL.createObjectURL(blob.slice(0, blob.size, type))
            urls.push(url)
            img.node.src = url
          } catch {
            abort.throwIfAborted()
          }
        }
        abort.throwIfAborted()
        const picture = simple && imageCount === 1 && images.length === 1 ? images[0].node : undefined
        return { content, release, picture }
      } catch (err) {
        release()
        throw err
      }
    }
    signal.throwIfAborted()
    const files = [...manifest.keys()]
    return {
      title, chapters, rtl, chapter, files, close,
      contents: pack
        ? documentInfo(pack, packageContents(pack.items, { manifest }))
        : packageContents(files.map((path) => ({ path })), { manifest }),
      author: children(opf, 'creator').map((item) => item.textContent?.trim()).filter(Boolean).slice(0, 5).join('、'),
      language: children(opf, 'language')[0]?.textContent?.trim(),
      publisher: children(opf, 'publisher')[0]?.textContent?.trim(),
    }
  } catch (err) {
    close()
    throw err
  }
}
