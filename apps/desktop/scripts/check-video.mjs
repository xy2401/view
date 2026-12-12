// Run with Electron after building web/dist. No visible window or real profile.
import assert from 'node:assert/strict'
import { mkdtempSync } from 'node:fs'
import { copyFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { app, net, protocol } from 'electron'
import sharp from 'sharp'
import { createVideoDecoder } from '../src/main/video-decoder.mjs'
import { createAssetHandler, fileResponse } from '../src/main/protocols.mjs'
import { openLibrary } from '../src/main/library.mjs'
import { encodeThumbnail } from '../src/main/render-thumbnail.mjs'
import { createThumbnailCache } from '../src/main/thumbnail-cache.mjs'

const dir = mkdtempSync(path.join(tmpdir(), 'view-video-'))
app.setPath('userData', dir)
protocol.registerSchemesAsPrivileged(
  ['view-app', 'view-file'].map((scheme) => ({
    scheme,
    privileges: {
      standard: true,
      secure: true,
      supportFetchAPI: true,
      corsEnabled: true,
      stream: true,
    },
  })),
)
const web = fileURLToPath(new URL('../../web/dist/', import.meta.url))
const decoder = createVideoDecoder()
let renders = 0
let cache
app
  .whenReady()
  .then(async () => {
    const library = await openLibrary(path.join(dir, 'locations.json'))
    const clip = path.join(dir, '示例 #1.webm')
    await copyFile(new URL('../../../tests/browser/fixtures/seek.webm', import.meta.url), clip)
    const { file } = await library.openFile(clip)
    assert.equal(file.thumbnailUrl, file.url + '?thumbnail=1')
    cache = createThumbnailCache({
      directory: path.join(dir, 'thumbs'),
      generate: async (filename, settings) => {
        renders++
        const buffer = await decoder.capture(library.fileUrl(filename), settings.size)
        return buffer && encodeThumbnail(buffer, settings)
      },
    })
    protocol.handle('view-app', createAssetHandler(web, net))
    protocol.handle('view-file', (request) =>
      fileResponse(request, library, (filename, signal) =>
        cache.get(library.thumbnailRoot(filename), filename, signal),
      ),
    )
    const response = await net.fetch(file.thumbnailUrl)
    assert.equal(response.status, 200)
    assert.equal(response.headers.get('content-type'), 'image/avif')
    const data = Buffer.from(await response.arrayBuffer())
    const { width, height } = await sharp(data).metadata()
    assert.deepEqual([width, height], [48, 32])
    assert.deepEqual(Buffer.from(await (await net.fetch(file.thumbnailUrl)).arrayBuffer()), data)
    assert.equal(renders, 1)
    console.log('Verified Electron video capture, AVIF conversion and cache reuse.')
  })
  .then(
    () => finish(0),
    (error) => {
      console.error(error)
      finish(1)
    },
  )

async function finish(code) {
  decoder.close()
  cache?.close()
  // Chromium may still own files in the temporary profile on Windows.
  await rm(dir, { recursive: true, force: true }).catch(() => {})
  app.exit(code)
}
