import type { Entry, LocationRef, Place } from './types'

export type ArchiveSource = 'index' | 'zip' | 'stream'

export const archiveName = (name: string) => /\.(zip|cbz|rar|cbr|7z)$/i.test(name)

export function archiveSource(place: Place | undefined, entry: Entry): ArchiveSource | undefined {
  if (entry.directory || entry.bookRoot || entry.archiveMember || !archiveName(entry.name)) return
  if (place?.kind === 'local' || place?.kind === 'hosted') return 'index'
  return /\.(zip|cbz)$/i.test(entry.name) ? 'zip' : 'stream'
}

// Keep the file URL for single-click preview, download and file bookmarks.
// Only directory navigation appends a slash. A real "Books.zip" directory
// has its slash already and must never be treated as an archive file.
export function isArchive(place: Place | undefined, entry: Entry) {
  return archiveSource(place, entry) === 'index'
}

export function archiveFolder(entry: Entry): Entry {
  return { ...entry, url: entry.url + '/', directory: true, archiveRoot: true }
}

export function treeFolders(place: Place, entries: Entry[]) {
  const result: Entry[] = []
  for (const entry of entries) {
    if (entry.directory) result.push(entry)
    else if (isArchive(place, entry)) result.push(archiveFolder(entry))
  }
  return result
}

export function parentSelection(child: LocationRef): Entry {
  return child.archiveRoot
    ? { ...child, url: child.url.slice(0, -1), directory: false, archiveRoot: undefined }
    : { ...child, directory: true }
}
