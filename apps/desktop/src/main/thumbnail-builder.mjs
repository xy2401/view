import { readdir, realpath, stat } from 'node:fs/promises'
import path from 'node:path'
import { isTsVideo, supportsThumbnail } from '../sharing/thumbnail-types.mjs'
import { isArchiveFile, archiveImages } from '../sharing/archive-folder.mjs'
import { rootId } from './thumbnail-storage.mjs'

// Keep manual builds outside the browsing session. Only the current directory
// listing and a stack of unvisited subfolders are held in memory.
export function createThumbnailBuilder({ library, thumbnails, chooseDirectory, exclude = [] }) {
  let active
  let status = null
  let choosing = false

  function stop(root) {
    if (active && (!root || active.root === root)) {
      active.controller.abort()
      active = undefined
      status.state = 'stopped'
    }
    return snapshot()
  }

  function snapshot() {
    return status && { ...status }
  }

  async function scan(job, folder, progress) {
    const { root, controller } = job
    const { signal } = controller
    const stack = [job.archive ?? { file: folder }]
    while (stack.length && !signal.aborted) {
      const location = stack.pop()
      const dir = location.file
      const archive = location.path !== undefined
      if (exclude.includes(dir)) continue
      const files = []
      try {
        // Do not follow junctions, symlinks or directories replaced during the scan.
        if ((await realpath(dir)) !== dir || library.thumbnailRoot(dir) !== root)
          throw new Error('目录已变化')
        if (signal.aborted) return
        if (archive) {
          const { names } = await archiveImages(location, progress.recursive, true)
          if (!names.length) continue
          for (const name of names) files.push(name)
        } else {
          // Share one listing with the cover cache, even when a new cover is needed.
          let listing
          const readDirectory = () => (listing ??= readdir(dir, { withFileTypes: true }))
          await thumbnails.cover(root, dir, signal, { readDirectory, rules: job.coverRules })
          if (signal.aborted) return
          for (const item of await readDirectory()) {
            if (progress.recursive && item.isFile() && isArchiveFile(item.name))
              stack.push({ file: path.join(dir, item.name), path: '' })
            if (item.isFile() && supportsThumbnail(item.name)) {
              if (/\.ts$/i.test(item.name) && !(await isTsVideo(path.join(dir, item.name)))) continue
              files.push(item.name)
            } else if (progress.recursive && item.isDirectory()) stack.push({ file: path.join(dir, item.name) })
          }
        }
      } catch {
        if (!signal.aborted) progress.unreadable++
        continue
      }
      if (signal.aborted) return
      progress.folders++
      progress.total += files.length
      progress.scanning = stack.length > 0
      let index = 0
      async function worker() {
        while (!signal.aborted && index < files.length) {
          const name = files[index++]
          const file = archive ? dir : path.join(dir, name)
          const result = await thumbnails
            .get(root, file, signal, { priority: 3, warm: true, member: archive ? name : undefined, rules: job.coverRules })
            .catch(() => null)
          if (signal.aborted) return
          if (result === 'skipped') progress.skipped++
          else if (result === 'generated') progress.generated++
          else progress.failed++
        }
      }
      // The shared priority queue reserves decoder capacity for visible items.
      await Promise.all(Array.from({ length: Math.min(3, files.length) }, worker))
    }
  }

  async function start({ id, url, recursive, coverRules }) {
    if (choosing || active) throw new Error('已有缓存生成任务正在运行。')
    if (
      typeof recursive !== 'boolean' ||
      (id !== undefined && (typeof id !== 'string' || !/^[0-9a-f]{64}$/.test(id))) ||
      (url !== undefined && (typeof url !== 'string' || id !== undefined))
    )
      throw new Error('请选择有效的文件夹。')
    choosing = true
    try {
      let folder
      const archive = url !== undefined ? await library.archiveLocation(url) : null
      if (url !== undefined) folder = archive?.file ?? await library.resolveUrl(url)
      else if (id) folder = library.grantedThumbnailRoots().find((root) => rootId(root) === id)
      if (!folder) {
        // Cache metadata is never a grant. A disconnected album must be reselected.
        const selected = await chooseDirectory(!!id)
        if (!selected) return snapshot()
        const resolved = await realpath(selected)
        if (id && rootId(resolved) !== id)
          throw new Error('所选目录与缓存不匹配，请重新选择原文件夹。')
        if (exclude.includes(resolved)) throw new Error('请选择可访问的媒体文件夹。')
        folder = (await library.select(resolved)).localPath
      }
      if (
        (await realpath(folder)) !== folder ||
        (!archive && !(await stat(folder)).isDirectory()) ||
        exclude.includes(folder)
      )
        throw new Error('请选择可访问的媒体文件夹。')
      const root = library.thumbnailRoot(folder)
      if (!root) throw new Error('请重新打开该文件夹。')
      const job = { root, archive, coverRules, controller: new AbortController() }
      active = job
      const progress = {
        name: path.basename(folder) || folder,
        state: 'running',
        recursive,
        scanning: true,
        folders: 0,
        total: 0,
        generated: 0,
        skipped: 0,
        failed: 0,
        unreadable: 0,
      }
      status = progress
      void scan(job, folder, progress)
        .then(() => {
          if (active !== job) return
          active = undefined
          progress.scanning = false
          progress.state = 'complete'
        })
        .catch(() => {
          if (active === job) stop()
        })
      return snapshot()
    } finally {
      choosing = false
    }
  }

  return { start, stop, snapshot }
}
