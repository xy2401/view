import { MiB, readRange } from '../sources/boundedFile'
import type { Entry } from '../sources/types'

// Limit peak RGBA and WASM memory even if many tiles arrive in the same batch.
let previous = Promise.resolve()
export function heifCover(entry: Entry, edge: number, signal: AbortSignal) {
  const job = previous.then(() => decode(entry, edge, signal))
  previous = job.then(() => {}, () => {})
  return job
}

async function decode(entry: Entry, edge: number, signal: AbortSignal) {
  signal.throwIfAborted()
  const size = entry.size ?? (await readRange(entry, 0, 12, signal)).total
  if (size < 12 || size > 32 * MiB) return null
  const first = await readRange(entry, 0, Math.min(size, 16 * MiB), signal, size)
  if (new DataView(first.bytes.buffer).getUint32(4) !== 0x66747970) return null
  let bytes = first.bytes
  if (size > bytes.length) {
    const tail = await readRange(entry, bytes.length, size - bytes.length, signal, size)
    bytes = new Uint8Array(size)
    bytes.set(first.bytes)
    bytes.set(tail.bytes, first.bytes.length)
  }
  signal.throwIfAborted()
  // Terminating this worker also releases the decoder heap on cancellation.
  const worker = new Worker(new URL('./heif.worker.ts', import.meta.url), { type: 'module' })
  const abort = AbortSignal.any([signal, AbortSignal.timeout(12_000)])
  const image = await new Promise<ImageData | null>((resolve, reject) => {
    abort.addEventListener('abort', () => reject(abort.reason), { once: true })
    worker.onerror = () => reject(new Error('无法解码 HEIF 照片'))
    worker.onmessage = (event) => resolve(event.data)
    worker.postMessage({ bytes, edge }, [bytes.buffer])
  }).finally(() => worker.terminate())
  if (!image) return null
  const canvas = document.createElement('canvas')
  canvas.width = image.width
  canvas.height = image.height
  canvas.getContext('2d')!.putImageData(image, 0, 0)
  return canvas
}
