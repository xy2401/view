import { proxy, wrap } from 'comlink'
import workerUrl from 'libarchive.js/dist/worker-bundle.js?url'
import {
  safePath,
  encrypted,
  maxEntries,
  maxMember,
  tooMany,
  tooLarge,
  type Package,
} from './packages'

interface RecordInfo {
  type: string
  path: string
  size: number
}
interface Reader {
  open(file: File, ready: () => void): void
  hasEncryptedData(): boolean
  listFiles(): RecordInfo[]
  extractSingleFile(path: string): { fileData: ArrayBuffer }
}

// Read the worker's flat records directly. Never create object properties from untrusted paths.
export async function openNative(file: File, signal: AbortSignal): Promise<Package> {
  signal.throwIfAborted()
  const worker = new Worker(workerUrl, { type: 'module' })
  const Client = wrap<new (ready: () => void) => Reader>(worker)
  let stopped = false
  const close = () => {
    stopped = true
    worker.terminate()
    signal.removeEventListener('abort', close)
  }
  signal.addEventListener('abort', close, { once: true })
  function run<T>(task: Promise<T>, abort: AbortSignal = signal): Promise<T> {
    if (stopped || abort.aborted) return Promise.reject(new Error('读取已取消'))
    let cleanup: () => void
    return new Promise<T>((resolve, reject) => {
      const stop = () => reject(new Error('读取已取消'))
      const fail = () => {
        close()
        reject(new Error('压缩包读取失败或超时'))
      }
      const timer = window.setTimeout(fail, 30000)
      abort.addEventListener('abort', stop, { once: true })
      worker.addEventListener('error', fail, { once: true })
      task.then(resolve, reject)
      cleanup = () => {
        clearTimeout(timer)
        worker.removeEventListener('error', fail)
        abort.removeEventListener('abort', stop)
      }
    }).finally(() => cleanup())
  }
  try {
    let ready!: () => void
    const started = new Promise<void>((resolve) => {
      ready = resolve
    })
    const reader = await run(new Client(proxy(ready)))
    await run(started)
    await run(
      new Promise<void>((resolve, reject) => {
        void reader.open(file, proxy(resolve)).catch(reject)
      }),
    )
    if (await run(reader.hasEncryptedData())) throw new Error(encrypted)
    const records = await run(reader.listFiles())
    if (records.length > maxEntries) throw new Error(tooMany)
    const result: Package = { items: [], close }
    const seen = new Set<string>()
    for (const row of records) {
      const path = safePath(row.path)
      if (!path || seen.has(path) || !['DIR', 'DIRECTORY', 'FILE'].includes(row.type)) continue
      seen.add(path)
      result.items.push({
        path,
        directory: row.type !== 'FILE',
        size: row.size,
        async read(abort, limit = maxMember) {
          if (!Number.isSafeInteger(row.size) || row.size < 0 || row.size > limit)
            throw new Error(tooLarge)
          const data = await run(reader.extractSingleFile(row.path), abort)
          if (!data || data.fileData.byteLength > limit) throw new Error(tooLarge)
          return new Blob([data.fileData])
        },
      })
    }
    return result
  } catch (error) {
    close()
    throw error
  }
}
