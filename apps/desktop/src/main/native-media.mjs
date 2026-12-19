import { randomUUID } from 'node:crypto'
import { constants, existsSync } from 'node:fs'
import { open, realpath, stat } from 'node:fs/promises'
import { createRequire } from 'node:module'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { Worker } from 'node:worker_threads'
import { launch } from './native-pipe.mjs'
import { isAudio, isVideo } from '../sharing/thumbnail-types.mjs'
import { zipMediaRange } from '../sharing/archive-folder.mjs'

const development = fileURLToPath(new URL('../../../../dist/native/', import.meta.url))
export const runtimePath = (packaged) => path.join(packaged
  ? process.resourcesPath
  : path.join(development, process.platform + '-' + process.arch), 'media', 'view-media.node')

function descriptor(file, info, fd) {
  return process.platform === 'linux'
    ? { file, dev: String(info.dev), ino: String(info.ino), size: String(info.size), mtime: String(info.mtimeNs), ctime: String(info.ctimeNs) }
    : fd
}

async function source(file, member) {
  const handle = await open(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0))
  try {
    const info = await handle.stat({ bigint: true })
    const name = await realpath(file)
    const current = await stat(name, { bigint: true })
    if (!info.isFile() || !info.size || info.size > BigInt(Number.MAX_SAFE_INTEGER) ||
        file !== name || current.dev !== info.dev || current.ino !== info.ino)
      throw new Error('媒体文件已变化。')
    const range = member
      ? await zipMediaRange({ file, path: member }, info)
      : { offset: 0, length: Number(info.size) }
    const grant = descriptor(file, info, handle.fd)
    return { handle, args: [grant, range.offset, range.length] }
  } catch (error) {
    await handle.close()
    throw error
  }
}

// Require the tiny CRT initializer once in the main thread, before any worker
// can load FFmpeg's imports. It does not depend on the media libraries.
const require = createRequire(import.meta.url)
function prepare(addon) {
  if (process.platform === 'win32') require(path.join(path.dirname(addon), 'view-media-init.node'))
}

// The parent retains its file handle until the worker releases its decoder.
export function localDecoder(addon, report = () => {}) {
  prepare(addon)
  const worker = new Worker(new URL('./native-worker.cjs', import.meta.url), {
    workerData: { addon },
    // Renderers cannot supply command-line flags or a module path.
    execArgv: [],
  })
  let sequence = 0
  const pending = new Map()
  let failure, stopping, version
  function fail(error) {
    if (failure) return
    if (!stopping) report('worker-error', { code: error.code })
    failure = error
    for (const { reject } of pending.values()) reject(error)
    pending.clear()
  }
  worker.on('error', fail)
  worker.on('exit', (code) => fail(Object.assign(new Error('媒体工作线程已关闭。'), { code })))
  worker.on('message', ({ id, data, error, code, ready }) => {
    if (ready) {
      version = ready
      return report('worker-ready', { version })
    }
    const call = pending.get(id)
    pending.delete(id)
    if (error) call?.reject(Object.assign(new Error(error), { code }))
    else call?.resolve(data)
  })
  return {
    get failed() { return !!failure },
    get version() { return version },
    async call(operation, ...args) {
      if (failure) throw failure
      const id = ++sequence
      return new Promise((resolve, reject) => {
        pending.set(id, { resolve, reject })
        worker.postMessage({ id, operation, args })
      })
    },
    stop: () => stopping ??= worker.terminate(),
  }
}

