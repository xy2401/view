import { BlobReader, ZipReader } from '@zip.js/zip.js'
import { MiB } from '../sources/boundedFile'

export type Member = {
  path: string
  size: number
  directory: boolean
  encrypted?: boolean
  read: (signal: AbortSignal, limit?: number) => Promise<Blob>
}
export type Package = { items: Member[]; close: () => void }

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

export async function checkOffice(file: File, signal: AbortSignal) {
  const pack = await openZip(file, signal)
  try {
    let bytes = 0
    for (const item of pack.items) {
      if (item.encrypted) throw new Error(encrypted)
      bytes += item.size
      if (item.size > maxMember || bytes > 192 * MiB) throw new Error('文档解压后过大')
    }
  } finally {
    pack.close()
  }
}

export async function openZip(file: Blob, signal: AbortSignal): Promise<Package> {
  const zip = new ZipReader(new BlobReader(file), { useWebWorkers: false })
  const items: Member[] = []
  const paths = new Set<string>()
  const close = () => {
    void zip.close().catch(() => {})
  }
  try {
    let count = 0
    for await (const item of zip.getEntriesGenerator()) {
      signal.throwIfAborted()
      if (++count > maxEntries) throw new Error(tooMany)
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
          if (item.uncompressedSize > limit) throw new Error(tooLarge)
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
    return { items, close }
  } catch (error) {
    close()
    if (error instanceof Error && /unsafe filename/i.test(error.message))
      throw new Error('压缩包包含不安全的路径')
    throw error
  }
}
