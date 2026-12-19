import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto'
import { constants } from 'node:fs'
import { lstat, open, readdir, realpath, stat } from 'node:fs/promises'
import { createServer } from 'node:http'
import path from 'node:path'
import { pipeline } from 'node:stream/promises'
import { byteRange } from './byte-range.mjs'
import { isTsVideo, mediaHeaders, supportsThumbnail, thumbnailOptions } from './thumbnail-types.mjs'
import { childName, directoryDetails, directoryIndex } from './directory.mjs'
import { archiveCover, archiveEntries, archiveImage, resolveArchiveLocation, archiveResponse } from './archive-folder.mjs'
import { documentType } from './document-types.mjs'

const SESSION_SECONDS = 12 * 60 * 60
const contentTypes = {
  html: 'text/html; charset=utf-8',
  css: 'text/css; charset=utf-8',
  js: 'text/javascript; charset=utf-8',
  mjs: 'text/javascript; charset=utf-8',
  wasm: 'application/wasm',
  json: 'application/json',
  txt: 'text/plain; charset=utf-8',
  md: 'text/plain; charset=utf-8',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
  gif: 'image/gif',
  webp: 'image/webp',
  avif: 'image/avif',
  bmp: 'image/bmp',
  ico: 'image/x-icon',
  heic: 'image/heic',
  svg: 'image/svg+xml',
  pdf: 'application/pdf',
  mp4: 'video/mp4',
  m4v: 'video/mp4',
  mov: 'video/quicktime',
  m3u8: 'application/vnd.apple.mpegurl',
  m4s: 'video/iso.segment',
  webm: 'video/webm',
  ogv: 'video/ogg',
  mkv: 'video/x-matroska',
  weba: 'audio/webm',
  opus: 'audio/ogg',
  oga: 'audio/ogg',
  mp3: 'audio/mpeg',
  m4a: 'audio/mp4',
  wav: 'audio/wav',
  ogg: 'audio/ogg',
  flac: 'audio/flac',
  aac: 'audio/aac',
  woff: 'font/woff',
  woff2: 'font/woff2',
}

class HttpError extends Error {
  constructor(status, message) {
    super(message)
    this.status = status
  }
}

function send(response, status, content, type = 'text/plain; charset=utf-8') {
  response.writeHead(status, { 'Content-Type': type, 'Content-Length': Buffer.byteLength(content) })
  response.end(content)
}

function matches(left, right) {
  return (
    typeof left === 'string' &&
    timingSafeEqual(
      createHash('sha256').update(left).digest(),
      createHash('sha256').update(right).digest(),
    )
  )
}

function sessions(accessKey) {
  const secret = randomBytes(32)
  let pairing
  const sign = (token) => createHmac('sha256', secret).update(token).digest('base64url')
  return {
    createPairingToken() {
      pairing = { value: randomBytes(24).toString('base64url'), expires: Date.now() + 120_000 }
      return pairing.value
    },
    login(credentials) {
      const paired =
        pairing && pairing.expires > Date.now() && matches(credentials?.pairingToken, pairing.value)
      if (!paired && !matches(credentials?.key, accessKey))
        throw new HttpError(401, 'Invalid access key')
      if (paired) pairing = undefined
      const token = [
        Date.now() + SESSION_SECONDS * 1000,
        randomBytes(18).toString('base64url'),
      ].join('.')
      return (
        'view_session=' +
        token +
        '.' +
        sign(token) +
        '; Path=/; HttpOnly; SameSite=Strict; Max-Age=' +
        SESSION_SECONDS
      )
    },
    authorized(cookie = '') {
      const token = /(?:^|;\s*)view_session=(\d+\.[\w-]+)\.([\w-]+)(?:;|$)/.exec(cookie)
      return (
        token && Number(token[1].split('.')[0]) > Date.now() && matches(token[2], sign(token[1]))
      )
    },
  }
}

