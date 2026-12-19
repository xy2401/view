import { hash } from 'node:crypto'
import { lstatSync, readdirSync, statSync } from 'node:fs'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'

export const rootId = (root) => hash('sha256', root)

// Only manage databases created by this application, even inside a custom directory.
const applicationId = 0x56323430 // V240

function isAlbum(db) {
  return db.prepare('PRAGMA application_id').get().application_id === applicationId
}

export function initializeDatabase(db, root) {
  if (isAlbum(db)) return
  if (db.prepare('PRAGMA page_count').get().page_count) throw new Error('不是本应用的缩略图库。')
  db.exec('PRAGMA auto_vacuum=FULL')
  transaction(db, () => {
    db.exec(`
      PRAGMA application_id = ${applicationId};
      CREATE TABLE thumbnails (
        path TEXT PRIMARY KEY, stamp TEXT NOT NULL, mime TEXT NOT NULL, data BLOB NOT NULL,
        used INTEGER NOT NULL, duration REAL
      );
      CREATE INDEX recently_used ON thumbnails(used);
      CREATE TABLE dimensions (
        path TEXT PRIMARY KEY, stamp TEXT NOT NULL, width INTEGER NOT NULL, height INTEGER NOT NULL
      );
      CREATE TABLE album (name TEXT PRIMARY KEY);
      CREATE TABLE covers (path TEXT PRIMARY KEY, stamp TEXT NOT NULL, summary TEXT NOT NULL);
    `)
    // Persist a display name only. Neither a filesystem grant nor a full path is needed.
    db.prepare('INSERT INTO album(name) VALUES (?)').run(path.basename(root) || root)
  })
}

export function storeDimensions(db, rows) {
  const insert = db.prepare(`
    INSERT INTO dimensions(path, stamp, width, height) VALUES (?, ?, ?, ?)
    ON CONFLICT(path) DO UPDATE SET stamp=excluded.stamp, width=excluded.width, height=excluded.height
    WHERE dimensions.stamp != excluded.stamp
  `)
  for (const { relative, stamp, width, height } of rows) insert.run(relative, stamp, width, height)
}

export function transaction(db, write) {
  db.exec('BEGIN')
  try {
    write()
    db.exec('COMMIT')
    return true
  } catch (error) {
    db.exec('ROLLBACK')
    throw error
  }
}

function files(directory) {
  try {
    return readdirSync(directory, { withFileTypes: true })
      .filter((entry) => entry.isFile() && /^[0-9a-f]{64}\.sqlite$/.test(entry.name))
      .map((entry) => {
        const filename = path.join(directory, entry.name)
        return { filename, id: entry.name.slice(0, 64) }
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
    if (!isAlbum(db)) return null
    // A cached "no artwork" result has a duration but no image to count.
    const { count } = db.prepare('SELECT COUNT(*) AS count FROM thumbnails WHERE length(data) > 0').get()
    const { name } = db.prepare('SELECT name FROM album LIMIT 1').get()
    return { ...file, count, name, bytes: statSync(file.filename).size }
  } catch {
    return null
  } finally {
    db?.close()
  }
}

export function cacheFiles(directory) {
  return files(directory).map(inspect).filter(Boolean)
}

// Each SQLite file has its own budget, including indexes, covers and dimensions.
// FULL auto-vacuum releases pages after each batch. Keep 10% free to avoid
// compacting again on every thumbnail written near the limit.
function trimFile({ filename, id }, settings) {
  const mb = settings.rootLimitsMB?.[id] ?? settings.cacheLimitMB
  if (!mb) return
  const limit = mb * 1024 ** 2
  let db
  try {
    const file = lstatSync(filename)
    if (!file.isFile() || file.size <= limit) return
    db = new DatabaseSync(filename)
    if (!isAlbum(db)) return
    let bytes = file.size
    const target = Math.floor(limit * 0.9)
    // Only reclaim metadata if exhausting the thumbnail rows wasn't enough.
    for (const table of ['thumbnails', 'covers', 'dimensions']) {
      if (bytes <= target) break
      let { count } = db.prepare('SELECT COUNT(*) AS count FROM ' + table).get()
      if (!count) continue
      const order = table === 'thumbnails' ? 'used, rowid' : 'rowid'
      const remove = db.prepare(
        `DELETE FROM ${table} WHERE rowid IN (SELECT rowid FROM ${table} ORDER BY ${order} LIMIT ?)`,
      )
      while (count && bytes > target) {
        const batch = Math.max(1, Math.ceil((count * (bytes - target)) / bytes))
        const { changes } = remove.run(batch)
        if (!changes) break
        count -= changes
        bytes = statSync(filename).size
      }
    }
  } catch {
    // A missing, read-only or temporarily locked file can't block the other albums.
  } finally {
    db?.close()
  }
}

// Only startup and a settings change inspect inactive albums. A write checks
// the one file it changed, regardless of how many other albums exist.
export function trimCache(directory, settings, root) {
  if (root !== undefined) {
    const id = rootId(root)
    trimFile({ id, filename: path.join(directory, id + '.sqlite') }, settings)
    return
  }
  for (const file of files(directory)) trimFile(file, settings)
}
