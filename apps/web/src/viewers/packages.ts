import { BlobReader, ZipReader, type Reader } from '@zip.js/zip.js'
import type { Entry } from '../sources'
import { MiB } from '../sources/boundedFile'
import type { DetailFields, ReportDetails } from '../sources/fileDetails'
import { packageContents, type PackageContents } from '../sources/packageContents'

export type Member = {
  path: string
  size: number
  directory: boolean
  encrypted?: boolean
  entry?: Entry
  thumbnailUrl?: string
  read: (signal: AbortSignal, limit?: number) => Promise<Blob>
}
export type ArchiveStats = {
  format: string
  size?: number
  unpackedSize?: number
  methods?: number[]
}
export type Package = { items: Member[]; stats: ArchiveStats; close: () => void }
// Only the View index can be retained across playback. It owns no open reader.
export type ArchiveLocation = { pack: Package; prefix: string; query: string; limit: number }
export type ArchiveInfo = ArchiveStats & PackageContents & { folders: number; encrypted: number }
// Document members borrow the reader for as long as the document viewer is mounted.
export type DocumentInfo = PackageContents & { zip?: ArchiveInfo & { members: Member[] } }
export type PackageInfo = DocumentInfo | ArchiveInfo

export function archiveInfo({ items, stats }: Package, contents = packageContents(items)): ArchiveInfo {
  const folders = new Set<string>()
  let encrypted = 0
  for (const item of items) {
    if (!item.directory && item.encrypted) encrypted++
    // Some writers only store paths, without a separate record for each parent.
    let end = item.directory ? item.path.length : item.path.lastIndexOf('/')
    while (end > 0) {
      const path = item.path.slice(0, end)
      if (folders.has(path)) break
      folders.add(path)
      end = path.lastIndexOf('/')
    }
  }
  return { ...contents, ...stats, folders: folders.size, encrypted }
}

export function documentInfo(pack: Package, contents: PackageContents): DocumentInfo {
  return { ...contents, zip: { ...archiveInfo(pack, contents), members: pack.items } }
}

export const maxEntries = 10000
export const maxMember = 64 * MiB
export const tooLarge = '单个文件超过预览上限'
export const tooMany = '压缩包内条目超过 10,000 个'
export const encrypted = '暂不支持加密文件'

export function safePath(raw: string) {
  const name = raw
    .replaceAll('\\', '/')
    .replace(/^(?:\.\/)+/, '')
    .replace(/\/+$/, '')
  if (name.startsWith('/') || /^[a-z]:/i.test(name) || name.includes('\0')) return null
  const parts = name.split('/')
  if (parts.length > 80 || parts.some((p) => !p || p === '..' || p === '.')) return null
  return name
}

async function officeFields(items: Member[], contents: PackageContents, signal: AbortSignal) {
  const fields: DetailFields = {}
  const slides = contents.groups.find((group) => group.name === '幻灯片')?.count
  if (slides) fields.幻灯片数 = slides
  const media = items.filter((item) => !item.directory && /^(word|ppt)\/media\//.test(item.path)).length
  const fonts = items.filter((item) => !item.directory && /^(word|ppt)\/fonts\//.test(item.path)).length
  if (media) fields.嵌入媒体 = media
  if (fonts) fields.嵌入字体 = fonts
  const properties: Record<string, string> = {
    title: '标题', creator: '作者', subject: '主题', lastModifiedBy: '最后编辑者',
    Pages: '页数', Words: '字数', Application: '创建应用',
  }
  for (const path of ['docProps/core.xml', 'docProps/app.xml']) {
    const member = items.find((item) => item.path === path)
    if (!member) continue
    try {
      const xml = await (await member.read(signal, 128 * 1024)).text()
      if (/<!DOCTYPE|<!ENTITY/i.test(xml)) continue
      const doc = new DOMParser().parseFromString(xml, 'application/xml')
      if (doc.getElementsByTagName('parsererror').length) continue
      for (const [key, label] of Object.entries(properties)) {
        const value = doc.getElementsByTagNameNS('*', key)[0]?.textContent?.trim()
        if (value && (key !== 'Pages' || Number(value) > 0)) fields[label] = value
      }
    } catch {
      signal.throwIfAborted()
    }
  }
  return fields
}

export async function checkOffice(file: File, signal: AbortSignal, onDetails?: ReportDetails): Promise<DocumentInfo> {
  const pack = await openZip(file, signal)
  try {
    let bytes = 0
    for (const item of pack.items) {
      if (item.encrypted) throw new Error(encrypted)
      bytes += item.size
      if (item.size > maxMember || bytes > 192 * MiB) throw new Error('文档解压后过大')
    }
    const contents = packageContents(pack.items, { office: true })
    if (onDetails) {
      const fields = await officeFields(pack.items, contents, signal)
      if (!signal.aborted) onDetails(fields)
    }
    signal.throwIfAborted()
    signal.addEventListener('abort', pack.close, { once: true })
    return documentInfo(pack, contents)
  } catch (error) {
    pack.close()
    throw error
  }
}

export async function openZip(file: Blob | Reader<unknown>, signal: AbortSignal): Promise<Package> {
  const zip = new ZipReader(file instanceof Blob ? new BlobReader(file) : file, { useWebWorkers: false })
  const items: Member[] = []
  const paths = new Set<string>()
  const methods = new Set<number>()
  let unpackedSize = 0
  const close = () => {
    void zip.close().catch(() => {})
  }
  try {
    let count = 0
    for await (const item of zip.getEntriesGenerator()) {
      signal.throwIfAborted()
      if (++count > maxEntries) throw new Error(tooMany)
      if (!item.directory) {
        unpackedSize += item.uncompressedSize
        methods.add(item.compressionMethod)
      }
      const path = safePath(item.filename)
      if (!path || paths.has(path)) continue
      paths.add(path)
      items.push({
        path,
        directory: item.directory,
        size: item.uncompressedSize,
        encrypted: item.encrypted,
        async read(signal, limit = maxMember) {
          if (item.directory) throw new Error('请选择文件')
          if (item.encrypted) throw new Error(encrypted)
          if (item.uncompressedSize > limit || item.compressedSize > maxMember + MiB) throw new Error(tooLarge)
          const parts: BlobPart[] = []
          let bytes = 0
          await item.getData(
            new WritableStream<Uint8Array>({
              write(chunk) {
                signal.throwIfAborted()
                bytes += chunk.byteLength
                if (bytes > limit || bytes > item.uncompressedSize) throw new Error(tooLarge)
                parts.push(chunk.slice())
              },
            }),
            { signal, checkSignature: true },
          )
          return new Blob(parts)
        },
      })
    }
    signal.throwIfAborted()
    const stats = { format: 'ZIP', size: file.size, unpackedSize, methods: [...methods] }
    return { items, stats, close }
  } catch (error) {
    close()
    if (error instanceof Error && /unsafe filename/i.test(error.message))
      throw new Error('压缩包包含不安全的路径')
    throw error
  }
}