async function readJson(request, limit = 4096) {
  if (request.headers['content-type']?.split(';')[0].trim() !== 'application/json') {
    throw new HttpError(415, 'Expected JSON')
  }
  let bytes = 0
  const chunks = []
  for await (const chunk of request) {
    bytes += chunk.length
    if (bytes > limit) throw new HttpError(413, 'Request too large')
    chunks.push(chunk)
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'))
  } catch {
    throw new HttpError(400, 'Invalid JSON')
  }
}

function requestedCoverRules(request) {
  const encoded = request.headers['x-view-cover-rules']
  if (encoded === undefined) return
  try {
    return decodeURIComponent(encoded)
  } catch {
    throw new HttpError(400, 'Invalid cover rules')
  }
}

function decodePath(url) {
  const pathname = url.split('?')[0]
  if (!pathname.startsWith('/') || pathname.includes('//')) throw new HttpError(400, 'Invalid path')
  const segments = pathname
    .split('/')
    .filter(Boolean)
    .map((part) => {
      let segment
      try {
        segment = decodeURIComponent(part)
      } catch {
        throw new HttpError(400, 'Invalid path encoding')
      }
      if (
        /[/\\\0]/.test(segment) ||
        segment === '.' ||
        segment === '..' ||
        (process.platform === 'win32' && /[:<>|"?*]|[. ]$/.test(segment))
      ) {
        throw new HttpError(400, 'Invalid path segment')
      }
      return segment
    })
  return { pathname, segments }
}

function contained(root, candidate) {
  const relative = path.relative(root, candidate)
  return relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative)
}

// Resolve existing ancestors when a configured directory has not been created yet.
async function realLocation(candidate) {
  try {
    return await realpath(candidate)
  } catch (error) {
    if (error.code !== 'ENOENT' || path.dirname(candidate) === candidate) throw error
    return path.join(await realLocation(path.dirname(candidate)), path.basename(candidate))
  }
}

function isPrivate(roots, target) {
  return roots.some((root) => contained(root, target))
}

async function resolveInside(root, segments, privateRoots) {
  const canonicalRoot = await realpath(root)
  if (isPrivate(privateRoots, canonicalRoot)) throw new HttpError(404, 'Not found')
  let target = canonicalRoot
  if (privateRoots.some((dir) => contained(canonicalRoot, dir))) {
    // Check each directory so that entering a symlink to an application directory is also denied.
    for (const segment of segments) {
      target = await realpath(path.join(target, segment))
      if (isPrivate(privateRoots, target) || !contained(canonicalRoot, target))
        throw new HttpError(404, 'Not found')
    }
  } else {
    target = await realpath(path.join(canonicalRoot, ...segments))
    if (!contained(canonicalRoot, target)) throw new HttpError(404, 'Not found')
  }
  return { target, canonicalRoot }
}

async function visibleShares(shares, privateRoots) {
  if (!privateRoots.length) return shares
  const visible = []
  for (const share of shares) {
    try {
      if (!isPrivate(privateRoots, await realLocation(share.path))) visible.push(share)
    } catch (error) {
      if (!['ENOTDIR', 'ELOOP', 'EACCES', 'EPERM'].includes(error.code)) throw error
    }
  }
  return visible
}

function escapeHTML(value) {
  const entities = { '&': '&amp;', '"': '&quot;', '<': '&lt;', '>': '&gt;' }
  return value.replace(/[&"<>]/g, (ch) => entities[ch])
}

function sendIndex(response, name, entries, dimensions = false, archive = false) {
  const links = entries.map(({ name, href, thumbnail, size, modified, transportStream, archiveStored }) => {
    const preview =
      (archiveStored ? ' data-stored="1"' : '') +
      (transportStream ? ' data-transport-stream="1"' : '') +
      (thumbnail ? ` data-thumbnail="${escapeHTML(thumbnail)}"` : '') +
      (size !== undefined ? ` data-size="${size}"` : '') +
      (modified ? ` data-modified="${modified}"` : '')
    return `<li><a href="${escapeHTML(href)}" data-name="${escapeHTML(name)}"${preview}>${escapeHTML(name)}</a></li>`
  })
  const title = 'Index of ' + escapeHTML(name)
  const body =
    '<!doctype html><html><head><meta charset="utf-8"><meta name="view-directory-index" content="1">' +
    (archive ? '<meta name="view-archive" content="1">' : '') +
    (dimensions ? '<meta name="view-image-dimensions" content="1">' : '') +
    '<title>' +
    title +
    '</title></head><body><h1>' +
    title +
    '</h1><ul>' +
    links.join('\n') +
    '</ul></body></html>'
  response.setHeader('Content-Security-Policy', "default-src 'none'; base-uri 'none'")
  send(response, 200, body, 'text/html; charset=utf-8')
}

async function readEntry(item, target, root, withThumbnails, privateRoots) {
  let itemPath = path.join(target, item.name)
  if (isPrivate(privateRoots, itemPath)) return null
  let info = item
  const eligible = withThumbnails && supportsThumbnail(item.name)
  try {
    if (item.isSymbolicLink()) {
      itemPath = await realpath(itemPath)
      if (!contained(root, itemPath) || isPrivate(privateRoots, itemPath))
        return null
      info = await stat(itemPath)
      if (info.isDirectory() && contained(itemPath, target)) return null
    } else if (item.isFile() || item.isDirectory()) {
      info = await lstat(itemPath)
    }
  } catch (error) {
    if (!['ENOENT', 'ENOTDIR', 'ELOOP', 'EACCES', 'EPERM'].includes(error.code)) throw error
    // A metadata lookup failure should not hide an ordinary file from the directory list.
    return item.isFile() ? { name: item.name, href: encodeURIComponent(item.name) } : null
  }
  if (!info.isDirectory() && !info.isFile()) return null
  const href = encodeURIComponent(item.name) + (info.isDirectory() ? '/' : '')
  const entry = { name: item.name, href, modified: info.mtime.toISOString() }
  if (info.isFile()) entry.size = info.size
  if (info.isFile() && /\.ts$/i.test(item.name))
    entry.transportStream = await isTsVideo(itemPath, info)
  if (info.isFile() && eligible && entry.transportStream !== false && supportsThumbnail(itemPath)) {
    entry.thumbnail = href + '?thumbnail=1'
  }
  return entry
}

async function readEntries(target, root, withThumbnails, privateRoots) {
  const items = await readdir(target, { withFileTypes: true })
  const entries = []
  // Bound stat concurrency when an album contains thousands of pictures.
  for (let offset = 0; offset < items.length; offset += 32) {
    const batch = items.slice(offset, offset + 32)
    const results = await Promise.all(
      batch.map((item) => readEntry(item, target, root, withThumbnails, privateRoots)),
    )
    entries.push(...results.filter(Boolean))
  }
  return entries
}

async function sendFile(request, response, target, root, shared, privateRoots) {
  const handle = await open(
    target,
    constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0),
  )
  try {
    const info = await handle.stat()
    const resolved = await realpath(target)
    const current = await stat(resolved)
    if (
      !info.isFile() ||
      !contained(root, resolved) ||
      isPrivate(privateRoots, resolved) ||
      current.dev !== info.dev ||
      current.ino !== info.ino
    ) {
      throw new HttpError(404, 'Not found')
    }
    const ext = path.extname(target).slice(1).toLowerCase()
    let type = Object.hasOwn(contentTypes, ext) ? contentTypes[ext] : 'application/octet-stream'
    if (shared) {
      response.setHeader('Content-Security-Policy', "sandbox; default-src 'none'")
      if (!/^(image\/(?!svg)|audio\/|video\/|text\/plain|application\/pdf)/.test(type)) {
        response.setHeader('Content-Disposition', 'attachment')
        type = 'application/octet-stream'
      }
    }
    response.setHeader('Accept-Ranges', 'bytes')
    let range
    if (request.headers.range !== undefined) {
      range = byteRange(request.headers.range, info.size)
      if (!range) {
        response.setHeader('Content-Range', 'bytes */' + info.size)
        throw new HttpError(416, 'Range not satisfiable')
      }
      response.setHeader(
        'Content-Range',
        'bytes ' + range.start + '-' + range.end + '/' + info.size,
      )
    }
    response.writeHead(range ? 206 : 200, {
      'Content-Type': type,
      'Content-Length': range ? range.end - range.start + 1 : info.size,
    })
    if (request.method === 'HEAD' || info.size === 0) response.end()
    else await pipeline(handle.createReadStream({ ...range, autoClose: false }), response)
  } finally {
    await handle.close()
  }
}

// A request can only name direct children of the authenticated directory.
// Re-resolve after reading so a moved link or revoked share cannot expose sizes.
async function sendDimensions(
  request,
  response,
  share,
  relative,
  privateRoots,
  getShares,
  getDimensions,
  archive,
) {
  const names = await readJson(request, 128 * 1024)
  if (!Array.isArray(names) || names.length > 48) throw new HttpError(400, 'Invalid batch')
  const paths = names.map((name) => {
    if (typeof name !== 'string' || !name || /[/?]/.test(name))
      throw new HttpError(400, 'Invalid filename')
    return [...relative, decodePath('/' + name).segments[0]]
  })
  async function resolve(parts) {
    if (archive) {
      const name = parts.at(-1)
      if (!childName(name) || !(archiveImage(name) || documentType(name))) return null
      return { file: archive.file, path: archive.path ? archive.path + '/' + name : name }
    }
    if (!supportsThumbnail(parts.at(-1))) return null
    try {
      const { target } = await resolveInside(share.path, parts, privateRoots)
      return supportsThumbnail(target) && (await stat(target)).isFile() ? target : null
    } catch {
      return null
    }
  }
  const controller = new AbortController()
  const abort = () => controller.abort()
  if (response.destroyed) return
  response.once('close', abort)
  try {
    const files = await Promise.all(paths.map(resolve))
    const sizes = await getDimensions(files, controller.signal)
    const result = await Promise.all(
      paths.map(async (parts, i) => {
        if (!files[i] || !sizes[i] || (!archive && (await resolve(parts)) !== files[i])) return null
        return { width: sizes[i].width, height: sizes[i].height }
      }),
    )
    if (archive) await archive.checkGrant()
    else if (!(await getShares()).some((item) => item.id === share.id && item.path === share.path))
      throw new HttpError(404, 'Not found')
    send(response, 200, JSON.stringify(result), 'application/json')
  } finally {
    response.off('close', abort)
  }
}

export async function startSharing({
  webRoot,
  getShares,
  getThumbnail,
  getDimensions,
  getCover,
  privateDirectories = [],
  accessKey,
  host = '0.0.0.0',
  port = 0,
}) {
  if (typeof accessKey !== 'string' || !accessKey)
    throw new Error('A sharing access key is required')
  const auth = sessions(accessKey)
  const appRoot = await realpath(webRoot)

  async function route(request, response) {
    response.setHeader('Cache-Control', 'no-store')
    response.setHeader('X-Content-Type-Options', 'nosniff')
    response.setHeader('Referrer-Policy', 'no-referrer')
    const { pathname, segments } = decodePath(request.url)
    if (pathname === '/api/session' && request.method === 'POST') {
      response.setHeader('Set-Cookie', auth.login(await readJson(request)))
      response.writeHead(204).end()
      return
    }
    const dimensions =
      request.method === 'POST' &&
      getDimensions &&
      segments[0] === 'files' &&
      segments.length >= 2 &&
      pathname.endsWith('/') &&
      request.url === pathname + '?dimensions=1'
    const details =
      request.method === 'POST' &&
      segments[0] === 'files' &&
      segments.length >= 2 &&
      pathname.endsWith('/') &&
      request.url === pathname + '?details=1'
    if (!dimensions && !details && request.method !== 'GET' && request.method !== 'HEAD')
      throw new HttpError(405, 'Method not allowed')
    if (pathname === '/view-runtime.json') {
      send(response, 200, JSON.stringify({ mode: 'hosted' }), 'application/json')
      return
    }
    const shared = segments[0] === 'files'
    if (shared && !auth.authorized(request.headers.cookie))
      throw new HttpError(401, 'Authentication required')
    const privateRoots = await Promise.all(
      privateDirectories.map((dir) => realLocation(path.resolve(dir))),
    )
    if (!shared) {
      if (!segments.length) segments.push('index.html')
      const { target, canonicalRoot } = await resolveInside(appRoot, segments, privateRoots)
      if (!(await stat(target)).isFile()) throw new HttpError(404, 'Not found')
      await sendFile(request, response, target, canonicalRoot, false, privateRoots)
      return
    }
    const thumbnail =
      new URLSearchParams(request.url.slice(pathname.length)).get('thumbnail') === '1'
    if (thumbnail && (!getThumbnail || segments.length < 3))
      throw new HttpError(404, 'Thumbnail unavailable')
    const shares = await getShares()
    if (segments.length === 1) {
      if (!pathname.endsWith('/')) {
        response.writeHead(308, { Location: pathname + '/' }).end()
        return
      }
      sendIndex(
        response,
        '/files/',
        (await visibleShares(shares, privateRoots)).map(({ name, id }) => ({
          name,
          href: encodeURIComponent(id) + '/',
        })),
      )
      return
    }
    const share = shares.find((item) => item.id === segments[1])
    if (!share) throw new HttpError(404, 'Not found')
    const sharePath = share.path
    const relative = segments.slice(2)
    const archive = await resolveArchiveLocation(relative, pathname.endsWith('/'), async (prefix) =>
      (await resolveInside(sharePath, prefix, privateRoots)).target,
    )
    if (archive) {
      if (details) throw new HttpError(404, 'Not found')
      const prefix = relative.slice(0, relative.length - (archive.path ? archive.path.split('/').length : 0))
      const checkGrant = async () => {
        if (
          !(await getShares()).some((item) => item.id === share.id && item.path === sharePath) ||
          (await resolveInside(sharePath, prefix, privateRoots)).target !== archive.file
        ) throw new HttpError(404, 'Not found')
      }
      if (dimensions) {
        return sendDimensions(request, response, share, relative, privateRoots, getShares,
          getDimensions, { ...archive, checkGrant })
      }
      const previewIndex = !archive.path && request.url === pathname + '?archive-index=1'
      if (pathname.endsWith('/') && !previewIndex) {
        if (request.url === pathname + '?cover=1') {
          const value = await archiveCover(archive, requestedCoverRules(request))
          await checkGrant()
          return send(response, 200, JSON.stringify({ ...value, original: !getThumbnail }), 'application/json')
        }
        const entries = await archiveEntries(archive, '', !!getThumbnail)
        await checkGrant()
        return sendIndex(response, [share.name, ...relative].join('/'), entries.map((entry) => ({
          ...entry, href: entry.url, thumbnail: entry.thumbnailUrl,
        })), !!getDimensions, true)
      }
      const controller = new AbortController()
      response.once('close', () => controller.abort())
      const source = new Request(new URL(request.url, 'http://localhost'), {
        method: request.method, signal: controller.signal,
        headers: request.headers.range ? { Range: request.headers.range } : {},
      })
      const thumbnailForMember = getThumbnail
        ? (file, signal, options) => getThumbnail(file, sharePath, signal, options)
        : undefined
      const result = await archiveResponse(archive, source, contentTypes, thumbnailForMember)
      await checkGrant()
      result.headers.delete('Access-Control-Allow-Origin')
      const type = result.headers.get('Content-Type')
      if (!previewIndex && !/^(image\/(?!svg)|audio\/|video\/|text\/plain|application\/pdf)/.test(type)) {
        result.headers.set('Content-Disposition', 'attachment')
        result.headers.set('Content-Type', 'application/octet-stream')
      }
      response.writeHead(result.status, Object.fromEntries(result.headers))
      if (result.body) await pipeline(result.body, response)
      else response.end()
      return
    }
    const { canonicalRoot, target } = await resolveInside(sharePath, relative, privateRoots)
    const info = await stat(target)
    const exclude = privateRoots.length ? (file) => isPrivate(privateRoots, file) : undefined
    async function sendDirectoryData(payload) {
      const current = await resolveInside(sharePath, relative, privateRoots)
      if (
        current.target !== target ||
        current.canonicalRoot !== canonicalRoot ||
        !(await getShares()).some((item) => item.id === segments[1] && item.path === sharePath)
      )
        throw new HttpError(404, 'Not found')
      send(response, 200, JSON.stringify(payload), 'application/json')
    }
    if (details) {
      if (!info.isDirectory()) throw new HttpError(404, 'Not found')
      const names = await readJson(request, 512 * 1024)
      if (!Array.isArray(names) || names.length > 256 || !names.every(childName))
        throw new HttpError(400, 'Invalid batch')
      const controller = new AbortController()
      response.once('close', () => controller.abort())
      return sendDirectoryData(
        await directoryDetails(target, names, { exclude, signal: controller.signal }),
      )
    }
    if (dimensions) {
      if (!info.isDirectory()) throw new HttpError(404, 'Not found')
      return sendDimensions(
        request,
        response,
        share,
        relative,
        privateRoots,
        getShares,
        getDimensions,
      )
    }
    if (info.isDirectory()) {
      if (thumbnail) throw new HttpError(404, 'Thumbnail unavailable')
      if (!pathname.endsWith('/')) {
        response.writeHead(308, { Location: pathname + '/' }).end()
        return
      }
      if (getCover && request.url === pathname + '?cover=1') {
        const controller = new AbortController()
        response.once('close', () => controller.abort())
        const value = await getCover(target, controller.signal, requestedCoverRules(request))
        if (!value) throw new HttpError(404, 'Folder unavailable')
        return sendDirectoryData(value)
      }
      if (request.headers['x-view-index'] === '1') {
        const names = await directoryIndex(target, {
          hosted: true,
          previews: !!getThumbnail,
          exclude,
        })
        if (names && names.length >= 192)
          return sendDirectoryData({ names, dimensions: !!getDimensions })
      }
      sendIndex(
        response,
        [share.name, ...segments.slice(2)].join('/'),
        await readEntries(target, canonicalRoot, Boolean(getThumbnail), privateRoots),
        Boolean(getDimensions),
      )
      return
    }
    if (!info.isFile() || pathname.endsWith('/')) throw new HttpError(404, 'Not found')
    if (thumbnail) {
      if (!supportsThumbnail(segments.at(-1)) || !supportsThumbnail(target))
        throw new HttpError(404, 'Thumbnail unavailable')
      const controller = new AbortController()
      if (response.destroyed) return
      const abort = () => controller.abort()
      response.once('close', abort)
      try {
        const image = await getThumbnail(
          target,
          canonicalRoot,
          controller.signal,
          thumbnailOptions(request.url, target),
        )
        if (!image) throw new HttpError(404, 'Thumbnail unavailable')
        const current = await resolveInside(sharePath, relative, privateRoots)
        if (current.target !== target || current.canonicalRoot !== canonicalRoot)
          throw new HttpError(404, 'Not found')
        // The share can disappear while the generator is queued or decoding.
        if (
          !(await getShares()).some((item) => item.id === segments[1] && item.path === sharePath)
        ) {
          throw new HttpError(404, 'Not found')
        }
        response.setHeader('Content-Security-Policy', "sandbox; default-src 'none'")
        for (const [key, value] of Object.entries(mediaHeaders(target, image)))
          response.setHeader(key, value)
        if (image.data.length) send(response, 200, image.data, image.mime)
        else response.writeHead(204).end()
      } finally {
        response.off('close', abort)
      }
      return
    }
    await sendFile(request, response, target, canonicalRoot, true, privateRoots)
  }

  const server = createServer((request, response) => {
    route(request, response).catch((error) => {
      if (response.destroyed || response.headersSent) return response.destroy()
      if (error instanceof HttpError) return send(response, error.status, error.message)
      if (['ENOENT', 'ENOTDIR', 'ELOOP', 'EACCES', 'EPERM'].includes(error.code))
        return send(response, 404, 'Not found')
      send(response, 500, 'Unable to read this resource')
    })
  })
  await new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(port, host, () => {
      server.off('error', reject)
      resolve()
    })
  })
  return {
    port: server.address().port,
    createPairingToken: auth.createPairingToken,
    stop: () =>
      new Promise((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()))
        server.closeAllConnections()
      }),
  }
}
