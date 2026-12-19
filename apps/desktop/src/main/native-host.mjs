import { dirname, join } from 'node:path'
import { localDecoder } from './native-media.mjs'
import { listen } from './native-pipe.mjs'

const addon = join(dirname(process.execPath), 'view-media.node')
const workers = new Map()
listen(async ({ key, operation, args }) => {
  let worker = workers.get(key)
  if (operation === 'stop') {
    workers.delete(key)
    await worker?.stop()
    return {}
  }
  const first = !worker
  if (first) {
    worker = localDecoder(addon)
    workers.set(key, worker)
  }
  const result = await worker.call(operation, ...args).catch((error) => {
    error.workerFailed = worker.failed
    throw error
  })
  const version = first ? worker.version : undefined
  // Large catalogs belong in the binary frame, never the small control header.
  if (operation === 'archiveItems') return { bytes: Buffer.from(JSON.stringify(result)), version }
  if (operation === 'archiveRead') return { bytes: result.bytes, version }
  if (!result?.pixels) return { data: result, version }
  const { pixels, ...data } = result
  return { data, bytes: pixels, version }
})
