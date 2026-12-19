import { heifExtensions, rawExtensions } from '../../../desktop/src/sharing/document-types.mjs'

// Classify the files in the index, including those the viewer never opens.
const extensions = {
  图片: 'jpg jpeg jpe png gif webp avif bmp svg svgz tif tiff ico jp2 jxl emf wmf psd psb',
  网页: 'html htm xhtml xht',
  样式表: 'css',
  字体: 'ttf ttc otf otc woff woff2 eot odttf fntdata',
  音频: 'mp3 m4a wav wave aac flac ogg oga opus wma aiff',
  视频: 'mp4 m4v mov avi mkv webm ogv wmv mpg mpeg flv',
  脚本: 'js mjs',
  XML: 'xml rels opf ncx smil',
  文档: 'pdf epub doc docx xls xlsx xlsb ppt pptx odt ods odp',
  文本: 'txt md markdown csv json',
  压缩包: 'zip rar 7z cbz cbr tar gz',
}
const suffixes = new Map<string, string>()
for (const [name, list] of Object.entries(extensions))
  for (const ext of list.split(' ')) suffixes.set(ext, name)
for (const ext of [...rawExtensions, ...heifExtensions]) suffixes.set(ext, '图片')

// Office stores most of the document, including its layout, as XML parts.
function officePart(path: string) {
  if (/^(word\/document|content)\.xml$/i.test(path)) return '正文'
  if (/^ppt\/slides\/slide\d+\.xml$/i.test(path)) return '幻灯片'
  if (/^ppt\/slide(Layouts|Masters)\/[^/]+\.xml$/i.test(path)) return '版式与母版'
  if (/^xl\/worksheets\/sheet\d+\.(xml|bin)$/i.test(path)) return '工作表'
  if (/^xl\/sharedStrings\.(xml|bin)$/i.test(path)) return '共享字符串'
  if (/^(word|ppt|xl)\/charts\/chart\d+\.xml$/i.test(path)) return '图表'
  if (/^(word|ppt|xl)\/embeddings\//i.test(path)) return '嵌入对象'
}

// An EPUB manifest can describe resources with no extension.
function epubResource(mediaType?: string) {
  if (!mediaType) return
  const mime = mediaType.split(';', 1)[0].trim().toLowerCase()
  if (mime.startsWith('image/')) return '图片'
  if (mime.startsWith('audio/')) return '音频'
  if (mime.startsWith('video/')) return '视频'
  if (mime === 'application/xhtml+xml' || mime === 'text/html') return '网页'
  if (mime === 'text/css') return '样式表'
  if (mime.startsWith('font/') || /^application\/(x-|vnd\.ms-)?font/.test(mime)) return '字体'
  if (mime === 'application/javascript' || mime === 'text/javascript') return '脚本'
}

type Item = { path: string; directory?: boolean; size?: number }
type Options = { office?: boolean; manifest?: ReadonlyMap<string, string> }
type Group = { name: string; count: number; size?: number }
export type PackageContents = { files: number; unpackedSize?: number; groups: Group[] }

function addSize(total?: number, size?: number) {
  if (total == null || size == null || size < 0 || !Number.isSafeInteger(size) || !Number.isSafeInteger(total + size)) return
  return total + size
}

export function packageContents(items: Item[], { office, manifest }: Options = {}): PackageContents {
  const groups = new Map<string, Group>()
  let files = 0
  let unpackedSize: number | undefined = 0
  for (const { path, directory, size } of items) {
    if (directory) continue
    const part = office ? officePart(path) : epubResource(manifest?.get(path))
    const name = part ?? suffixes.get(path.match(/\.([^./]+)$/)?.[1].toLowerCase() ?? '') ?? '其他'
    let group = groups.get(name)
    if (!group) {
      group = { name, count: 0, size: 0 }
      groups.set(name, group)
    }
    files++
    group.count++
    unpackedSize = addSize(unpackedSize, size)
    group.size = addSize(group.size, size)
  }
  return {
    files, unpackedSize,
    groups: [...groups.values()].sort((a, b) => (b.size ?? 0) - (a.size ?? 0) || b.count - a.count),
  }
}
