import { randomUUID } from 'node:crypto'
import { accessSync, constants, mkdirSync, readFileSync, statSync } from 'node:fs'
import { mkdir, rename, rm, writeFile } from 'node:fs/promises'
import path from 'node:path'

export const directoryName = 'view2401'

export function defaultAppDirectory(app) {
  // Keep explicit Electron profiles (including isolated test runs) self-contained.
  const profile = app.commandLine.getSwitchValue('user-data-dir')
  if (profile) return path.resolve(profile)
  const base = process.platform === 'win32' && process.env.LOCALAPPDATA
  return path.join(base || app.getPath('appData'), directoryName)
}

function isAppDirectory(directory) {
  if (typeof directory !== 'string' || !path.isAbsolute(directory)) return false
  const name = path.basename(directory)
  return (process.platform === 'win32' ? name.toLowerCase() : name) === directoryName
}

// Read the choice synchronously before Electron initializes its default session.
// Only this small pointer stays at the default location when another root is active.
export function createAppDirectory(defaultPath) {
  mkdirSync(defaultPath, { recursive: true, mode: 0o700 })
  const config = path.join(defaultPath, 'data-directory.json')
  let current = defaultPath
  let next = defaultPath
  let selected
  let warning
  try {
    const { directory } = JSON.parse(readFileSync(config, 'utf8'))
    if (!isAppDirectory(directory)) throw new Error('应用目录设置无效')
    next = path.resolve(directory)
    if (!statSync(next).isDirectory()) throw new Error('应用目录不可用')
    accessSync(next, constants.R_OK | constants.W_OK)
    current = next
  } catch (error) {
    if (next !== defaultPath || error.code !== 'ENOENT')
      warning = '无法使用配置的应用目录，本次使用默认目录。请检查磁盘连接或重新选择目录。'
  }

  function state() {
    return { current, defaultPath, next, warning }
  }

  // This path comes only from the native picker. Cancelling Settings writes nothing.
  function choose(folder) {
    if (typeof folder !== 'string' || !path.isAbsolute(folder))
      throw new Error('请选择本地文件夹。')
    const target = isAppDirectory(folder) ? path.resolve(folder) : path.join(folder, directoryName)
    selected =
      !path.relative(folder, defaultPath) || !path.relative(target, defaultPath)
        ? defaultPath
        : target
    return selected
  }

  async function save(directory) {
    if (directory === next && !warning) return state()
    if (directory === defaultPath) {
      await rm(config, { force: true })
    } else {
      if (directory !== current && (!selected || directory !== selected))
        throw new Error('请通过系统选择器指定应用目录。')
      const id = randomUUID()
      const probe = path.join(directory, '.' + id + '.tmp')
      const temp = config + '.' + id + '.tmp'
      try {
        await mkdir(directory, { recursive: true, mode: 0o700 })
        await writeFile(probe, '', { flag: 'wx', mode: 0o600 })
        await rm(probe)
        await writeFile(temp, JSON.stringify({ directory }), { flag: 'wx', mode: 0o600 })
        await rename(temp, config)
      } catch {
        await rm(temp, { force: true }).catch(() => {})
        throw new Error('无法保存应用目录，请检查磁盘空间和文件夹写入权限。')
      }
    }
    next = directory
    warning = undefined
    selected = undefined
    return state()
  }

  return { current, defaultPath, state, choose, save }
}
