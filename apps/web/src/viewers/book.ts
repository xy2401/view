import { boundedFile, MiB } from '../sources/boundedFile'
import type { Entry } from '../sources'
import { openZip, type Package } from './packages'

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

export type Chapter = { path: string; title: string }
export type Book = {
  title: string
  author?: string
  language?: string
  publisher?: string
  chapters: Chapter[]
  files: string[]
  chapter: (
    path: string,
    signal: AbortSignal,
  ) => Promise<{ content: HTMLElement; release: () => void }>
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
    const allowed = new Set<string>()
    let nav = ''
    let ncx = ''
    for (const item of children(opf, 'item')) {
      const target = resolve(path, item.getAttribute('href') || '')
      const id = item.getAttribute('id')
      if (!id || !target) continue
      names.set(id, target)
      allowed.add(target)
      if (item.getAttribute('properties')?.split(/\s+/).includes('nav')) nav = target
      if (item.getAttribute('media-type') === 'application/x-dtbncx+xml') ncx = target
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
    const chapters: Chapter[] = []
    for (const ref of children(opf, 'itemref')) {
      const target = names.get(ref.getAttribute('idref') || '')
      if (target)
        chapters.push({
          path: target,
          title:
            labels.get(target) ||
            target
              .split('/')
              .at(-1)!
              .replace(/\.[^.]+$/, ''),
        })
    }
    if (!chapters.length) throw new Error('这本电子书没有可阅读的章节。')
    const tags = new Set(
      'p div article section blockquote h1 h2 h3 h4 h5 h6 span b em i u strong small sub sup ul ol li figure figcaption table tr th td tbody thead ruby rt br pre code hr aside'.split(
        ' ',
      ),
    )
    async function chapter(path: string, abort: AbortSignal) {
      const source = xml(await (await read(path, abort)).text())
      const body = children(source, 'body')[0] ?? source.documentElement
      const content = document.createElement('article')
      const urls: string[] = []
      const release = () => urls.forEach((url) => URL.revokeObjectURL(url))
      const images: { node: HTMLImageElement; path: string }[] = []
      let count = 0
      // Copy only reading content. Never mount book scripts, styles, event handlers or external URLs.
      function append(source: Element, target: HTMLElement, depth = 0) {
        if (depth > 80) return
        for (const node of source.childNodes) {
          if (++count > 60000) throw new Error('章节过大。')
          if (node.nodeType === Node.TEXT_NODE) {
            target.append(node.textContent || '')
            continue
          }
          if (!(node instanceof Element)) continue
          const tag = node.localName.toLowerCase()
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
            const ref =
              node.getAttribute('src') ||
              node.getAttribute('href') ||
              node.getAttribute('xlink:href')
            const src = ref && resolve(path, ref)
            if (
              !src ||
              !allowed.has(src) ||
              !/\.(?:png|jpe?g|gif|webp|avif|svg)$/i.test(src) ||
              images.length >= 64
            )
              continue
            const img = document.createElement('img')
            img.alt = node.getAttribute('alt') || ''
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
              el.dataset.fragment = href.split('#')[1] || ''
              el.tabIndex = 0
              el.setAttribute('role', 'link')
            }
          }
          append(node, el, depth + 1)
          target.append(el)
        }
      }
      append(body, content)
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
        return { content, release }
      } catch (err) {
        release()
        throw err
      }
    }
    signal.throwIfAborted()
    return {
      title, chapters, chapter, files: [...allowed], close,
      author: children(opf, 'creator').map((item) => item.textContent?.trim()).filter(Boolean).slice(0, 5).join('、'),
      language: children(opf, 'language')[0]?.textContent?.trim(),
      publisher: children(opf, 'publisher')[0]?.textContent?.trim(),
    }
  } catch (err) {
    close()
    throw err
  }
}
