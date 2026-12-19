import { WebContentsView, net, session } from 'electron'
import { randomUUID } from 'node:crypto'
import { constants } from 'node:fs'
import { open, realpath, stat } from 'node:fs/promises'
import { byteRange } from '../sharing/byte-range.mjs'
import { documentType } from '../sharing/document-types.mjs'
import { archiveDocument } from '../sharing/archive-folder.mjs'
import { createAssetHandler } from './protocols.mjs'

const MiB = 1024 * 1024
const origin = 'view-app://app'
const page = origin + '/thumbnail.html'

async function openSource(filename, member, signal) {
  if (member) return archiveDocument({ file: filename, path: member }, signal)
  const handle = await open(filename,
    constants.O_RDONLY | (constants.O_NOFOLLOW || 0) | (constants.O_NONBLOCK || 0))
  try {
    const info = await handle.stat()
    const current = await stat(filename)
    if (!info.isFile() || !info.size || info.dev !== current.dev || info.ino !== current.ino ||
        await realpath(filename) !== filename) throw new Error('文档已变化')
    return {
      size: info.size,
      read: async (offset, length) => {
        const bytes = Buffer.allocUnsafe(length)
        const result = await handle.read(bytes, 0, length, offset)
        if (result.bytesRead !== length) throw new Error('文档不完整')
        return bytes
      },
      close: () => handle.close(),
    }
  } catch (error) {
    await handle.close()
    throw error
  }
}

// A separate sandbox can also render for a LAN client or a cache build when
// there is no active file preview. It has no preload, library grants or network.
export function createDocumentThumbnails(webRoot) {
  const inputs = new Map()
  let isolated, view, ready, idle
  const assets = createAssetHandler(webRoot, net)
  async function handle(request) {
    const url = new URL(request.url)
    if (request.method !== 'GET' || url.host !== 'app') return new Response(null, { status: 404 })
    if (request.url === page || url.pathname.startsWith('/assets/')) return assets(request)
    const job = inputs.get(request.url)
    if (!job || job.signal.aborted) return new Response(null, { status: 404 })
    const { source } = job
    const range = byteRange(request.headers.get('Range') ?? '', source.size)
    const length = range ? range.end - range.start + 1 : 0
    if (!range || length > 16 * MiB || --job.requests < 0 || (job.remaining -= length) < 0)
      return new Response(null, { status: 416 })
    try {
      const bytes = await source.read(range.start, length)
      if (job.signal.aborted || inputs.get(request.url) !== job) return new Response(null, { status: 410 })
      return new Response(bytes, { status: 206, headers: {
        'Content-Type': 'application/octet-stream',
        'Content-Length': String(length),
        'Content-Range': 'bytes ' + range.start + '-' + range.end + '/' + source.size,
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
      } })
    } catch {
      return new Response(null, { status: 404 })
    }
  }

  function release() {
    clearTimeout(idle)
    const old = view
    ready = view = undefined
    if (old && !old.webContents.isDestroyed()) old.webContents.close()
  }
  function renderer() {
    clearTimeout(idle)
    if (!isolated) {
      isolated = session.fromPartition('document-thumbnails', { cache: false })
      isolated.protocol.handle('view-app', handle)
      isolated.setPermissionRequestHandler((_contents, _permission, callback) => callback(false))
      isolated.setPermissionCheckHandler(() => false)
      isolated.webRequest.onBeforeRequest(({ url }, callback) => {
        callback({ cancel: !url.startsWith(origin + '/') && !/^(blob:|data:)/.test(url) })
      })
    }
    if (!view || view.webContents.isDestroyed()) {
      view = new WebContentsView({ webPreferences: {
        session: isolated, sandbox: true, contextIsolation: true, nodeIntegration: false,
        backgroundThrottling: false, webviewTag: false,
      } })
      const contents = view.webContents
      contents.setWindowOpenHandler(() => ({ action: 'deny' }))
      contents.on('will-navigate', (event) => event.preventDefault())
      contents.once('render-process-gone', () => {
        if (view?.webContents === contents) release()
      })
      ready = contents.loadURL(page).then(() => contents)
      ready.catch(() => { if (view?.webContents === contents) release() })
    }
    return ready
  }

  async function render(filename, settings, member, signal) {
    const type = documentType(member ?? filename)
    if (!type) return null
    signal.throwIfAborted()
    const source = await openSource(filename, member, signal)
    const url = origin + '/input/' + randomUUID()
    let timer, contents
    const cancel = () => {
      if (contents && !contents.isDestroyed())
        void contents.executeJavaScript('window.cancelThumbnail(' + JSON.stringify(url) + ')').catch(() => {})
    }
    try {
      signal.throwIfAborted()
      inputs.set(url, { source, signal, remaining: 32 * MiB, requests: 512 })
      signal.addEventListener('abort', cancel, { once: true })
      const work = async () => {
        contents = await renderer()
        signal.throwIfAborted()
        // Only the opaque, short-lived range URL and bounded scalar values cross
        // into the renderer. Neither a local path nor file contents become code.
        const args = JSON.stringify({ url, type, size: source.size, edge: settings.size, rules: settings.coverRules })
        return contents.executeJavaScript('window.renderThumbnail(' + args + ')')
      }
      const result = await Promise.race([work(), new Promise((_, reject) => {
        timer = setTimeout(() => {
          if (!contents || view?.webContents === contents) release()
          reject(new Error('文档缩略图超时'))
        }, 20_000)
      })])
      signal.throwIfAborted()
      if (result === null) return null
      const { width, height, pixels } = result
      if (![width, height].every((n) => Number.isInteger(n) && n > 0 && n <= settings.size) ||
          !(pixels instanceof Uint8Array) || pixels.length !== width * height * 4)
        throw new Error('缩略图数据无效')
      return { width, height, pixels: Buffer.from(pixels.buffer, pixels.byteOffset, pixels.byteLength) }
    } finally {
      clearTimeout(timer)
      inputs.delete(url)
      signal.removeEventListener('abort', cancel)
      if (!inputs.size) idle = setTimeout(release, 45_000).unref()
      await source.close?.()
    }
  }
  return { render, close: release }
}
