import { readFile, readdir } from 'node:fs/promises'
import { createServer } from 'node:http'
import { extname, sep } from 'node:path'

const web = new URL('../../apps/web/dist/', import.meta.url)
export async function listen(t, handler) {
  const server = createServer(handler)
  await new Promise((resolve, reject) =>
    server.once('error', reject).listen(0, '127.0.0.1', resolve),
  )
  t.after(
    () =>
      new Promise((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()))
        server.closeAllConnections()
      }),
  )
  return 'http://127.0.0.1:' + server.address().port
}

export async function serveStatic(t, requests) {
  const files = new Set(
    (await readdir(web, { recursive: true })).map((name) => name.replaceAll(sep, '/')),
  )
  const types = {
    '.html': 'text/html',
    '.js': 'text/javascript',
    '.mjs': 'text/javascript',
    '.json': 'application/json',
    '.css': 'text/css',
    '.wasm': 'application/wasm',
    '.woff': 'font/woff',
  }
  return listen(t, async (req, res) => {
    requests.push({ url: req.url, auth: req.headers.authorization })
    const pathname = new URL(req.url, 'http://localhost').pathname
    if (!pathname.startsWith('/view/')) return res.writeHead(404).end()
    const name = pathname.slice('/view/'.length) || 'index.html'
    if (!files.has(name)) return res.writeHead(404).end()
    const body = await readFile(new URL(name, web))
    res
      .writeHead(200, { 'Content-Type': types[extname(name)] ?? 'application/octet-stream' })
      .end(body)
  })
}
