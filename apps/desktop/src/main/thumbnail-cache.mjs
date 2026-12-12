import { constants, mkdirSync, rmSync } from 'node:fs'
import { open, realpath } from 'node:fs/promises'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { thumbnailPolicy } from './thumbnail-settings.mjs'
import { cacheFiles, initializeDatabase, rootId, trimCache } from './thumbnail-storage.mjs'

// The historical v1 stamps always mean WebP. Reuse them only for that encoder.
function profileFor({ format = thumbnailPolicy.defaults.format, size, quality }) {
  if (format === 'webp') return size === 320 && quality === 78 ? 'v1' : 'v1-' + size + '-' + quality
  return 'v1-' + format + '-' + size + '-' + quality
}
const maxDecoders = 2
const maxOpenDatabases = 8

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
  getSettings = () => thumbnailPolicy.defaults,
}) {
  const databases = new Map()
  const retired = new Set()
  const pending = new Map()
  const waiting = new Set()
  const stats = { hits: 0, misses: 0, writes: 0, writeMs: 0 }
  const versions = new Map()
  let space = 0
  let active = 0
  let closed = false

  function releaseDatabase(root) {
    databases.get(root)?.close()
    databases.delete(root)
  }

  function databasePath(root) {
    return path.join(directory, rootId(root) + '.sqlite')
  }

  function releaseId(id) {
    for (const root of databases.keys()) {
      if (rootId(root) === id) releaseDatabase(root)
    }
  }

  function enforceLimit() {
    const mb = getSettings().cacheLimitMB ?? thumbnailPolicy.defaultCacheLimitMB
    space = trimCache(directory, mb * 1024 ** 2, releaseId)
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
          space -= 32768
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

  async function render(job) {
    const thumb = await generate(job.filename, job.settings)
    if (closed || !job.clients.size || !validImage(thumb)) return null
    if ((await stampOf(job.filename)) !== job.sourceStamp || closed || !job.clients.size)
      return null
    // A slow request from before a settings change must not overwrite the new image.
    if (profileFor(getSettings()) !== profileFor(job.settings)) return thumb
    const start = performance.now()
    const result = withDatabase(job.root, (db) =>
      db
        .prepare(
          'INSERT OR REPLACE INTO thumbnails(path, stamp, mime, data, used) VALUES (?, ?, ?, ?, ?)',
        )
        .run(job.relative, job.stamp, thumb.mime, thumb.data, Date.now()),
    )
    if (result) {
      stats.writes++
      stats.writeMs += performance.now() - start
      // Reserve room for SQLite pages. Recount actual bytes only near the limit.
      space -= thumb.data.length + 8192
      if (space <= 0) {
        try {
          enforceLimit()
        } catch {
          /* A failed cleanup must not hide the image. */
        }
      }
    }
    return { data: Buffer.from(thumb.data), mime: thumb.mime }
  }

  function pump() {
    while (!closed && active < maxDecoders && waiting.size) {
      const job = waiting.values().next().value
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
      space = 0
    },
    async get(root, filename, signal) {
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
      const settings = getSettings()
      const stamp = profileFor(settings) + ':' + sourceStamp
      const key = JSON.stringify([root, relative, stamp])
      let job = pending.get(key)
      if (!job) {
        const hit = withDatabase(root, (db) => {
          const row = db
            .prepare('SELECT mime, data, used FROM thumbnails WHERE path = ? AND stamp = ?')
            .get(relative, stamp)
          // Avoid rewriting a catalog on every revisit while scrolling.
          if (row && Date.now() - row.used >= 60_000)
            db.prepare('UPDATE thumbnails SET used = ? WHERE path = ?').run(Date.now(), relative)
          return row
        })
        if (validImage(hit)) {
          stats.hits++
          return { data: Buffer.from(hit.data), mime: hit.mime }
        }
        stats.misses++
        job = { key, root, filename, relative, stamp, sourceStamp, settings, clients: new Set() }
        pending.set(key, job)
        waiting.add(job)
      }
      return new Promise((resolve) => {
        const finish = (value) => {
          signal?.removeEventListener('abort', cancel)
          job.clients.delete(finish)
          resolve(value)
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
