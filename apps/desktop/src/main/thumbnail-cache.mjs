import { constants, mkdirSync, rmSync } from 'node:fs'
import { open, realpath, readdir, stat } from 'node:fs/promises'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { thumbnailPolicy } from './thumbnail-settings.mjs'
import { coverCandidates, coverRules } from '../sharing/cover-rules.mjs'
import { isAudio, isRaster, isTsVideo, isVideo, supportsThumbnail } from '../sharing/thumbnail-types.mjs'
import { documentType, isDocument } from '../sharing/document-types.mjs'
import { archiveImageHeader } from '../sharing/archive-folder.mjs'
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

function pageKey(relative, member) {
  // A relative path on disk can never start with a slash.
  return member ? '/' + JSON.stringify([relative, member]) : relative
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

function validThumbnail(value, filename) {
  return validImage(value) ||
    (value?.mime === 'application/octet-stream' && value.data?.length === 0 &&
      (isAudio(filename) || !!documentType(filename)))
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
      job.controller?.abort()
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
  async function readSize(root, target, fresh, writes, archives, signal) {
    if (reading >= 6) await new Promise((resolve) => readers.push(resolve))
    else reading++
    try {
      const filename = target?.file ?? target
      const member = target?.path
      if (!fresh() || !filename || !supportsThumbnail(member ?? filename)) return null
      if (member && !archives.has(filename)) archives.set(filename, checkedSource(root, filename, signal))
      const source = await (member ? archives.get(filename) : checkedSource(root, filename, signal))
      if (!source || !fresh()) return null
      const { sourceStamp: stamp } = source
      const relative = pageKey(source.relative, member)
      const cached = withDatabase(root, (db) =>
        db
          .prepare('SELECT width, height FROM dimensions WHERE path = ? AND stamp = ?')
          .get(relative, stamp),
      )
      if (validSize(cached)) return { width: cached.width, height: cached.height }
      if (!isRaster(member ?? filename)) return null
      const input = member ? await archiveImageHeader(target, signal) : filename
      if (!input || !fresh()) return null
      const size = await probe(input)
      if (!validSize(size) || !fresh() || (!member && (await stampOf(filename)) !== stamp)) return null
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
    const thumb = await generate(job.filename, job.settings, job.member, job.controller?.signal)
    if (closed || !job.clients.size || !validThumbnail(thumb, job.member ?? job.filename)) return null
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
    // and counts change when the directory or the filename preferences change.
    async cover(root, dir, signal, { rules, readDirectory = () => readdir(dir, { withFileTypes: true }) } = {}) {
      if (closed || retired.has(root) || signal?.aborted) return null
      const relative = path.relative(root, dir)
      if (relative === '..' || relative.startsWith('..' + path.sep) || path.isAbsolute(relative))
        return null
      if (!versions.has(root)) versions.set(root, 0)
      const version = versions.get(root)
      const fresh = () => !closed && !signal?.aborted && version === versions.get(root)
      const preferences = coverRules(rules)
      async function stamp() {
        if ((await realpath(dir)) !== dir) return null
        const info = await stat(dir, { bigint: true })
        if (!info.isDirectory()) return null
        return ['cover-3', info.dev, info.ino, info.mtimeNs, info.ctimeNs, preferences].join(':')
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
      const photos = [], clips = [], tracks = [], documents = [], archives = []
      for (const file of files) {
        if (!file.isFile() || !supportsThumbnail(file.name)) continue
        if (/\.ts$/i.test(file.name) && !(await isTsVideo(path.join(dir, file.name)))) continue
        if (isAudio(file.name)) tracks.push(file.name)
        else if (isVideo(file.name)) clips.push(file.name)
        else if (documentType(file.name) === 'archiveCover') archives.push(file.name)
        else if (isDocument(file.name)) documents.push(file.name)
        else photos.push(file.name)
      }
      const order = new Intl.Collator('zh-CN', { numeric: true, sensitivity: 'base' })
      const album = tracks.length && !clips.length
      const candidates = !photos.length && !clips.length && !tracks.length ? [...documents, ...archives] : photos
      const fallback = album ? tracks.sort(order.compare).slice(0, 3)
        : photos.length ? [] : clips.sort(order.compare)
      const value = {
        images: photos.length,
        videos: clips.length,
        ...(tracks.length ? { audio: tracks.length } : {}),
        ...(documents.length ? { documents: documents.length } : {}),
        ...(archives.length ? { archives: archives.length } : {}),
        names: coverCandidates(candidates.sort(order.compare), preferences, fallback),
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
      // A batch of comic pages shares the same archive version checks.
      const archives = new Map()
      const result = await Promise.all(
        filenames.map((filename) => readSize(root, filename, fresh, writes, archives, signal)),
      )
      for (const [file, pending] of archives) {
        const source = await pending
        if (source && (!fresh() || (await stampOf(file).catch(() => null)) !== source.sourceStamp))
          return filenames.map(() => null)
      }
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
    async get(root, filename, signal, { preview = 0, priority = 1, warm = false, member, cachedOnly = false, rules } = {}) {
      const source = await checkedSource(root, filename, signal)
      if (!source) return null
      const { sourceStamp } = source
      // The page has its own cache key but the stamp belongs to the archive on disk.
      const relative = pageKey(source.relative, member)
      const settings = preview ? { size: preview, format: 'webp', quality: 87 } : getSettings()
      const name = member ?? filename
      const kind = preview ? 'preview' : isVideo(name) ? 'video-native' : isAudio(name) ? 'audio'
        : documentType(name) ? 'document' : 'image'
      const preferences = documentType(name) === 'archiveCover' ? coverRules(rules) : undefined
      const stamp = [kind, profileFor(settings), sourceStamp].join(':') +
        (preferences === undefined ? '' : ':' + preferences)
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
                "SELECT 1 FROM thumbnails WHERE path = ? AND stamp = ? AND (length(data) > 0 OR (? = 1 AND mime = 'application/octet-stream'))",
              ).get(relative, stamp, Number(kind === 'audio' || kind === 'document'))
            const row = db
              .prepare('SELECT mime, data, used, duration FROM thumbnails WHERE path = ? AND stamp = ?')
              .get(relative, stamp)
            // Avoid rewriting a catalog on every revisit while scrolling.
            if (row && Date.now() - row.used >= 60_000)
              db.prepare('UPDATE thumbnails SET used = ? WHERE path = ?').run(Date.now(), relative)
            return row
          })
        if (warm && hit) return 'skipped'
        if (validThumbnail(hit, name)) {
          stats.hits++
          return thumbnailData(hit)
        }
        // A quick-preview list must never start inflating all the pages of a cold archive.
        if (cachedOnly) return null
        if (!preview && !warm) stats.misses++
        job = {
          key,
          root,
          filename,
          member,
          controller: kind === 'document' || member ? new AbortController() : undefined,
          relative,
          stamp,
          sourceStamp,
          settings: preferences === undefined ? settings : { ...settings, coverRules: preferences },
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
          if (!warm) resolve(value)
          else if (!value || !job.stored) resolve(null)
          else resolve(value.data.length ? 'generated' : 'skipped')
        }
        const cancel = () => {
          finish(null)
          if (!job.clients.size && (waiting.delete(job) || job.controller)) {
            job.controller?.abort()
            if (pending.get(key) === job) pending.delete(key)
          }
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
        job.controller?.abort()
        for (const finish of job.clients) finish(null)
      }
      waiting.clear()
      pending.clear()
      for (const root of databases.keys()) releaseDatabase(root)
    },
  }
}
