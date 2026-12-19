import type { LocationRef, Place } from '../sources/types'
import { isVirtual } from '../sources/browserFiles'
import { normalizeRemoteUrl } from '../sources/remote'

export type Directory = { place: Place; trail: LocationRef[] }

export function addressOf({ place, trail }: Directory): string {
  if (place.mediaUrl) return place.mediaUrl
  if (place.kind === 'browser' || place.kind === 'offline') return trail.map(c => c.name).join(' / ')
  if (place.kind !== 'local') return trail.at(-1)!.url
  const root = place.localPath ?? place.name
  const separator = root.includes('\\') ? '\\' : '/'
  return [root, ...trail.slice(1).map((item) => item.name)].reduce(
    (path, name) => path + (path.endsWith(separator) ? '' : separator) + name,
  )
}

// Resolve known roots here to retain their breadcrumbs and navigation history.
export function findDirectory(raw: string, places: Place[]): Directory | null {
  const address = raw.trim()
  if (!address) return null
  const remote = /^https?:\/\//i.test(address) ? new URL(normalizeRemoteUrl(address)) : null
  for (const place of places) {
    if (isVirtual(place)) continue
    const trail: LocationRef[] = [place]
    const root = new URL(place.url)
    let segments: string[]
    if (place.kind === 'local') {
      if (remote) continue
      const base = place.localPath ?? place.name
      const windows = base.includes('\\')
      const clean = (s: string) => (windows ? s.replaceAll('\\', '/') : s).replace(/\/+$/, '') + '/'
      const prefix = clean(base)
      const target = clean(address)
      if (
        !(windows
          ? target.toLowerCase().startsWith(prefix.toLowerCase())
          : target.startsWith(prefix))
      )
        continue
      segments = target.slice(prefix.length).split('/').filter(Boolean)
    } else {
      if (!remote || remote.origin !== root.origin || !remote.pathname.startsWith(root.pathname))
        continue
      segments = remote.pathname
        .slice(root.pathname.length)
        .split('/')
        .filter(Boolean)
        .map(decodeURIComponent)
    }
    for (const name of segments) {
      if (name === '.' || name === '..' || /[/\\\0]/.test(name)) throw new Error('目录路径无效。')
      root.pathname += encodeURIComponent(name) + '/'
      trail.push({ name, url: root.href })
    }
    if (remote && trail.length > 1) trail[trail.length - 1].url = remote.href
    return { place, trail }
  }
  return null
}
