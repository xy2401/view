import { hash, randomUUID } from 'node:crypto'
import {
  lstat,
  mkdir,
  readFile,
  readdir,
  realpath,
  rename,
  rm,
  stat,
  writeFile,
} from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { isTsVideo, supportsThumbnail } from '../sharing/thumbnail-types.mjs'
import { directoryIndex, directoryDetails } from '../sharing/directory.mjs'
import { archiveEntries, resolveArchiveLocation } from '../sharing/archive-folder.mjs'

function within(root, target) {
  const relative = path.relative(root, target)
  return relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative)
}

function nameOf(directory) {
  return path.basename(directory) || directory
}

function includeRoot(roots, directory) {
  if (roots.some((root) => within(root, directory))) return roots
  return [...roots.filter((root) => !within(directory, root)), directory]
}

function validRecord(record) {
  return (
    record &&
    typeof record.id === 'string' &&
    /^[a-f0-9-]{36}$/.test(record.id) &&
    typeof record.path === 'string' &&
    path.isAbsolute(record.path) &&
    (record.file === undefined || (record.file === true && record.favorite && !record.shared)) &&
    (record.thumbnailRoot === undefined ||
      (typeof record.thumbnailRoot === 'string' &&
        path.isAbsolute(record.thumbnailRoot) &&
        within(record.thumbnailRoot, record.path))) &&
    typeof record.favorite === 'boolean' &&
    typeof record.shared === 'boolean'
  )
}

