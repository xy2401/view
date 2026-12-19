import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'

// Electron and standalone Node may use incompatible V8 serialization versions.
// Frame a small JSON header followed by one optional raw RGB or encoded buffer.
function send(stream, message, bytes) {
  const header = Buffer.from(JSON.stringify(message))
  const sizes = Buffer.allocUnsafe(8)
  sizes.writeUInt32LE(header.length)
  sizes.writeUInt32LE(bytes?.byteLength ?? 0, 4)
  stream.write(sizes)
  stream.write(header)
  if (bytes?.byteLength) stream.write(Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes))
}

function receive(stream, callback) {
  let headerSize, length, header
  stream.on('readable', () => {
    while (true) {
      if (!headerSize) {
        const sizes = stream.read(8)
        if (!sizes) return
        headerSize = sizes.readUInt32LE()
        length = sizes.readUInt32LE(4)
        if (!headerSize || headerSize > 1024 * 1024 || length > 128 * 1024 * 1024) {
          stream.destroy(new Error('无效的媒体数据长度。'))
          return
        }
      }
      header ??= stream.read(headerSize)
      if (!header) return
      const bytes = length ? stream.read(length) : null
      if (length && !bytes) return
      try {
        callback(JSON.parse(header.toString()), bytes)
      } catch (error) {
        stream.destroy(error)
        return
      }
      headerSize = header = null
    }
  })
}

export function launch(executable, script, idleTimeout = 0, onFailure = () => {}) {
  // Only pass the desktop session needed by the audio and video drivers.
  const env = { LANG: 'C.UTF-8' }
  for (const key of ['DISPLAY', 'WAYLAND_DISPLAY', 'XAUTHORITY', 'XDG_RUNTIME_DIR',
    'HOME', 'PULSE_SERVER', 'PULSE_COOKIE', 'PIPEWIRE_REMOTE', 'DBUS_SESSION_BUS_ADDRESS']) {
    if (process.env[key]) env[key] = process.env[key]
  }
  const child = spawn(executable, [fileURLToPath(new URL(script, import.meta.url))], {
    env, stdio: ['pipe', 'pipe', 'ignore'],
  })
  const pending = new Map()
  let sequence = 0
  let idle
  let failure
  function stop(error) {
    if (failure) return
    if (error) onFailure(error.code)
    failure = error ?? new Error('媒体进程已退出。')
    clearTimeout(idle)
    for (const request of pending.values()) request.reject(failure)
    pending.clear()
    if (child.exitCode === null && !child.killed) child.kill()
  }
  for (const emitter of [child, child.stdin, child.stdout]) emitter.on('error', stop)
  child.on('exit', (code, signal) => stop(Object.assign(new Error('媒体进程已退出。'), { code: code ?? signal })))
  receive(child.stdout, ({ id, data, version, error, code, workerFailed }, bytes) => {
    const request = pending.get(id)
    pending.delete(id)
    if (error) request?.reject(Object.assign(new Error(error), { code, workerFailed }))
    else request?.resolve({ data, bytes, version })
    if (!pending.size) {
      child.unref()
      child.stdin.unref()
      child.stdout.unref()
      if (idleTimeout) idle = setTimeout(stop, idleTimeout).unref()
    }
  })
  return {
    get failed() { return !!failure },
    stop,
    async call(message, bytes) {
      if (failure) throw failure
      clearTimeout(idle)
      child.ref()
      child.stdin.ref()
      child.stdout.ref()
      return new Promise((resolve, reject) => {
        const id = ++sequence
        pending.set(id, { resolve, reject })
        try {
          send(child.stdin, { id, ...message }, bytes)
        } catch (error) {
          stop(error)
        }
      })
    },
  }
}

export function listen(handle) {
  process.stdin.on('end', () => process.exit(0))
  receive(process.stdin, async ({ id, ...message }, input) => {
    try {
      const { data, bytes, version } = await handle(message, input)
      send(process.stdout, { id, data, version }, bytes)
    } catch (error) {
      send(process.stdout, { id, error: error.message, code: error.code, workerFailed: error.workerFailed })
    }
  })
}
