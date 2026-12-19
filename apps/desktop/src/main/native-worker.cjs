const { workerData, parentPort } = require('node:worker_threads')
const media = require(workerData.addon)
const version = media.version()
parentPort.postMessage({ ready: version })
const { openSync, closeSync, fstatSync, constants } = require('node:fs')

let descriptor
function release() {
  if (descriptor !== undefined) closeSync(descriptor)
  descriptor = undefined
}

let reset
function decode(operation, args) {
  clearTimeout(reset)
  if (operation === 'archiveRead') {
    const bytes = media.archiveRead(...args)
    reset = setTimeout(() => media.archiveReset(), 5000).unref()
    return { bytes }
  }
  if (reset) {
    media.archiveReset()
    reset = undefined
  }
  return media[operation](...args)
}

function run(operation, args) {
  if (operation === 'version') return { version, loaded: process.report.getReport().sharedObjects }
  if (process.platform !== 'linux') return decode(operation, args)
  const transient = operation === 'capture' || operation === 'archiveItems' || operation === 'archiveRead'
  // Linux's process boundary requires another open. Match the live grant's
  // file identity and revision before passing any bytes to the native worker.
  try {
    if (transient || operation === 'open') {
      const grant = args[0]
      descriptor = openSync(grant.file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
      const info = fstatSync(descriptor, { bigint: true })
      if (!info.isFile() || String(info.dev) !== grant.dev || String(info.ino) !== grant.ino ||
          String(info.size) !== grant.size || String(info.mtimeNs) !== grant.mtime ||
          String(info.ctimeNs) !== grant.ctime)
        throw new Error('媒体文件已变化。')
      args[0] = descriptor
    }
    return decode(operation, args)
  } catch (error) {
    if (operation === 'open') release()
    throw error
  } finally {
    if (transient || operation === 'close') release()
  }
}

parentPort.on('message', ({ id, operation, args }) => {
  try {
    // Only the main process can create this worker and select an operation.
    const data = run(operation, args)
    const transfer = data?.pixels ?? data?.bytes
    parentPort.postMessage({ id, data }, transfer ? [transfer] : [])
  } catch (error) {
    parentPort.postMessage({ id, error: error.message, code: error.code })
  }
})
