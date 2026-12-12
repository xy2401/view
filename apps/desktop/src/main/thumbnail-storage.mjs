import { hash } from 'node:crypto'
import { readdirSync, rmSync, statSync } from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'

export const rootId = (root) => hash('sha256', root)

export function initializeDatabase(db, root) {
  // For new databases, return freed pages to the OS on commit. Avoid a full
  // rewrite of existing albums on startup. Legacy files are compacted on trim.
  if (!db.prepare("SELECT 1 FROM sqlite_master WHERE name='thumbnails'").get()) {
    db.exec('PRAGMA auto_vacuum=FULL')
    db.exec(
      'CREATE TABLE thumbnails (path TEXT PRIMARY KEY, stamp TEXT NOT NULL, mime TEXT NOT NULL, data BLOB NOT NULL, used INTEGER NOT NULL DEFAULT 0)',
    )
  } else if (
    !db
      .prepare('PRAGMA table_info(thumbnails)')
      .all()
      .some((c) => c.name === 'used')
  ) {
    db.exec('ALTER TABLE thumbnails ADD COLUMN used INTEGER NOT NULL DEFAULT 0')
  }
  db.exec('CREATE INDEX IF NOT EXISTS recently_used ON thumbnails(used)')
  db.exec('CREATE TABLE IF NOT EXISTS album (name TEXT PRIMARY KEY)')
  // Persist a display name only. Neither a filesystem grant nor a full path is needed.
  db.prepare('INSERT OR IGNORE INTO album(name) VALUES (?)').run(path.basename(root) || root)
}

function files(directory) {
  try {
    return readdirSync(directory, { withFileTypes: true })
      .filter((entry) => entry.isFile() && /^[0-9a-f]{64}\.sqlite$/.test(entry.name))
      .map((entry) => {
        const filename = path.join(directory, entry.name)
        return { filename, id: entry.name.slice(0, 64), bytes: statSync(filename).size }
      })
  } catch (error) {
    if (error.code === 'ENOENT') return []
    throw error
  }
}

function inspect(file) {
  let db
  try {
    db = new DatabaseSync(file.filename, { readOnly: true })
    const columns = db
      .prepare('PRAGMA table_info(thumbnails)')
      .all()
      .map((c) => c.name)
    if (!['path', 'stamp', 'mime', 'data'].every((name) => columns.includes(name))) return null
    const legacy = !columns.includes('used')
    const { count } = db.prepare('SELECT COUNT(*) AS count FROM thumbnails').get()
    const oldest = legacy
      ? 0
      : (db.prepare('SELECT MIN(used) AS time FROM thumbnails').get().time ?? 0)
    const name = !legacy && db.prepare('SELECT name FROM album LIMIT 1').get()?.name
    return { ...file, count, name: name || '旧版缓存', oldest, legacy }
  } catch {
    return null
  } finally {
    db?.close()
  }
}

export function cacheFiles(directory) {
  return files(directory).map(inspect).filter(Boolean)
}

// Use disk sizes (including SQLite overhead) instead of compressed payload sizes.
// Check the oldest album entries first. Batch removal and leave some headroom so
// reaching the limit does not cause a compaction on every generated thumbnail.
export function trimCache(directory, limit, release) {
  if (!limit) return Infinity
  const entries = files(directory)
  let total = entries.reduce((sum, file) => sum + file.bytes, 0)
  if (total <= limit) return limit - total
  const target = Math.floor(limit * 0.9)
  const albums = entries.map(inspect).filter(Boolean)
  total = albums.reduce((sum, file) => sum + file.bytes, 0)
  if (total <= limit) return limit - total
  while (total > target && albums.length) {
    albums.sort((a, b) => a.oldest - b.oldest)
    const file = albums.shift()
    const { filename, bytes, id, count, legacy } = file
    try {
      if (!count || bytes <= total - target) {
        release(id)
        rmSync(filename, { force: true })
        total -= bytes
        continue
      }
      const db = new DatabaseSync(filename)
      try {
        const compact = !db.prepare('PRAGMA auto_vacuum').get().auto_vacuum
        const batch = Math.max(1, Math.ceil((count * (total - target)) / bytes))
        const order = legacy ? 'rowid' : 'used'
        db.prepare(
          'DELETE FROM thumbnails WHERE rowid IN (SELECT rowid FROM thumbnails ORDER BY ' +
            order +
            ' LIMIT ?)',
        ).run(batch)
        if (compact) db.exec('PRAGMA auto_vacuum=FULL; VACUUM')
      } finally {
        db.close()
      }
      const remaining = statSync(filename).size
      total -= bytes - remaining
      const next = inspect({ ...file, bytes: remaining })
      if (next && next.count < count) albums.push(next)
    } catch {
      // A read-only or temporarily locked album can be retried on the next pass.
    }
  }
  return Math.max(0, limit - total)
}