export async function openLibrary(configPath, { onThumbnailRootRemoved } = {}) {
  let saved = []
  try {
    saved = JSON.parse(await readFile(configPath, 'utf8'))
    if (!Array.isArray(saved) || !saved.every(validRecord)) {
      throw new Error('无法读取已保存的位置配置')
    }
  } catch (error) {
    if (error.code !== 'ENOENT') throw error
  }

  // Grants live for this desktop session. The last workspace gets a fresh grant only on restore.
  // A file bookmark is only a pointer. Reopen it explicitly, just like "Open file".
  const directories = saved.filter((record) => !record.file)
  const grants = new Map(directories.map((record) => [record.id, record.path]))
  // A cached image can belong to a broader import than its current file-read grant.
  let cacheRoots = directories.reduce(
    (roots, record) => includeRoot(roots, record.thumbnailRoot ?? record.path),
    [],
  )
  let pending = Promise.resolve()

  function serialize(operation) {
    const update = pending.then(operation)
    pending = update.catch(() => {})
    return update
  }

  function rememberOwners(records, roots) {
    return records.map((record) => {
      if (record.file) return record
      const owner = roots.find((root) => within(root, record.path))
      return owner && owner !== (record.thumbnailRoot ?? record.path)
        ? { ...record, thumbnailRoot: owner }
        : record
    })
  }

  async function persist(records) {
    await mkdir(path.dirname(configPath), { recursive: true })
    const tmp = configPath + '.' + randomUUID() + '.tmp'
    try {
      await writeFile(tmp, JSON.stringify(records), { mode: 0o600, flag: 'wx' })
      await rename(tmp, configPath)
      saved = records
    } finally {
      await rm(tmp, { force: true })
    }
  }

  function grantedUrl(target, directory) {
    for (const [id, root] of grants) {
      if (!within(root, target)) continue
      const suffix = path.relative(root, target).split(path.sep).map(encodeURIComponent).join('/')
      return 'view-file://' + id + '/' + suffix + (suffix && directory ? '/' : '')
    }
  }

  function urlFor(target, directory) {
    const url = grantedUrl(target, directory)
    if (!url) throw new Error('请先打开所在文件夹')
    return url
  }

  function place(target) {
    // Only the desktop address bar needs the readable path. Reads still use granted URLs.
    return { name: nameOf(target), url: urlFor(target, true), localPath: target }
  }

  function grantDirectory(root) {
    return serialize(async () => {
      const roots = includeRoot(cacheRoots, root)
      if (roots !== cacheRoots) {
        const records = rememberOwners(saved, roots)
        if (records.some((record, i) => record !== saved[i])) await persist(records)
        const previousRoots = cacheRoots
        cacheRoots = roots
        for (const previous of previousRoots) {
          if (within(root, previous)) onThumbnailRootRemoved?.(previous)
        }
      }
      if (![...grants.values()].some((parent) => within(parent, root)))
        grants.set(randomUUID(), root)
      return place(root)
    })
  }

  async function entry(target, info) {
    const url = urlFor(target, info.isDirectory())
    const ts = info.isFile() && /\.ts$/i.test(target) ? await isTsVideo(target, info) : undefined
    return {
      name: nameOf(target),
      directory: info.isDirectory(),
      url,
      ...(info.isFile() ? { fileId: hash('sha256', target) } : {}),
      ...(ts === undefined ? {} : { transportStream: ts }),
      ...(info.isFile() && ts !== false && supportsThumbnail(target) ? { thumbnailUrl: url + '?thumbnail=1' } : {}),
      size: info.isFile() ? info.size : undefined,
      modified: info.mtime.toISOString(),
    }
  }

  async function resolveUrl(input) {
    const url = new URL(input)
    const root = grants.get(url.hostname)
    if (url.protocol !== 'view-file:' || url.username || url.password || url.port || !root) {
      throw new Error('无权访问此位置')
    }
    const segments = url.pathname.split('/').filter(Boolean).map(decodeURIComponent)
    if (
      segments.some(
        (s) =>
          s === '.' ||
          s === '..' ||
          s.includes('\0') ||
          s.includes('/') ||
          (process.platform === 'win32' && /[\\:]/.test(s)),
      )
    ) {
      throw new Error('无效的文件路径')
    }
    const target = await realpath(path.join(root, ...segments))
    if (!within(root, target)) throw new Error('文件位于已打开的目录之外')
    return target
  }

  async function archiveLocation(input) {
    const url = new URL(input)
    if (!/\.(zip|cbz|rar|cbr|7z)\//i.test(url.pathname)) return null
    const parts = url.pathname.split('/').filter(Boolean).map(decodeURIComponent)
    return resolveArchiveLocation(parts, url.pathname.endsWith('/'), (prefix) => {
      url.pathname = '/' + prefix.map(encodeURIComponent).join('/')
      return resolveUrl(url.href)
    })
  }

  async function setFlag(url, field, value) {
    if (!['favorite', 'shared'].includes(field) || typeof value !== 'boolean')
      throw new Error('无效的设置')
    // A removed or disconnected drive can still be unpinned or unshared.
    const stored =
      !value && saved.find((record) => !record.file && urlFor(record.path, true) === url)
    const dir = stored ? stored.path : await resolveUrl(url)
    if (!stored && !(await stat(dir)).isDirectory()) throw new Error('请选择文件夹')
    return serialize(async () => {
      const previous = saved.find((record) => !record.file && record.path === dir)
      if ((previous?.[field] ?? false) === value) return
      const id = previous?.id ?? [...grants].find(([, root]) => root === dir)?.[0] ?? randomUUID()
      const record = { id, path: dir, favorite: false, shared: false, ...previous, [field]: value }
      const updated = saved.filter((item) => item !== previous)
      if (record.favorite || record.shared) updated.push(record)
      await persist(rememberOwners(updated, cacheRoots))
    })
  }

  async function openFile(filename) {
    const target = await realpath(filename)
    const info = await stat(target)
    if (!info.isFile()) throw new Error('请选择普通文件')
    const folder = await grantDirectory(path.dirname(target))
    return { folder, file: await entry(target, info) }
  }

  async function select(directory) {
    const root = await realpath(directory)
    if (!(await stat(root)).isDirectory()) throw new Error('该路径指向文件，请输入文件夹路径。')
    return grantDirectory(root)
  }

  async function openFolderAddress(address) {
    if (typeof address !== 'string') throw new Error('请输入完整的文件夹路径。')
    let directory = address.trim().replace(/^"(.+)"$/, '$1')
    if (/^file:/i.test(directory)) {
      try {
        const url = new URL(directory)
        if (url.search || url.hash) throw new Error()
        directory = fileURLToPath(url)
      } catch {
        throw new Error('文件夹地址无效，请检查 file:// 路径。')
      }
    }
    // A lone leading slash on Windows is relative to the current drive.
    if (
      !path.isAbsolute(directory) ||
      (process.platform === 'win32' && path.parse(directory).root.length === 1) ||
      /[\0\r\n]/.test(directory)
    )
      throw new Error('请输入完整的文件夹路径。')
    try {
      if (/\.(?:m3u8|mov)$/i.test(directory) && (await stat(directory)).isFile()) {
        const { folder, file } = await openFile(directory)
        return { ...folder, file }
      }
      return await select(directory)
    } catch (error) {
      if (error.code === 'ENOENT' || error.code === 'ENOTDIR')
        throw new Error('找不到该文件夹，请检查路径。')
      if (error.code === 'EACCES' || error.code === 'EPERM')
        throw new Error('没有权限访问该文件夹。')
      if (error.code) throw new Error('无法打开该文件夹，请检查路径或磁盘连接。')
      throw error
    }
  }

  return {
    setFlag,
    resolveUrl,
    archiveLocation,
    rememberWorkspace(url) {
      return serialize(async () => {
        const filename = configPath + '.workspace'
        if (url === null) return rm(filename, { force: true })
        const root = await resolveUrl(url)
        if (!(await stat(root)).isDirectory()) throw new Error('请选择文件夹')
        await mkdir(path.dirname(filename), { recursive: true })
        const tmp = filename + '.' + randomUUID() + '.tmp'
        try {
          await writeFile(tmp, JSON.stringify(root), { mode: 0o600, flag: 'wx' })
          await rename(tmp, filename)
        } finally {
          await rm(tmp, { force: true })
        }
      })
    },
    async restoreWorkspace() {
      // Never accept a renderer-supplied filesystem path as a new grant.
      await pending
      try {
        const root = JSON.parse(await readFile(configPath + '.workspace', 'utf8'))
        if (path.isAbsolute(root) && (await realpath(root)) === root && (await stat(root)).isDirectory())
          return grantDirectory(root)
      } catch {
        // No previously granted root, or a disconnected drive.
      }
      return null
    },
    fileUrl: (target) => urlFor(target, false),
    // An album can be broader than a restored grant. Only offer its full tree
    // when the user has already opened the root itself or an ancestor.
    grantedThumbnailRoots() {
      return cacheRoots.filter((root) => grantedUrl(root, true))
    },
    // Call after resolving and authorizing the actual file in the local or HTTP reader.
    thumbnailRoot(target) {
      if (typeof target !== 'string' || !path.isAbsolute(target)) return null
      if (![...grants.values()].some((root) => within(root, target))) return null
      return cacheRoots.find((root) => within(root, target)) ?? null
    },
    select,
    openFolderAddress,
    openFile,
    async addFileFavorite(url) {
      const target = await resolveUrl(url)
      if (!(await stat(target)).isFile()) throw new Error('请选择普通文件')
      return serialize(async () => {
        if (saved.some((r) => r.file && r.path === target)) return
        await persist([
          ...saved,
          { id: randomUUID(), path: target, file: true, favorite: true, shared: false },
        ])
      })
    },
    removeFileFavorite(id) {
      return serialize(() => persist(saved.filter((r) => !r.file || r.id !== id)))
    },
    async openFileFavorite(id) {
      const record = saved.find((r) => r.file && r.id === id)
      if (!record) throw new Error('此收藏已移除。')
      try {
        if ((await realpath(record.path)) === record.path) return await openFile(record.path)
      } catch {
        // Keep unavailable bookmarks removable, including those on disconnected drives.
      }
      throw new Error('无法打开收藏的文件，请检查文件位置或磁盘连接。')
    },
    async index(url) {
      const archive = await archiveLocation(url)
      if (archive) return { members: await archiveEntries(archive, url) }
      const dir = await resolveUrl(url)
      const names = await directoryIndex(dir)
      if ((await resolveUrl(url)) !== dir) throw new Error('目录已变化，请刷新。')
      return names
    },
    async details(url, names) {
      return directoryDetails(await resolveUrl(url), names, { local: true })
    },
    async list(url) {
      const archive = await archiveLocation(url)
      if (archive) return archiveEntries(archive, url)
      const dir = await resolveUrl(url)
      const files = (await readdir(dir, { withFileTypes: true })).filter(
        (file) => file.isDirectory() || file.isFile(),
      )
      const result = []
      for (let i = 0; i < files.length; i += 32) {
        const entries = await Promise.all(
          files.slice(i, i + 32).map(async (file) => {
            const target = path.join(dir, file.name)
            try {
              const metadata = await lstat(target)
              if (!metadata.isDirectory() && !metadata.isFile()) return null
              return entry(target, metadata)
            } catch (error) {
              if (error.code === 'ENOENT') return null
              if (error.code === 'EACCES' || error.code === 'EPERM') {
                return {
                  name: file.name,
                  directory: file.isDirectory(),
                  url: urlFor(target, file.isDirectory()),
                }
              }
              throw error
            }
          }),
        )
        result.push(...entries.filter(Boolean))
      }
      return result
    },
    state() {
      return {
        favorites: saved.filter((r) => r.favorite && !r.file).map((r) => place(r.path)),
        fileFavorites: saved
          .filter((r) => r.file)
          .map((r) => ({
            id: r.id,
            name: nameOf(r.path),
            localPath: r.path,
            url: grantedUrl(r.path, false),
          })),
        shares: saved.filter((r) => r.shared).map((r) => place(r.path)),
      }
    },
    shares() {
      return saved
        .filter((r) => r.shared)
        .map(({ id, path: dir }) => ({ id, name: nameOf(dir), path: dir }))
    },
  }
}
