import { Worker } from 'node:worker_threads'

// A standalone share (or a development build without the media addon) uses
// the same seekable WASM decoder as the web app. Pass only a validated fd.
async function wasmJob(reader, item, signal) {
  return reader.withHandle(async ({ fd }) => {
    const worker = new Worker(new URL('./archive-worker.mjs', import.meta.url), {
      workerData: { fd, size: reader.size, item }, execArgv: [],
    })
    const timeout = AbortSignal.timeout(30000)
    const stop = signal ? AbortSignal.any([signal, timeout]) : timeout
    const cancel = () => { void worker.terminate() }
    try {
      stop.addEventListener('abort', cancel, { once: true })
      stop.throwIfAborted()
      return await new Promise((resolve, reject) => {
        worker.once('error', reject)
        worker.once('exit', () => reject(stop.reason ?? new Error('压缩包读取失败')))
        worker.once('message', (result) => resolve(item ? Buffer.from(result.buffer) : result))
      })
    } finally {
      stop.removeEventListener('abort', cancel)
      await worker.terminate()
    }
  }, signal)
}

export const wasmBackend = {
  archiveIndex: (reader) => wasmJob(reader),
  archiveRead: wasmJob,
}

// Serialize work on one volume to preserve the decoder's position in solid
// blocks. Cap simultaneous volumes, including requests from LAN clients.
const archiveQueue = []
const activeArchives = new Set()
function schedule() {
  while (activeArchives.size < 3) {
    const index = archiveQueue.findIndex((job) => !activeArchives.has(job.id))
    if (index < 0) break
    const [job] = archiveQueue.splice(index, 1)
    job.signal?.removeEventListener('abort', job.cancel)
    activeArchives.add(job.id)
    Promise.resolve().then(job.run).then(job.resolve, job.reject).finally(() => {
      activeArchives.delete(job.id)
      schedule()
    })
  }
}
export function archiveJob(id, run, signal) {
  return new Promise((resolve, reject) => {
    signal?.throwIfAborted()
    const job = { id, run, resolve, reject, signal }
    job.cancel = () => {
      const index = archiveQueue.indexOf(job)
      if (index >= 0) archiveQueue.splice(index, 1)
      reject(signal.reason)
    }
    signal?.addEventListener('abort', job.cancel, { once: true })
    archiveQueue.push(job)
    schedule()
  })
}
