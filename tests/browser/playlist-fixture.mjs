import { readFile } from 'node:fs/promises'
import { fixturePath } from '../paths.mjs'

export async function playlistFixture() {
  const files = new Map()
  for (const [name, type] of [
    ['main.m3u8', 'application/vnd.apple.mpegurl'],
    ['sub/video.m3u8', 'application/vnd.apple.mpegurl'],
    ['sub/片段 1.ts', 'video/mp2t'],
    ['video.mov', 'video/quicktime'],
  ]) {
    files.set(name, [await readFile(fixturePath('media', name)), type])
  }
  const requests = []
  function serve(req, res) {
    const { pathname, search } = new URL(req.url, 'http://localhost')
    const path = decodeURIComponent(pathname.slice(1))
    requests.push([path, search, req.headers.range])
    if (!files.has(path)) return res.writeHead(404).end()
    const [data, type] = files.get(path)
    res.setHeader('Content-Type', type)
    res.setHeader('Accept-Ranges', 'bytes')
    const range = /^bytes=(\d+)-(\d*)$/.exec(req.headers.range)
    if (range) {
      const start = Number(range[1])
      const end = range[2] ? Math.min(Number(range[2]), data.length - 1) : data.length - 1
      res.setHeader('Content-Range', 'bytes ' + start + '-' + end + '/' + data.length)
      return res.writeHead(206, { 'Content-Length': end - start + 1 }).end(data.subarray(start, end + 1))
    }
    res.end(data)
  }
  return { serve, requests }
}
