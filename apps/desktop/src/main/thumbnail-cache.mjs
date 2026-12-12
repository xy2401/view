import { constants, mkdirSync, rmSync } from 'node:fs'
import { open, realpath, readdir, stat } from 'node:fs/promises'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { thumbnailPolicy } from './thumbnail-settings.mjs'
import { isVideo, supportsThumbnail } from '../sharing/thumbnail-types.mjs'
import {
  cacheFiles,
  initializeDatabase,
  rootId,
  trimCache,
  storeDimensions,
  transaction,
} from './thumbnail-storage.mjs'

function profileFor({ format, size, quality }) {
  return [format, size, quality].join('-')
}

const maxOpenDatabases = 8

function thumbnailData({ data, mime, duration }) {
  return { data: Buffer.from(data), mime, ...(duration > 0 ? { duration } : {}) }
}

function validSize(value) {
  return (
    Number.isSafeInteger(value?.width) &&
    Number.isSafeInteger(value.height) &&
    value.width > 0 &&
    value.height > 0
  )
}

function validImage(value) {
  return (
    value?.data instanceof Uint8Array &&
    value.data.length > 0 &&
    ['image/jpeg', 'image/png', 'image/webp', 'image/avif'].includes(value.mime)
  )
}

async function stampOf(filename) {
  if ((await realpath(filename)) !== filename) return null
  const handle = await open(
    filename,
    constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0),
  )
  try {
    const info = await handle.stat({ bigint: true })
    if (!info.isFile()) return null
    return [info.size, info.mtimeNs, info.ctimeNs, info.dev, info.ino].join(':')
  } finally {
    await handle.close()
  }
}

