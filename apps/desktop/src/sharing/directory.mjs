import { lstat, realpath, readdir } from 'node:fs/promises'
import { hash } from 'node:crypto'
import path from 'node:path'
import { isTsVideo, supportsThumbnail } from './thumbnail-types.mjs'

// Only direct children are accepted. For a shared tree with links the regular
// listing resolves and checks each link instead of using this fast path.
export function childName(name) {
  return (
    typeof name === 'string' &&
    !!name &&
    name !== '.' &&
    name !== '..' &&
    !/[\/\0]/.test(name) &&
    (process.platform !== 'win32' || !/[\\:<>|"?*]|[. ]$/.test(name))
  )
}
export async function directoryIndex(dir, { hosted = false, previews = true, exclude } = {}) {
  const items = await readdir(dir, { withFileTypes: true })
  if (hosted && items.some((item) => item.isSymbolicLink())) return null
  const names = []
  for (const item of items) {
    if (!item.isFile() && !item.isDirectory()) continue
    if (exclude && exclude(path.join(dir, item.name))) continue
    names.push([
      item.name,
      item.isDirectory() ? 1 : previews && supportsThumbnail(item.name) ? 2 : 0,
    ])
  }
  return names
}

export async function directoryDetails(dir, names, { local = false, exclude, signal } = {}) {
  if (!Array.isArray(names) || names.length > 256 || !names.every(childName))
    throw new Error('文件名无效')
  const result = []
  for (let i = 0; i < names.length; i += 32) {
    signal?.throwIfAborted()
    const batch = await Promise.all(
      names.slice(i, i + 32).map(async (name) => {
        const target = path.join(dir, name)
        if (exclude?.(target)) return null
        try {
          const info = await lstat(target)
          if (!info.isDirectory() && !info.isFile()) return null
          return {
            directory: info.isDirectory(),
            size: info.isFile() ? info.size : undefined,
            ...(/\.ts$/i.test(name) && info.isFile() ? { transportStream: await isTsVideo(target, info) } : {}),
            modified: info.mtime.toISOString(),
            fileId: local && info.isFile() ? hash('sha256', target) : undefined,
          }
        } catch (err) {
          if (err.code === 'ENOENT' || err.code === 'ENOTDIR') return null
          if (err.code === 'EPERM' || err.code === 'EACCES') return {}
          throw err
        }
      }),
    )
    result.push(...batch)
  }
  if ((await realpath(dir)) !== dir) throw new Error('目录已变化，请刷新。')
  return result
}
