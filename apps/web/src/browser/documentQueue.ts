import { documentType } from '../../../desktop/src/sharing/document-types.mjs'
import type { Entry } from '../sources/types'

// Browser-picked files and static listings have no desktop thumbnail service.
// Do not run one PDF worker for each tile in a large folder.
const visible = new Set<() => void>()
const nearby = new Set<() => void>()
let active = 0
function pump() {
  while (active < 2 && (visible.size || nearby.size)) {
    const queue = visible.size ? visible : nearby
    const start = queue.values().next().value!
    queue.delete(start)
    active++
    start()
  }
}

export function queueDocument(entry: Entry, foreground: boolean, signal: AbortSignal, rules?: string) {
  return new Promise<{ image: Blob | null; duration?: number }>((resolve, reject) => {
    const queue = foreground ? visible : nearby
    const cancel = () => {
      queue.delete(start)
      reject(signal.reason)
    }
    async function start() {
      signal.removeEventListener('abort', cancel)
      try {
        const { documentThumbnail } = await import('../thumbnails/documentThumbnail')
        const type = documentType(entry.name)
        const abort = AbortSignal.any([signal, AbortSignal.timeout(15_000)])
        const image = type && await documentThumbnail({ ...entry, isolated: true }, type, 320, abort, rules)
        resolve({ image: image ?? null })
      } catch (error) {
        reject(error)
      } finally {
        active--
        pump()
      }
    }
    signal.throwIfAborted()
    signal.addEventListener('abort', cancel, { once: true })
    queue.add(start)
    pump()
  })
}
