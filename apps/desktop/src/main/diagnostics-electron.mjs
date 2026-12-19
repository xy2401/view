import { app, crashReporter, dialog, shell } from 'electron'
import { mkdirSync } from 'node:fs'
import { writeFile } from 'node:fs/promises'
import path from 'node:path'
import { createDiagnostics } from './diagnostics.mjs'

// Called only by the primary instance, after setting the actual data directory
// and before loading any native media DLL or opening the first window.
export function startDiagnostics(root) {
  const windowsDumps = process.platform === 'win32' && process.env.LOCALAPPDATA
    ? path.join(process.env.LOCALAPPDATA, 'CrashDumps') : undefined
  const diagnostics = createDiagnostics(root, { windowsDumps })
  const { record } = diagnostics
  diagnostics.start(app.getVersion())
  try { app.setAppLogsPath(diagnostics.directory('logs')) } catch { /* Diagnostics must not block startup. */ }
  process.on('uncaughtExceptionMonitor', (error, origin) => {
    record(origin === 'unhandledRejection' ? 'main-rejection' : 'main-error', { code: error?.code })
  })
  app.on('render-process-gone', (_event, _contents, details) => {
    if (details.reason !== 'clean-exit')
      record('renderer-exit', { reason: details.reason, code: details.exitCode })
  })
  app.on('child-process-gone', (_event, details) => {
    if (details.reason !== 'clean-exit')
      record('child-exit', { kind: details.type, reason: details.reason, code: details.exitCode })
  })
  app.once('quit', (_event, code) => diagnostics.finish(code))
  try {
    const directory = diagnostics.directory('crashpad')
    mkdirSync(directory, { recursive: true, mode: 0o700 })
    app.setPath('crashDumps', directory)
    crashReporter.start({ productName: 'View', uploadToServer: false })
    diagnostics.setCrashReporter(!process.mas && !crashReporter.getUploadToServer())
  } catch (error) {
    record('crashpad-error', { code: error.code })
  }
  return diagnostics
}

export function registerDiagnostics(register, getWindow, diagnostics, runtime, media) {
  async function read(limit) {
    return { ...await diagnostics.snapshot(limit), runtime, media: media.status() }
  }
  register('diagnostics', () => read(80))
  register('openDiagnostics', async (kind) => {
    const folder = diagnostics.directory(kind)
    if (!folder || await shell.openPath(folder)) throw new Error('无法打开诊断目录')
  })
  register('exportDiagnostics', async () => {
    const choice = await dialog.showSaveDialog(getWindow(), {
      title: '导出诊断信息',
      defaultPath: 'View-diagnostics-' + new Date().toISOString().slice(0, 10) + '.json',
      filters: [{ name: 'JSON 诊断报告', extensions: ['json'] }],
    })
    if (choice.canceled || !choice.filePath) return false
    try {
      const data = await read(1000)
      await writeFile(choice.filePath, JSON.stringify(data, null, 2) + '\n', { mode: 0o600 })
      return true
    } catch (error) {
      diagnostics.record('export-error', { code: error.code })
      throw new Error('无法写入诊断报告')
    }
  })
  let nextError = 0
  register('rendererIssue', (type, line, column) => {
    if (Date.now() < nextError || (type !== 'error' && type !== 'rejection')) return
    nextError = Date.now() + 1000
    diagnostics.record('renderer-' + type, { line, column })
  })
}
