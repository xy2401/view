import type { Entry } from './types'
import { rawExtensions, heifExtensions } from '../../../desktop/src/sharing/document-types.mjs'

const extensions = {
  image: ['avif', 'bmp', 'gif', 'ico', 'jpeg', 'jpg', 'png', 'webp'],
  video: ['avi', 'flv', 'mpeg', 'mpg', 'wmv', 'm3u8', 'm4v', 'mkv', 'mov', 'mp4', 'ogv', 'webm'],
  audio: ['aac', 'flac', 'm4a', 'mp3', 'oga', 'ogg', 'opus', 'wav', 'weba'],
  pdf: ['pdf'],
  text: [
    'c',
    'cc',
    'conf',
    'cpp',
    'css',
    'csv',
    'go',
    'h',
    'html',
    'ini',
    'java',
    'js',
    'json',
    'jsx',
    'log',
    'md',
    'markdown',
    'mjs',
    'py',
    'rs',
    'ass',
    'lrc',
    'srt',
    'ssa',
    'vtt',
    'sh',
    'toml',
    'ts',
    'tsx',
    'txt',
    'xml',
    'yaml',
    'yml',
  ],
}

export type MediaKind = keyof typeof extensions | 'other'
const byExtension = new Map<string, MediaKind>()
for (const [kind, names] of Object.entries(extensions))
  for (const name of names) byExtension.set(name, kind as MediaKind)

const suffix = (name: string) => name.slice(name.lastIndexOf('.') + 1).toLowerCase()
export function mediaKind(file: string | Pick<Entry, 'name' | 'transportStream'>): MediaKind {
  if (typeof file !== 'string' && file.transportStream) return 'video'
  const name = typeof file === 'string' ? file : file.name
  return byExtension.get(suffix(name)) ?? 'other'
}

export function isMediaKind(kind: keyof typeof types) {
  return kind === 'image' || kind === 'video' || kind === 'audio'
}

// Only remember files the user has actually previewed in this directory.
// A fresh scan may produce new entry objects or a new DAV playback handle.
export class ObservedKinds {
  private files = new Map<string, { kind: MediaKind; size?: number; modified?: string }>()

  get(entry: Entry) {
    const file = this.files.get(entry.sourceUrl ?? entry.url)
    if (file && file.size === entry.size && file.modified === entry.modified) return file.kind
  }

  set(entry: Entry, kind: MediaKind) {
    const { size, modified } = entry
    this.files.set(entry.sourceUrl ?? entry.url, { kind, size, modified })
  }
}

// Specialized viewers share this catalogue with filters and folder summaries.
export const formats = {
  epub: { label: 'EPUB', extensions: ['epub'], group: 'document', mb: 128 },
  word: { label: 'Word', extensions: ['docx'], group: 'document', mb: 50 },
  slides: { label: 'PowerPoint', extensions: ['pptx'], group: 'document', mb: 50 },
  sheet: { label: 'Excel', extensions: ['xls', 'xlsx', 'xlsb', 'ods'], group: 'document', mb: 50 },
  psd: { label: 'Photoshop', extensions: ['psd', 'psb'], group: 'image', mb: 128 },
  archive: { label: '压缩包', extensions: ['zip', 'rar', '7z'], group: 'archive' },
  comic: { label: '漫画', extensions: ['cbz', 'cbr'], group: 'archive' },
} as const
export type Format = keyof typeof formats
const bySuffix = new Map<string, Format>()
for (const [id, spec] of Object.entries(formats))
  for (const ext of spec.extensions) bySuffix.set(ext, id as Format)
export const formatOf = (name: string) => bySuffix.get(suffix(name))

export const types = {
  all: '全部类型',
  folder: '文件夹',
  image: '图片',
  video: '视频',
  audio: '音频',
  document: '文档',
  archive: '压缩包和漫画',
  pdf: 'PDF',
  text: '文本和代码',
  other: '其他',
}
export const fields = { name: '名称', size: '大小', modified: '修改时间', type: '后缀名' }
export type SortField = keyof typeof fields
export type FileOrder = { sort: SortField; descending: boolean }
export type FileQuery = FileOrder & { text: string; kind: keyof typeof types; recursive: boolean }
export const initialQuery: FileQuery = {
  text: '',
  kind: 'all',
  recursive: false,
  sort: 'type',
  descending: false,
}

// Older records saved name-ascending even if the user never picked a sort.
// Keep other orders and remember explicit name sorting in new records.
export function restoreOrder(saved: Partial<FileOrder> & { order?: FileOrder }): FileOrder {
  const { sort, descending } = saved.order ?? saved
  if (
    !sort ||
    !Object.hasOwn(fields, sort) ||
    (!saved.order && sort === 'name' && !descending)
  )
    return { sort: initialQuery.sort, descending: initialQuery.descending }
  return { sort, descending: !!descending }
}

export function entryKind(item: Entry, observed: ObservedKinds) {
  if (item.bookRoot) return formats.epub.group
  if (item.directory) return 'folder'
  const kind =
    observed.get(item) ?? (cameraSuffixes.has(suffix(item.name)) ? 'image' : mediaKind(item))
  const format = kind === 'other' ? formatOf(item.name) : undefined
  return format ? formats[format].group : kind
}

export function matchQuery(query: FileQuery, observed: ObservedKinds) {
  const words = query.text.trim().normalize().toLowerCase().split(/\s+/).filter(Boolean)
  return (item: Entry) => {
    const name = item.name.normalize().toLowerCase()
    if (!words.every((word) => name.includes(word))) return false
    if (query.kind === 'all') return true
    const kind = entryKind(item, observed)
    return kind === query.kind || (query.kind === 'document' && (kind === 'text' || kind === 'pdf'))
  }
}

const byName = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' })
// Keep image formats together even when a video suffix sorts between e.g. JPG and PNG.
const cameraSuffixes = new Set(['tif', 'tiff', ...rawExtensions, ...heifExtensions])
const imageSuffixes = new Set([
  ...extensions.image,
  ...formats.psd.extensions,
  ...cameraSuffixes,
])
function suffixGroup(ext: string, entry: Entry) {
  return imageSuffixes.has(ext) ? 0 : entry.transportStream || byExtension.get(ext) === 'video' ? 1 : 2
}

export function compareEntries({ sort, descending }: FileOrder) {
  const direction = descending ? -1 : 1
  return (a: Entry, b: Entry) => {
    if (a.directory !== b.directory) return a.directory ? -1 : 1
    let order = 0
    if (sort === 'size' || sort === 'modified') {
      const left = a[sort],
        right = b[sort]
      // Metadata may be missing on autoindex and some DAV servers. Always place
      // missing values last, even when sorting in descending order.
      if (left == null && right != null) return 1
      if (left != null && right == null) return -1
      if (left != null && right != null) order = left < right ? -1 : left > right ? 1 : 0
    } else if (sort === 'type' && !a.directory) {
      const left = a.name.includes('.') ? suffix(a.name) : ''
      const right = b.name.includes('.') ? suffix(b.name) : ''
      if (!(a.archiveMember && b.archiveMember && imageSuffixes.has(left) && imageSuffixes.has(right)))
        order = suffixGroup(left, a) - suffixGroup(right, b) || (left === right ? 0 : byName.compare(left, right))
    }
    return (order || byName.compare(a.name, b.name)) * direction
  }
}