export function createThumbnailCache({
  directory,
  generate,
  probe = async (filename) =>
    (await import('./render-thumbnail.mjs')).readImageDimensions(filename),
  getSettings = () => thumbnailPolicy.defaults,
}) {
  const databases = new Map()
  const retired = new Set()
  const pending = new Map()
  const waiting = new Set()
  const stats = { hits: 0, misses: 0, writes: 0, writeMs: 0 }
  const versions = new Map()
  let active = 0
  let maxDecoders = 2
  let closed = false

  function releaseDatabase(root) {
    databases.get(root)?.close()
    databases.delete(root)
  }

  function databasePath(root) {
    return path.join(directory, rootId(root) + '.sqlite')
  }

  function enforceLimit(root) {
    trimCache(directory, getSettings(), root)
  }

  function cancelRoot(root) {
    versions.set(root, (versions.get(root) ?? 0) + 1)
    for (const job of pending.values()) {
      if (job.root !== root) continue
      waiting.delete(job)
      pending.delete(job.key)
      // An active decoder may still finish. render() drops results without consumers.
      for (const finish of job.clients) finish(null)
    }
    releaseDatabase(root)
  }

  function withDatabase(root, action) {
    const filename = databasePath(root)
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        let db = databases.get(root)
        if (db) databases.delete(root)
        else {
          if (databases.size >= maxOpenDatabases) releaseDatabase(databases.keys().next().value)
          mkdirSync(directory, { recursive: true, mode: 0o700 })
          db = new DatabaseSync(filename)
          databases.set(root, db)
          initializeDatabase(db, root)
        }
        databases.set(root, db)
        return action(db)
      } catch (error) {
        releaseDatabase(root)
        // Only rebuild databases SQLite positively identified as corrupt or non-SQLite.
        // A locked or read-only cache may be retried on a later request.
        if (attempt || ![11, 26].includes(error.errcode & 0xff)) return null
        try {
          rmSync(filename, { force: true })
        } catch {
          return null
        }
      }
    }
  }

  async function checkedSource(root, filename, signal) {
    if (closed || retired.has(root) || signal?.aborted) return null
    if (!path.isAbsolute(root) || !path.isAbsolute(filename)) return null
    const relative = path.relative(root, filename)
    if (
      !relative ||
      relative === '..' ||
      relative.startsWith('..' + path.sep) ||
      path.isAbsolute(relative)
    )
      return null
    let sourceStamp
    if (!versions.has(root)) versions.set(root, 0)
    const version = versions.get(root)
    try {
      sourceStamp = await stampOf(filename)
    } catch {
      return null
    }
    if (
      !sourceStamp ||
      closed ||
      retired.has(root) ||
      version !== versions.get(root) ||
      signal?.aborted
    )
      return null
    return { relative, sourceStamp }
  }

  // Header reads share one limit across desktop windows and LAN clients. They
  // don't have to wait behind the much slower thumbnail encoder queue.
  const readers = []
  let reading = 0
  async function readSize(root, filename, fresh, writes) {
    if (reading >= 6) await new Promise((resolve) => readers.push(resolve))
    else reading++
    try {
      if (!fresh() || !filename || !supportsThumbnail(filename)) return null
      const source = await checkedSource(root, filename)
      if (!source || !fresh()) return null
      const { relative, sourceStamp: stamp } = source
      const cached = withDatabase(root, (db) =>
        db
          .prepare('SELECT width, height FROM dimensions WHERE path = ? AND stamp = ?')
          .get(relative, stamp),
      )
      if (validSize(cached)) return { width: cached.width, height: cached.height }
      if (isVideo(filename)) return null
      const size = await probe(filename)
      if (!validSize(size) || !fresh() || (await stampOf(filename)) !== stamp) return null
      writes.push({ relative, stamp, ...size })
      return size
    } catch {
      return null
    } finally {
      if (readers.length) readers.shift()()
      else reading--
    }
  }

  async function render(job) {
    const thumb = await generate(job.filename, job.settings)
    if (closed || !job.clients.size || !validImage(thumb)) return null
    if ((await stampOf(job.filename)) !== job.sourceStamp || closed || !job.clients.size)
      return null
    // A slow request from before a settings change must not overwrite the new image.
    if (job.preview || profileFor(getSettings()) !== profileFor(job.settings)) return thumb
    const start = performance.now()
    const result = withDatabase(job.root, (db) =>
      transaction(db, () => {
        if (validSize(thumb))
          storeDimensions(db, [
            {
              relative: job.relative,
              stamp: job.sourceStamp,
              width: thumb.width,
              height: thumb.height,
            },
          ])
        db.prepare(
          'INSERT OR REPLACE INTO thumbnails(path, stamp, mime, data, used, duration) VALUES (?, ?, ?, ?, ?, ?)',
        ).run(job.relative, job.stamp, thumb.mime, thumb.data, Date.now(), thumb.duration ?? null)
      }),
    )
    if (result) {
      job.stored = true
      stats.writes++
      stats.writeMs += performance.now() - start
      enforceLimit(job.root)
    }
    return thumbnailData(thumb)
  }

  function pump() {
    while (!closed && active < maxDecoders && waiting.size) {
      let job = waiting.values().next().value
      for (const candidate of waiting) {
        if (candidate.priority < job.priority) job = candidate
        if (!job.priority) break
      }
      // Leave capacity for foreground decodes while warming a folder.
      if (job.priority === 3 && active >= Math.max(1, maxDecoders - 1)) break
      waiting.delete(job)
      active++
      void render(job)
        .catch(() => null)
        .then((value) => {
          for (const finish of job.clients) finish(value)
          if (pending.get(job.key) === job) pending.delete(job.key)
          active--
          pump()
        })
    }
  }

  return {
    enforceLimit,
    setWorkers(count) {
      maxDecoders = [1, 2, 3, 4].includes(count) ? count : 2
      pump()
    },
    info() {
      const roots = cacheFiles(directory).map(({ id, name, count, bytes }) => ({
        id,
        name,
        count,
        bytes,
      }))
      roots.sort((a, b) => b.bytes - a.bytes)
      return {
        directory,
        roots,
        ...stats,
        count: roots.reduce((sum, root) => sum + root.count, 0),
        bytes: roots.reduce((sum, root) => sum + root.bytes, 0),
      }
    },
    clear(id) {
      // Only accept an identifier from a recognized cache in our own directory.
      // No path supplied by a renderer ever reaches the filesystem here.
      const files = cacheFiles(directory).filter((file) => id === undefined || file.id === id)
      if (id !== undefined && !files.length) throw new Error('未找到该目录的缩略图缓存。')
      for (const root of versions.keys()) {
        if (id === undefined || rootId(root) === id) cancelRoot(root)
      }
      for (const file of files) rmSync(file.filename, { force: true })
    },
    // A cover references existing thumbnail rows. Only the ordered choices
    // and counts need their own row, invalidated by a directory change.
    async cover(root, dir, signal, readDirectory = () => readdir(dir, { withFileTypes: true })) {
      if (closed || retired.has(root) || signal?.aborted) return null
      const relative = path.relative(root, dir)
      if (relative === '..' || relative.startsWith('..' + path.sep) || path.isAbsolute(relative))
        return null
      if (!versions.has(root)) versions.set(root, 0)
      const version = versions.get(root)
      const fresh = () => !closed && !signal?.aborted && version === versions.get(root)
      async function stamp() {
        if ((await realpath(dir)) !== dir) return null
        const info = await stat(dir, { bigint: true })
        if (!info.isDirectory()) return null
        return [info.dev, info.ino, info.mtimeNs, info.ctimeNs].join(':')
      }
      const before = await stamp()
      if (!before || !fresh()) return null
      const cached = withDatabase(root, (db) =>
        db.prepare('SELECT summary FROM covers WHERE path=? AND stamp=?').get(relative, before),
      )
      if (cached) {
        try {
          const value = JSON.parse(cached.summary)
          if (
            Array.isArray(value.names) &&
            value.names.every(
              (name) =>
                typeof name === 'string' && path.basename(name) === name && supportsThumbnail(name),
            )
          )
            return value
        } catch {
          /* regenerate a broken row */
        }
      }
      const files = await readDirectory()
      if (!fresh()) return null
      const photos = [],
        clips = []
      for (const file of files) {
        if (!file.isFile() || !supportsThumbnail(file.name)) continue
        if (isVideo(file.name)) clips.push(file.name)
        else photos.push(file.name)
      }
      const names = photos.length ? photos : clips
      const order = new Intl.Collator('zh-CN', { numeric: true, sensitivity: 'base' })
      const value = {
        images: photos.length,
        videos: clips.length,
        names: names.sort(order.compare).slice(0, 4),
      }
      if ((await stamp()) !== before || !fresh()) return null
      if (
        withDatabase(root, (db) =>
          db
            .prepare('INSERT OR REPLACE INTO covers(path,stamp,summary) VALUES (?,?,?)')
            .run(relative, before, JSON.stringify(value)),
        )
      )
        enforceLimit(root)
      return value
    },
    async dimensions(root, filenames, signal) {
      if (!versions.has(root)) versions.set(root, 0)
      const version = versions.get(root)
      const fresh = () =>
        !closed && !retired.has(root) && !signal?.aborted && versions.get(root) === version
      const writes = []
      const result = await Promise.all(
        filenames.map((filename) => readSize(root, filename, fresh, writes)),
      )
      if (!fresh()) return filenames.map(() => null)
      // A single commit per group, independent of size, quality and encoder.
      if (
        writes.length &&
        withDatabase(root, (db) => transaction(db, () => storeDimensions(db, writes)))
      ) {
        enforceLimit(root)
      }
      return result
    },
    async get(root, filename, signal, { preview = 0, priority = 1, warm = false } = {}) {
      const source = await checkedSource(root, filename, signal)
      if (!source) return null
      const { relative, sourceStamp } = source
      const settings = preview ? { size: preview, format: 'webp', quality: 87 } : getSettings()
      const kind = preview ? 'preview' : isVideo(filename) ? 'video' : 'image'
      const stamp = [kind, profileFor(settings), sourceStamp].join(':')
      const key = JSON.stringify([root, relative, stamp])
      let job = pending.get(key)
      if (job) job.priority = Math.min(priority, job.priority)
      if (!job) {
        const hit =
          !preview &&
          withDatabase(root, (db) => {
            // A folder build only checks validity. Skip the blob read and preserve LRU order.
            if (warm)
              return db.prepare(
                'SELECT 1 FROM thumbnails WHERE path = ? AND stamp = ? AND length(data) > 0',
              ).get(relative, stamp)
            const row = db
              .prepare('SELECT mime, data, used, duration FROM thumbnails WHERE path = ? AND stamp = ?')
              .get(relative, stamp)
            // Avoid rewriting a catalog on every revisit while scrolling.
            if (row && Date.now() - row.used >= 60_000)
              db.prepare('UPDATE thumbnails SET used = ? WHERE path = ?').run(Date.now(), relative)
            return row
          })
        if (warm && hit) return 'skipped'
        if (validImage(hit)) {
          stats.hits++
          return thumbnailData(hit)
        }
        if (!preview && !warm) stats.misses++
        job = {
          key,
          root,
          filename,
          relative,
          stamp,
          sourceStamp,
          settings,
          preview,
          priority,
          clients: new Set(),
        }
        pending.set(key, job)
        waiting.add(job)
      }
      return new Promise((resolve) => {
        const finish = (value) => {
          signal?.removeEventListener('abort', cancel)
          job.clients.delete(finish)
          // A foreground viewer can still display an image after a failed disk write.
          resolve(warm ? (value && job.stored ? 'generated' : null) : value)
        }
        const cancel = () => {
          finish(null)
          if (!job.clients.size && waiting.delete(job)) pending.delete(key)
        }
        job.clients.add(finish)
        signal?.addEventListener('abort', cancel, { once: true })
        pump()
      })
    },

    discardRoot(root) {
      retired.add(root)
      cancelRoot(root)
      try {
        rmSync(databasePath(root), { force: true })
      } catch {
        // A read-only or locked derivative remains inactive even if it cannot be unlinked.
      }
    },

    close() {
      closed = true
      for (const job of pending.values()) {
        for (const finish of job.clients) finish(null)
      }
      waiting.clear()
      pending.clear()
      for (const root of databases.keys()) releaseDatabase(root)
    },
  }
}
