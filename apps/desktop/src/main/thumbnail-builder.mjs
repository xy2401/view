import { readdir, realpath, stat } from 'node:fs/promises'
import path from 'node:path'
import { supportsThumbnail } from '../sharing/thumbnail-types.mjs'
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
    const stack = [folder]
    while (stack.length && !signal.aborted) {
      const dir = stack.pop()
      if (exclude.includes(dir)) continue
      let entries
      try {
        // Do not follow junctions, symlinks or directories replaced during the scan.
        if ((await realpath(dir)) !== dir || library.thumbnailRoot(dir) !== root)
          throw new Error('目录已变化')
        if (signal.aborted) return
        // Share one listing with the cover cache, even when a new cover is needed.
        let listing
        const readDirectory = () => (listing ??= readdir(dir, { withFileTypes: true }))
        await thumbnails.cover(root, dir, signal, readDirectory)
        if (signal.aborted) return
        entries = await readDirectory()
      } catch {
        if (!signal.aborted) progress.unreadable++
        continue
      }
      if (signal.aborted) return
      progress.folders++
      const files = []
      for (const item of entries) {
        if (item.isFile() && supportsThumbnail(item.name)) files.push(item.name)
        else if (progress.recursive && item.isDirectory()) stack.push(path.join(dir, item.name))
      }
      progress.total += files.length
      progress.scanning = stack.length > 0
      let index = 0
      async function worker() {
        while (!signal.aborted && index < files.length) {
          const file = path.join(dir, files[index++])
          const result = await thumbnails
            .get(root, file, signal, { priority: 3, warm: true })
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

  async function start({ id, url, recursive }) {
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
      if (url !== undefined) folder = await library.resolveUrl(url)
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
        !(await stat(folder)).isDirectory() ||
        exclude.includes(folder)
      )
        throw new Error('请选择可访问的媒体文件夹。')
      const root = library.thumbnailRoot(folder)
      if (!root) throw new Error('请重新打开该文件夹。')
      const job = { root, controller: new AbortController() }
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
