import SevenZip from '7z-wasm'
import wasmUrl from '7z-wasm/7zz.wasm?url'
import { sevenZip, type StreamItem } from '../../../desktop/src/sharing/seven-zip.mjs'
import { MiB, readRange } from '../sources/boundedFile'
import type { Entry } from '../sources/types'

type Job = { entry: Entry; file?: File; item?: StreamItem }
// FileReaderSync exists only in workers. Keep the window and worker DOM types separate.
declare const FileReaderSync: new () => { readAsArrayBuffer(blob: Blob): ArrayBuffer }

const create = () => SevenZip({ locateFile: () => wasmUrl, stdin: () => -1, printErr() {} })

async function run({ entry, file, item }: Job) {
  if (file) {
    const reader = new FileReaderSync()
    return sevenZip(create, file.size, (buffer, offset, length, position) => {
      const data = reader.readAsArrayBuffer(file.slice(position, position + length))
      buffer.set(new Uint8Array(data), offset)
      return data.byteLength
    }, item)
  }

  // An external HTTP server provides no catalog. A synchronous decoder can't
  // await fetch. Replay on a missing range, keeping a bounded set of verified
  // 206 responses for this operation only. Never issue an unbounded request.
  const signal = AbortSignal.timeout(30000)
  const size = entry.size || (await readRange(entry, 0, 1, signal)).total
  const chunks = new Map<number, Uint8Array>()
  const block = 65536
  let budget = (item ? 80 : 16) * MiB
  const missing = new Error('需要读取下一个分段')
  let needed = 0
  function read(buffer: Uint8Array, offset: number, length: number, position: number) {
    let count = 0
    while (count < length) {
      const start = Math.floor((position + count) / block) * block
      const bytes = chunks.get(start)
      if (!bytes) {
        needed = start
        throw missing
      }
      const from = position + count - start
      const n = Math.min(length - count, bytes.length - from)
      if (n <= 0) throw new Error('压缩包内容不完整')
      buffer.set(bytes.subarray(from, from + n), offset + count)
      count += n
    }
    return count
  }
  for (let retries = 0; retries < 128; retries++) {
    try {
      return await sevenZip(create, size, read, item)
    } catch (error) {
      if (error !== missing) throw error
      const length = Math.min(size - needed, chunks.has(needed - block) ? 2 * MiB : block)
      if (length <= 0 || (budget -= length) < 0) break
      const { bytes } = await readRange(entry, needed, length, signal, size)
      for (let i = 0; i < bytes.length; i += block) chunks.set(needed + i, bytes.subarray(i, i + block))
    }
  }
  throw new Error('分段读取超出上限，请使用本地文件或 View 共享。')
}

self.onmessage = ({ data }: MessageEvent<Job>) => {
  void run(data).then((result) => {
    self.postMessage({ result }, { transfer: result instanceof Uint8Array ? [result.buffer] : [] })
  }).catch((error) => self.postMessage({ error: error.message || '无法读取压缩包' }))
}
