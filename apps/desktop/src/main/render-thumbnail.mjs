import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { launch } from './native-pipe.mjs'

// Keep libvips out of Linux Electron's GLib namespace. Reuse the process while
// browsing an album, including header reads and video thumbnail encoding.
let helper
async function run(operation, input, settings) {
  if (process.platform !== 'linux' || !process.versions.electron)
    return (await import('./thumbnail-codec.mjs'))[operation](input, settings)
  if (!helper || helper.failed) {
    const packaged = join(process.resourcesPath, 'app', 'src', 'main') === dirname(fileURLToPath(import.meta.url))
    const media = packaged
      ? join(process.resourcesPath, 'media')
      : fileURLToPath(new URL('../../../../dist/native/linux-' + process.arch + '/media/', import.meta.url))
    helper = launch(join(media, 'view-helper'), './thumbnail-worker.mjs', 30_000)
  }
  const message = { operation, settings }
  let bytes
  if (operation === 'encodeVideoFrame' || operation === 'encodeDocument') {
    const { pixels, ...frame } = input
    message.frame = frame
    bytes = pixels
  } else if (typeof input === 'string') message.filename = input
  else bytes = input
  const result = await helper.call(message, bytes)
  // Tracks without embedded artwork still have a cacheable metadata record.
  return result.data?.mime ? { ...result.data, data: result.bytes ?? Buffer.alloc(0) } : result.data
}

export const readImageDimensions = (...args) => run('readImageDimensions', ...args)
export const renderThumbnail = (...args) => run('renderThumbnail', ...args)
export const encodeThumbnail = (...args) => run('encodeThumbnail', ...args)
export const encodeVideoFrame = (...args) => run('encodeVideoFrame', ...args)
export const encodeDocument = (...args) => run('encodeDocument', ...args)
