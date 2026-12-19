// Shared by the desktop, HTTP server and browser-only folder listings.
export const defaultCoverRules = 'p-cover.jpeg, cover, *cover*, folder, album'
export const maxCoverRulesLength = 256

export function coverRules(value) {
  return typeof value === 'string' && value.length <= maxCoverRulesLength ? value : defaultCoverRules
}

// Match only the leaf name. Treat every character except * literally.
function matcher(pattern) {
  const parts = pattern.split('*')
  if (parts.length === 1) return (text) => text === pattern
  const first = parts.shift()
  const last = parts.pop()
  return (text) => {
    if (!text.startsWith(first) || !text.endsWith(last)) return false
    let pos = first.length
    for (const part of parts) {
      const index = text.indexOf(part, pos)
      if (index < 0) return false
      pos = index + part.length
    }
    return pos <= text.length - last.length
  }
}

// Preserve the listing order for ties. Only the four best matches can be displayed.
export function coverCandidates(photos, rules, fallback = [], nameOf = (name) => name) {
  const matches = coverRules(rules).normalize().toLowerCase().split(/[,，]/)
    .map((s) => s.trim()).filter(Boolean).map(matcher)
  const groups = matches.map(() => [])
  if (matches.length) {
    for (const photo of photos) {
      const path = nameOf(photo)
      const name = path.slice(path.lastIndexOf('/') + 1).normalize().toLowerCase()
      const dot = name.lastIndexOf('.')
      const stem = dot > 0 ? name.slice(0, dot) : name
      const rank = matches.findIndex((match) => match(name) || match(stem))
      if (rank >= 0 && groups[rank].length < 4) groups[rank].push(photo)
      if (groups[0].length === 4) break
    }
  }
  return [...new Set([...groups.flat(), ...fallback.slice(0, 4), ...photos.slice(0, 4)])].slice(0, 4)
}

// Return ordinals, not paths. Two archive members may have the same name.
export function archiveCandidates(names, rules) {
  const order = new Intl.Collator('zh-CN', { numeric: true, sensitivity: 'base' })
  const images = []
  for (const [index, path] of names.entries()) {
    const name = path.replaceAll('\\', '/').replace(/^(\.\/)+/, '')
    if (!/\.(?:jpe?g|png|webp|gif|avif)$/i.test(name) || /(^|\/)(?:\.|__MACOSX\/)/i.test(name)) continue
    images.push({ index, name })
  }
  images.sort((a, b) => order.compare(a.name, b.name))
  return coverCandidates(images, rules, [], (item) => item.name).map((item) => item.index)
}
