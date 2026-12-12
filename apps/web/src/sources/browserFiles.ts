import type { Entry, Place } from './types'

export type Input = { file: File; path: string }
const sessions = new Map<string, Map<string, Entry[]>>()
let serial = 0

export function isVirtual(p?: Place) {
  return p?.kind === 'browser' || p?.kind === 'offline' || p?.kind === 'site'
}

export function listBrowser(place: Place, url: string) {
  const entries = sessions.get(place.url)?.get(url)
  if (!entries) throw new Error('本次选择已关闭，请重新打开。')
  return [...entries]
}

export function forgetBrowser(place: Place) {
  const folders = sessions.get(place.url)
  if (!folders) return
  for (const entries of folders.values()) {
    for (const item of entries) if (!item.directory) URL.revokeObjectURL(item.url)
  }
  sessions.delete(place.url)
}

export function mountFiles(files: Input[], offlineId?: string) {
  if (!files.length) throw new Error('没有选中可读取的文件。')
  const paths = files.map((item) => item.path.split('/'))
  const common = paths[0][0]
  const folder = paths.every((p) => p.length > 1 && p[0] === common)
  const root: Place = {
    kind: offlineId ? 'offline' : 'browser',
    name: offlineId
      ? '离线收藏'
      : folder
        ? common
        : files.length === 1
          ? files[0].file.name
          : '本地文件',
    url: 'view-browser://session-' + ++serial + '/',
  }
  const dirs = new Map<string, Entry[]>([[root.url, []]])
  sessions.set(root.url, dirs)
  try {
    files.forEach(({ file }, i) => {
      const parts = paths[i]
      let path = root.url
      for (const name of parts.slice(folder ? 1 : 0, -1)) {
        if (!name || name === '.' || name === '..') throw new Error('目录路径无效。')
        const url = path + encodeURIComponent(name) + '/'
        if (!dirs.has(url)) {
          dirs.get(path)!.push({ name, url, directory: true })
          dirs.set(url, [])
        }
        path = url
      }
      dirs.get(path)!.push({
        name: file.name,
        url: URL.createObjectURL(file),
        size: file.size,
        directory: false,
        modified: new Date(file.lastModified).toISOString(),
        fileId: offlineId || JSON.stringify(['browser', parts, file.size, file.lastModified]),
      })
    })
  } catch (err) {
    forgetBrowser(root)
    throw err
  }
  return {
    root,
    target: (!folder && dirs.get(root.url)!.find((item) => !item.directory)) || undefined,
  }
}

export async function droppedFiles(data: DataTransfer) {
  const roots = [...data.items].map((item) => item.webkitGetAsEntry?.()).filter((node) => !!node)
  if (!roots.length)
    return [...data.files].map((file) => ({ file, path: file.webkitRelativePath || file.name }))
  const files: Input[] = []
  async function visit(node: FileSystemEntry, prefix: string) {
    if (node.isFile) {
      const file = await new Promise<File>((resolve, reject) =>
        (node as FileSystemFileEntry).file(resolve, reject),
      )
      files.push({ file, path: prefix + file.name })
    } else if (node.isDirectory) {
      const reader = (node as FileSystemDirectoryEntry).createReader()
      while (true) {
        const batch = await new Promise<FileSystemEntry[]>((resolve, reject) =>
          reader.readEntries(resolve, reject),
        )
        if (!batch.length) return
        for (const child of batch) await visit(child, prefix + node.name + '/')
      }
    }
  }
  for (const node of roots) await visit(node, '')
  return files
}
