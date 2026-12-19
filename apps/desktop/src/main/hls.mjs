import { randomUUID } from 'node:crypto'

// Only a submitted HTTP(S) playlist can start a session. A playlist may grant
// its own origin's referenced resources, never generic access to a web server.
const playlistLimit = 8 * 1024 * 1024
const mediaHeaders = {
  'Access-Control-Allow-Origin': 'view-app://app',
  'Access-Control-Expose-Headers': 'Content-Range, X-Playlist-URL',
  'Cache-Control': 'no-store',
  'Content-Security-Policy': "sandbox; default-src 'none'",
  'X-Content-Type-Options': 'nosniff',
}

async function playlistText(body) {
  const reader = body.getReader()
  const decoder = new TextDecoder()
  let length = 0, text = ''
  try {
    for (;;) {
      const { value, done } = await reader.read()
      if (done) break
      length += value.length
      if (length > playlistLimit) throw new Error('播放列表过大')
      text += decoder.decode(value, { stream: true })
    }
    text += decoder.decode()
    if (!text.trimStart().startsWith('#EXTM3U')) throw new Error('无效的播放列表')
    return text
  } finally {
    await reader.cancel()
  }
}

function sameServer(url, base) {
  return url.protocol === base.protocol && url.origin === base.origin && !url.username && !url.password
}

function references(text, base) {
  const urls = new Set()
  for (const item of text.split(/\r?\n/)) {
    const line = item.trim()
    const ref = line.startsWith('#') ? line.match(/[:,]URI="([^"]+)"/)?.[1] : line
    if (!ref || !URL.canParse(ref, base)) continue
    const url = new URL(ref, base)
    url.hash = ''
    if (sameServer(url, base)) urls.add(url.href)
  }
  return urls
}

// Node fetch exposes the Location header on manual redirects. We must validate
// each hop and resolve relative segment URLs against the final playlist path.
export function createHlsSessions(fetchMedia = fetch) {
  const sessions = new Map()
  return {
    open(address) {
      const url = new URL(address.trim().replace(/^"(.+)"$/, '$1'))
      if (!/^https?:$/.test(url.protocol) || url.username || url.password || !/\.m3u8$/i.test(url.pathname))
        throw new Error('无效的在线播放地址')
      url.hash = ''
      const id = randomUUID()
      sessions.set(id, { root: url.href, lists: new Map() })
      return id
    },
    close(id) { sessions.delete(id) },
    clear() { sessions.clear() },
    async handle(request) {
      const route = new URL(request.url)
      const session = sessions.get(route.hostname)
      const href = route.searchParams.get('url')
      const manifest = route.pathname === '/playlist'
      if (request.method !== 'GET' || (!manifest && route.pathname !== '/part') || !session || !href)
        return new Response(null, { status: 403 })
      const root = manifest && href === session.root
      if (!root && ![...session.lists.values()].some((list) => list.has(href)))
        return new Response(null, { status: 403 })
      const range = request.headers.get('Range')
      if (range && !/^bytes=\d+-\d*$/.test(range)) return new Response(null, { status: 416 })
      try {
        let url = new URL(href)
        for (let redirects = 0; redirects < 5; redirects++) {
          const result = await fetchMedia(url.href, {
            signal: request.signal,
            credentials: 'omit',
            redirect: 'manual',
            cache: 'no-store',
            headers: range ? { Range: range } : {},
          })
          if ([301, 302, 303, 307, 308].includes(result.status) && result.headers.has('location')) {
            await result.body?.cancel()
            const next = new URL(result.headers.get('location'), url)
            if (!sameServer(next, url)) break
            url = next
            continue
          }
          if (!result.ok || !result.body || !sessions.has(route.hostname)) {
            await result.body?.cancel()
            return new Response(null, { status: result.ok ? 410 : result.status, headers: mediaHeaders })
          }
          const headers = new Headers(mediaHeaders)
          if (manifest) {
            const text = await playlistText(result.body)
            session.lists.set(href, references(text, url))
            headers.set('Content-Type', 'application/vnd.apple.mpegurl')
            headers.set('X-Playlist-URL', url.href)
            return new Response(text, { headers })
          }
          headers.set('Content-Type', 'application/octet-stream')
          if (result.headers.has('Content-Range')) headers.set('Content-Range', result.headers.get('Content-Range'))
          return new Response(result.body, { status: result.status, headers })
        }
      } catch {
        // Do not include playback URLs or signed query strings in error messages.
      }
      return new Response(null, { status: 502, headers: mediaHeaders })
    },
  }
}
