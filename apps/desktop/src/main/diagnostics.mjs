import { randomUUID } from 'node:crypto'
import { appendFileSync, existsSync, mkdirSync, readdirSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { open, readdir, stat } from 'node:fs/promises'
import path from 'node:path'

const days = 14
const maxBytes = 1024 * 1024
const logName = /^view-(\d{4}-\d{2}-\d{2})(?:\.1)?\.jsonl$/
const labels = {
  start: '应用启动',
  quit: '应用退出',
  'unclean-exit': '上次运行未记录正常退出',
  'startup-error': '应用启动失败',
  'main-error': '主进程未捕获异常',
  'main-rejection': '主进程异步任务异常',
  'renderer-error': '界面脚本异常',
  'renderer-rejection': '界面异步任务异常',
  'load-error': '界面加载失败',
  'renderer-exit': '渲染进程异常退出',
  'child-exit': '子进程异常退出',
  'not-responding': '窗口无响应',
  responding: '窗口已恢复响应',
  'crashpad-error': '本地崩溃转储启动失败',
  'media-ready': '原生媒体组件已就绪',
  'media-missing': '未找到原生媒体组件',
  'media-init-error': '原生媒体组件初始化失败',
  'worker-start': '启动媒体工作线程',
  'worker-ready': '媒体库加载完成',
  'worker-stop': '释放媒体工作线程',
  'worker-error': '媒体工作线程异常退出',
  'host-error': '媒体进程异常退出',
  'play-open': '打开媒体',
  'play-close': '关闭媒体',
  'play-error': '播放异常',
  'control-error': '播放控制失败',
  capture: '视频抽帧完成',
  'capture-error': '视频抽帧失败',
  'thumbnail-error': '缩略图缓存检查失败',
  'export-error': '导出诊断信息失败',
}
const detailValues = {
  kind: ['audio', 'video', 'hover', 'GPU', 'Utility', 'Zygote', 'Sandbox helper', 'Pepper Plugin',
    'Pepper Plugin Broker', 'Network Service', 'Audio Service'],
  origin: ['archive', 'local'],
  reason: ['abnormal-exit', 'killed', 'crashed', 'oom', 'launch-failed', 'integrity-failure'],
}

function day(date) {
  return new Date(+date - date.getTimezoneOffset() * 60_000).toISOString().slice(0, 10)
}

// Reconstruct records on both write and read. Never serialize errors, messages,
// URLs, command lines, file names or raw stacks from the renderer or the disk.
function normalize({ at, session, event, ...data }) {
  if (typeof event !== 'string' || !Object.hasOwn(labels, event) ||
      typeof at !== 'string' || !Number.isFinite(Date.parse(at)) ||
      typeof session !== 'string' || !/^[0-9a-f]{8}$/.test(session)) return null
  const row = { at: new Date(at).toISOString(), session, event }
  for (const [key, options] of Object.entries(detailValues)) {
    if (options.includes(data[key])) row[key] = data[key]
  }
  if (typeof data.code === 'string' && /^(?:E[A-Z]|SIG)[A-Z0-9_]{1,44}$/.test(data.code)) row.code = data.code
  if (typeof data.version === 'string' && /^\d[\w.+-]{0,38}$/.test(data.version)) row.version = data.version
  for (const key of ['code', 'count', 'line', 'column']) {
    if (Number.isSafeInteger(data[key])) row[key] = data[key]
  }
  return row
}

// Read only the minidump stream table and the exception code. Memory ranges,
// module paths and thread contents must never be part of a diagnostics export.
async function exceptionCode(file) {
  const handle = await open(file, 'r')
  try {
    async function block(offset, size) {
      const bytes = Buffer.alloc(size)
      if ((await handle.read(bytes, 0, size, offset)).bytesRead !== size) throw new Error('Incomplete dump')
      return bytes
    }
    const header = await block(0, 32)
    const count = header.readUInt32LE(8)
    if (header.toString('ascii', 0, 4) !== 'MDMP' || count > 256) return
    const table = await block(header.readUInt32LE(12), count * 12)
    for (let i = 0; i < count * 12; i += 12) {
      if (table.readUInt32LE(i) !== 6 || table.readUInt32LE(i + 4) < 48) continue
      const info = await block(table.readUInt32LE(i + 8), 48)
      const code = info.readUInt32LE(8)
      const hex = '0x' + code.toString(16).toUpperCase().padStart(8, '0')
      if (code === 0xc0000409 && info.readUInt32LE(32) && info.readBigUInt64LE(40) === 7n)
        return hex + ' · FAST_FAIL_FATAL_APP_EXIT'
      return hex
    }
  } finally {
    await handle.close()
  }
}

async function listDumps(folders) {
  const dumps = []
  async function scan(folder, source, depth) {
    const files = await readdir(folder, { withFileTypes: true }).catch(() => [])
    for (const file of files) {
      const full = path.join(folder, file.name)
      if (file.isDirectory() && depth > 0) await scan(full, source, depth - 1)
      if (!file.isFile() || !/\.dmp$/i.test(file.name)) continue
      if (source === 'windows' && !/^View\.exe\.\d+\.dmp$/i.test(file.name)) continue
      const info = await stat(full).catch(() => null)
      if (info) dumps.push({ full, at: info.mtime.toISOString(), size: info.size, source })
    }
  }
  await scan(folders.crashpad, 'crashpad', 3)
  if (folders.windows) await scan(folders.windows, 'windows', 0)
  dumps.sort((a, b) => b.at.localeCompare(a.at))
  return Promise.all(dumps.slice(0, 20).map(async ({ full, ...entry }) => ({
    ...entry, code: await exceptionCode(full).catch(() => undefined),
  })))
}

export function createDiagnostics(root, { windowsDumps, now = () => new Date() } = {}) {
  const folders = { logs: path.join(root, 'Logs'), crashpad: path.join(root, 'Crashpad'), windows: windowsDumps }
  const session = randomUUID().slice(0, 8)
  const marker = path.join(folders.logs, '.active-session')
  let stamp, current, bytes
  let writable = true
  let crashReporter = false
  function selectLog(date) {
    const cutoff = new Date(date)
    cutoff.setDate(date.getDate() - (days - 1))
    for (const item of readdirSync(folders.logs, { withFileTypes: true })) {
      const match = item.name.match(logName)
      if (item.isFile() && match && match[1] < day(cutoff)) {
        try { rmSync(path.join(folders.logs, item.name)) } catch { /* Another process may have it open. */ }
      }
    }
    const file = path.join(folders.logs, 'view-' + day(date) + '.jsonl')
    bytes = statSync(file, { throwIfNoEntry: false })?.size ?? 0
    current = file
    stamp = day(date)
  }

  function record(event, detail = {}) {
    try {
      const date = now()
      const row = normalize({ ...detail, at: date.toISOString(), session, event })
      if (!row) return
      if (!writable || stamp !== day(date)) selectLog(date)
      const line = JSON.stringify(row) + '\n'
      const length = Buffer.byteLength(line)
      if (bytes && bytes + length > maxBytes) {
        renameSync(current, current.replace(/\.jsonl$/, '.1.jsonl'))
        bytes = 0
      }
      // A native abort cannot flush a pending logger. Keep writes small, and
      // never log the playback polling loop or the contents of a frame.
      appendFileSync(current, line, { mode: 0o600 })
      bytes += length
      writable = true
    } catch {
      writable = false
    }
  }

  function start(version) {
    try {
      mkdirSync(folders.logs, { recursive: true, mode: 0o700 })
      if (existsSync(marker)) record('unclean-exit')
      writeFileSync(marker, session, { mode: 0o600 })
    } catch { writable = false }
    record('start', { version })
  }
  function finish(code) {
    record('quit', { code })
    try { rmSync(marker, { force: true }) } catch { /* Exit must not depend on logging. */ }
  }
  async function snapshot(limit = 80) {
    const files = (await readdir(folders.logs, { withFileTypes: true }).catch(() => []))
      .filter((entry) => entry.isFile() && logName.test(entry.name))
      .map((entry) => entry.name).sort().reverse()
    const events = []
    for (const filename of files) {
      if (events.length >= limit) break
      const file = path.join(folders.logs, filename)
      const handle = await open(file, 'r').catch(() => null)
      if (!handle) continue
      try {
        const { size } = await handle.stat()
        const buf = Buffer.alloc(Math.min(size, maxBytes))
        const { bytesRead } = await handle.read(buf, 0, buf.length, size - buf.length)
        for (const line of buf.toString('utf8', 0, bytesRead).split('\n').reverse()) {
          if (events.length >= limit) break
          if (!line) continue
          try {
            const row = normalize(JSON.parse(line))
            if (row) events.push({ ...row, title: labels[row.event],
              abnormal: /-error$|-exit$|-missing$|^main-rejection$|^renderer-rejection$|^not-responding$/.test(row.event) })
          } catch { /* A crash may leave an incomplete last line. */ }
        }
      } finally {
        await handle.close()
      }
    }
    return { at: now().toISOString(), session, days, writable, crashReporter, events, dumps: await listDumps(folders) }
  }
  return {
    start, finish, record, snapshot,
    setCrashReporter(enabled) { crashReporter = enabled },
    directory(key) {
      if (key === 'logs' || key === 'crashpad' || key === 'windows') return folders[key]
    },
  }
}
