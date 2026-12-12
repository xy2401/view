import type { Entry } from './types'

const extensions = {
  image: ['avif', 'bmp', 'gif', 'ico', 'jpeg', 'jpg', 'png', 'webp'],
  video: ['m4v', 'mkv', 'mov', 'mp4', 'ogv', 'webm'],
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
export function mediaKind(name: string): MediaKind {
  return byExtension.get(suffix(name)) ?? 'other'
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

export const types = {
  all: '全部类型',
  folder: '文件夹',
  image: '图片',
  video: '视频',
  audio: '音频',
  document: '文档',
  pdf: 'PDF',
  text: '文本和代码',
  other: '其他',
}
export const fields = { name: '名称', size: '大小', modified: '修改时间', type: '类型' }
export type SortField = keyof typeof fields
export type FileOrder = { sort: SortField; descending: boolean }
export type FileQuery = FileOrder & { text: string; kind: keyof typeof types; recursive: boolean }
export const initialQuery: FileQuery = {
  text: '',
  kind: 'all',
  recursive: false,
  sort: 'name',
  descending: false,
}

export function matchQuery(query: FileQuery, observed: ObservedKinds) {
  const words = query.text.trim().normalize().toLowerCase().split(/\s+/).filter(Boolean)
  return (item: Entry) => {
    const name = item.name.normalize().toLowerCase()
    if (!words.every((word) => name.includes(word))) return false
    if (query.kind === 'all') return true
    const kind = item.directory
      ? 'folder'
      : (observed.get(item) ?? (/\.(?:tiff?|heic|heif)$/i.test(name) ? 'image' : mediaKind(name)))
    return kind === query.kind || (query.kind === 'document' && (kind === 'text' || kind === 'pdf'))
  }
}

const byName = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' })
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
      order = byName.compare(
        a.name.includes('.') ? suffix(a.name) : '',
        b.name.includes('.') ? suffix(b.name) : '',
      )
    }
    return (order || byName.compare(a.name, b.name)) * direction
  }
}