// A standalone Linux host avoids ELF symbol collisions with Chromium's FFmpeg
// and lets GPU drivers and thread-local destructors use the normal system loader.
function remoteDecoder(host, key, report) {
  let failed = false
  return {
    get failed() { return host.failed || failed },
    async call(operation, ...args) {
      const { data, bytes, version } = await host.call({ key, operation, args }).catch((error) => {
        if (error.workerFailed && !failed) {
          failed = true
          report('worker-error', { code: error.code })
        }
        throw error
      })
      if (version) report('worker-ready', { version })
      if (operation === 'archiveItems') return JSON.parse(bytes.toString('utf8'))
      if (operation === 'archiveRead') return { bytes: bytes ?? Buffer.alloc(0) }
      if (bytes) {
        data.pixels = bytes.byteLength === bytes.buffer.byteLength
          ? bytes.buffer
          : bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength)
      }
      return data
    },
    async stop() {
      if (!host.failed) await host.call({ key, operation: 'stop' }).catch(() => {})
    },
  }
}

export function createMediaService(addon, { silent = false, report = () => {} } = {}) {
  const idle = new Map()
  const sessions = new Map()
  let host, version
  let closing = false
  let epoch = 0
  let opening = 0
  let created = 0, reused = 0, captured = 0
  let enabled = existsSync(addon)
  if (enabled) {
    try {
      prepare(addon)
      report('media-ready')
    } catch (error) {
      enabled = false
      report('media-init-error', { code: error.code })
    }
  } else report('media-missing')

  function onWorker(event, data) {
    if (event === 'worker-ready') version = data.version
    report(event, data)
  }
  function acquire(catalogId) {
    if (!enabled || closing) throw new Error('原生媒体组件不可用。')
    const preferred = catalogId && [...idle.keys()].find((worker) => worker.catalogId === catalogId)
    for (const [worker, timer] of preferred ? [[preferred, idle.get(preferred)]] : idle) {
      clearTimeout(timer)
      idle.delete(worker)
      if (worker.failed) {
        void worker.stop()
        continue
      }
      ++reused
      worker.catalogId = undefined
      return worker
    }
    ++created
    report('worker-start')
    if (process.platform !== 'linux') return localDecoder(addon, onWorker)
    if (!host || host.failed) {
      host = launch(path.join(path.dirname(addon), 'view-helper'), './native-host.mjs', 0,
        (code) => report('host-error', { code }))
    }
    return remoteDecoder(host, randomUUID(), onWorker)
  }

  // A player must close its demuxer before a worker can serve another file.
  // Only the threads expire. Windows keeps the native DLL graph loaded.
  async function release(worker, discard = false) {
    if (discard || closing || worker.failed || idle.size >= 4) {
      await worker.stop()
      report('worker-stop')
      return
    }
    idle.set(worker, setTimeout(() => {
      idle.delete(worker)
      void worker.stop()
      report('worker-stop')
    }, 30_000).unref())
  }

  async function close(id) {
    const session = sessions.get(id)
    if (!session) return
    sessions.delete(id)
    const { worker, handle, detail } = session
    let clean = false
    try {
      await worker.call('close')
      clean = true
      report('play-close', detail)
    } catch (error) {
      report('play-error', { ...detail, code: error.code })
      throw error
    } finally {
      try { await release(worker, !clean) } finally { await handle.close() }
    }
  }
  async function reset() {
    ++epoch
    await Promise.allSettled(Array.from(sessions.keys(), close))
  }

  return {
    enabled,
    status: () => ({ enabled, version, created, reused, captured, active: sessions.size, idle: idle.size }),
    async inspect() {
      const worker = acquire()
      try {
        const info = await worker.call('version')
        version = info.version
        return info
      } finally {
        await release(worker)
      }
    },
    archiveIndex(reader, signal) {
      return reader.withHandle(async (handle) => {
        const grant = descriptor(reader.file, reader.info, handle.fd)
        const worker = acquire()
        try {
          return await worker.call('archiveItems', grant, 0, reader.size)
        } finally {
          await release(worker)
        }
      }, signal)
    },
    archiveRead(reader, item, signal) {
      return reader.withHandle(async (handle) => {
        const grant = descriptor(reader.file, reader.info, handle.fd)
        const worker = acquire(reader.id)
        try {
          const { bytes } = await worker.call('archiveRead', grant, 0, reader.size, reader.id,
            item.ordinal, item.uncompressedSize)
          worker.catalogId = reader.id
          return Buffer.from(bytes)
        } finally {
          await release(worker)
        }
      }, signal)
    },
    async capture(filename, member, edge) {
      if (!enabled || closing) throw new Error('原生媒体组件不可用。')
      let file, worker
      const origin = member ? 'archive' : 'local'
      try {
        file = await source(filename, member)
        worker = acquire()
        const frame = await worker.call('capture', ...file.args, edge)
        ++captured
        // Bound log volume while preparing large folders.
        if (captured === 1 || captured % 100 === 0) report('capture', { origin, count: captured })
        return frame
      } catch (error) {
        report('capture-error', { origin, code: error.code })
        throw error
      } finally {
        try { if (worker) await release(worker) } finally { await file?.handle.close() }
      }
    },

    async open(library, url, muted, hover = false, hardware = true) {
      if (!enabled || closing || opening + sessions.size >= 6 ||
          typeof url !== 'string' || !url.startsWith('view-file://') || new URL(url).search ||
          typeof muted !== 'boolean' || typeof hover !== 'boolean' || typeof hardware !== 'boolean')
        throw new Error('媒体请求无效。')
      const generation = epoch
      ++opening
      let file, worker
      const detail = {}
      try {
        const archive = await library.archiveLocation(url)
        const filename = archive?.file ?? await library.resolveUrl(url)
        const name = archive?.path ?? filename
        const audio = isAudio(name)
        if (!audio && !isVideo(name)) throw new Error('原生播放器不支持此文件。')
        detail.kind = audio ? 'audio' : hover ? 'hover' : 'video'
        detail.origin = archive ? 'archive' : 'local'
        report('play-open', detail)
        file = await source(filename, archive?.path)
        if (filename !== (archive ? (await library.archiveLocation(url))?.file : await library.resolveUrl(url)))
          throw new Error('媒体授权已变化。')
        worker = acquire()
        await worker.call('open', ...file.args, +audio, +(muted || hover), +(silent || hover), +(hardware && !silent && !hover && !audio))
        if (generation !== epoch) throw new Error('页面已关闭。')
        const id = randomUUID()
        sessions.set(id, { worker, handle: file.handle, hover, detail, reading: false })
        return id
      } catch (error) {
        if (generation === epoch) report('play-error', { ...detail, code: error.code })
        try { if (worker) await release(worker, true) } finally { await file?.handle.close() }
        throw error
      } finally {
        --opening
      }
    },

    async poll(id, w, h) {
      const session = sessions.get(id)
      if (!session || session.reading || ![w, h].every((n) => Number.isInteger(n) && n >= 0 && n <= 4096))
        throw new Error('无效的画面请求。')
      session.reading = true
      try {
        const edge = session.hover ? 480 : 4096
        return await session.worker.call('poll', Math.min(w, edge), Math.min(h, edge))
      } catch (error) {
        if (sessions.has(id)) report('play-error', { ...session.detail, code: error.code })
        throw error
      } finally {
        session.reading = false
      }
    },

    async control(id, key, value) {
      const session = sessions.get(id)
      if (!session || !Number.isFinite(value) || !['pause', 'mute', 'speed', 'volume', 'seek'].includes(key))
        throw new Error('无效的播放操作。')
      try {
        return await session.worker.call('set', key, value)
      } catch (error) {
        if (sessions.has(id)) report('control-error', { ...session.detail, code: error.code })
        throw error
      }
    },
    close, reset,
    async dispose() {
      closing = true
      const stopped = []
      for (const [worker, timer] of idle) {
        clearTimeout(timer)
        stopped.push(release(worker))
      }
      idle.clear()
      await Promise.allSettled([reset(), ...stopped])
      host?.stop()
    },
  }
}
