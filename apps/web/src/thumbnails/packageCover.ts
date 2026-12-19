import type { DocumentType } from '../../../desktop/src/sharing/document-types.mjs'
import type { Entry } from '../sources/types'
import { MiB } from '../sources/boundedFile'
import { children, resolve, xml } from '../viewers/book'
import { openRangeZip } from '../viewers/archivePreview'
import { sheetPage, textPage, titlePage } from './pages'

type ReadXml = (path: string) => Promise<Document | undefined>
type ReadImage = (path: string) => Promise<HTMLCanvasElement | null>
const raster = /\.(?:jpe?g|png|gif|webp|avif|bmp)$/i

async function epubCover(read: ReadXml, image: ReadImage, edge: number) {
  const container = await read('META-INF/container.xml')
  const path = container && children(container, 'rootfile')[0]?.getAttribute('full-path')
  if (!path) return null
  const opf = await read(path)
  if (!opf) return null

  const coverId = children(opf, 'meta').find((tag) =>
    tag.getAttribute('name')?.toLowerCase() === 'cover')?.getAttribute('content')
  const firstPage = children(opf, 'itemref')[0]?.getAttribute('idref')
  let declared = '', legacy = '', spine = '', named = ''
  for (const item of children(opf, 'item')) {
    const href = item.getAttribute('href')
    if (!href) continue
    const name = resolve(path, href)
    const id = item.getAttribute('id')
    if (item.getAttribute('properties')?.split(/\s+/).includes('cover-image')) declared = name
    if (coverId && coverId === id) legacy = name
    if (firstPage && firstPage === id) spine = name
    if (!named && raster.test(name) && /cover|封面/i.test((id || '') + ' ' + name.split('/').at(-1))) named = name
    if (/(^|\/)cover\.[^/]+$/i.test(name) && raster.test(name)) named = name
  }
  const guide = children(opf, 'reference').find((node) =>
    node.getAttribute('type') === 'cover')?.getAttribute('href')
  // EPUB 2 often points to a title page wrapping an image inside XHTML or SVG.
  // Resolve only against ZIP member names. Never load URLs from the document.
  for (const candidate of new Set([declared, legacy, guide && resolve(path, guide), named, spine])) {
    if (!candidate) continue
    if (raster.test(candidate)) {
      const cover = await image(candidate)
      if (cover) return cover
    } else {
      const page = await read(candidate)
      if (!page) continue
      for (const img of [...children(page, 'img'), ...children(page, 'image')].slice(0, 4)) {
        const ref = img.getAttribute('src') || img.getAttribute('href') || img.getAttribute('xlink:href')
        const src = ref && resolve(candidate, ref)
        if (src && raster.test(src)) {
          const cover = await image(src)
          if (cover) return cover
        }
      }
    }
  }
  const field = (key: string) => children(opf, key)[0]?.textContent?.trim() || ''
  return titlePage(edge, field('title'), field('creator'))
}

function lines(doc: Document) {
  return children(doc, 'p').slice(0, 64)
    .map((p) => children(p, 't').map((node) => node.textContent).join('').trim()).filter(Boolean)
}

// Follow the first sheet or slide in the document's own ordering, including
// packages where the author deleted or reordered the original first page.
async function firstPart(read: ReadXml, slide: boolean) {
  const path = slide ? 'ppt/presentation.xml' : 'xl/workbook.xml'
  const doc = await read(path)
  const id = doc && children(doc, slide ? 'sldId' : 'sheet')[0]?.getAttribute('r:id')
  if (id) {
    const rels = await read(path.replace('/', '/_rels/') + '.rels')
    const target = rels && children(rels, 'Relationship').find((rel) =>
      rel.getAttribute('Id') === id && rel.getAttribute('TargetMode') !== 'External')?.getAttribute('Target')
    if (target) return target.startsWith('/') ? target.slice(1) : resolve(path, target)
  }
  return slide ? 'ppt/slides/slide1.xml' : 'xl/worksheets/sheet1.xml'
}

async function officeCover(type: DocumentType, read: ReadXml, edge: number) {
  const part = type === 'word' ? 'word/document.xml' : await firstPart(read, type === 'slides')
  const doc = await read(part)
  if (!doc) return null
  if (type !== 'sheet') return textPage(edge, lines(doc), type === 'slides')

  const shared = await read('xl/sharedStrings.xml')
  const strings = shared ? children(shared, 'si') : []
  const rows = children(doc, 'row').slice(0, 9).map((row) => {
    const cells: string[] = []
    for (const cell of children(row, 'c').slice(0, 6)) {
      const ref = cell.getAttribute('r')
      if (ref && !/^[A-F]\d+$/.test(ref)) continue
      const idx = ref ? ref.charCodeAt(0) - 65 : cells.length
      const type = cell.getAttribute('t')
      const v = children(cell, 'v')[0]?.textContent ?? ''
      cells[idx] = type === 's' ? strings[Number(v)]?.textContent ?? ''
        : type === 'inlineStr' ? children(cell, 'is')[0]?.textContent ?? '' : v
    }
    while (cells.length && !cells.at(-1)) cells.pop()
    return cells
  })
  return sheetPage(edge, rows)
}

export async function packageCover(entry: Entry, type: DocumentType, edge: number,
  signal: AbortSignal, decode: (blob: Blob) => Promise<HTMLCanvasElement | null>) {
  const pack = await openRangeZip(entry, signal, 32 * MiB)
  try {
    const members = new Map(pack.items.map((item) => [item.path, item]))
    const read: ReadXml = async (path) => {
      const item = members.get(path)
      if (!item || item.directory || item.encrypted || item.size > 2 * MiB) return
      try {
        return xml(await (await item.read(signal, 2 * MiB)).text())
      } catch {
        signal.throwIfAborted()
      }
    }
    const tried = new Set<string>()
    const image: ReadImage = async (path) => {
      const item = members.get(path)
      if (!item || item.directory || item.encrypted || tried.has(path) || tried.size >= 4) return null
      tried.add(path)
      try {
        return await decode(await item.read(signal, 12 * MiB))
      } catch {
        signal.throwIfAborted()
        return null
      }
    }
    if (type === 'epub') return await epubCover(read, image, edge)
    const embedded = pack.items.find((item) =>
      /^(?:docProps\/thumbnail|Thumbnails\/thumbnail|preview)\.(?:jpe?g|png|webp)$/i.test(item.path))
    if (embedded) {
      const canvas = await image(embedded.path)
      if (canvas) return canvas
    }
    if (type === 'art') return await image('mergedimage.png')
    if (type === 'package') return null
    return await officeCover(type, read, edge)
  } finally {
    pack.close()
  }
}
