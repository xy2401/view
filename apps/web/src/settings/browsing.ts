import { coverRules, defaultCoverRules } from '../../../desktop/src/sharing/cover-rules.mjs'

export const commands = {
  expand: ['放大预览或返回', 'Space'],
  actual: ['原始尺寸', '1'],
  fit: ['适应窗口', '0'],
  rotate: ['顺时针旋转', 'R'],
  play: ['播放或暂停幻灯片', 'S'],
  info: ['显示或隐藏文件信息', 'I'],
} as const
export type Command = keyof typeof commands
export const commandNames = Object.keys(commands) as Command[]
export const defaultKeys = Object.fromEntries(
  commandNames.map((k) => [k, commands[k][1]]),
) as Record<Command, string>

export type Browsing = {
  memoryMB: number
  ahead: number
  seconds: number
  keys: Record<Command, string>
  warm: 'off' | 'smart' | 'idle'
  workers: number
  screens: number
  network: boolean
  children: boolean
  cover: 'off' | 'first' | 'four'
  coverRules: string
}

export const slideshowIntervals = [1, 1.5, 2, 3, 5, 10, 15, 30]
export const defaultSlideshowSeconds = 3

export const browsingDefaults: Browsing = {
  memoryMB: 0,
  ahead: 2,
  seconds: defaultSlideshowSeconds,
  keys: defaultKeys,
  warm: 'smart',
  workers: 0,
  screens: 1,
  network: false,
  children: false,
  cover: 'first',
  coverRules: defaultCoverRules,
}
// F is reserved for preview fullscreen.
export const photoKeys = ['Space', ...'0123456789ABCDEGHIJKLMNOPQRSTUVWXYZ']
const validKey = (key: string) => photoKeys.includes(key)
export function readBrowsing(raw?: Partial<Browsing>): Browsing {
  const prefs = { ...browsingDefaults }
  if (!raw) return prefs
  const options = {
    memoryMB: [0, 64, 128, 256, 512, 1024],
    ahead: [0, 1, 2, 3],
    seconds: slideshowIntervals,
    workers: [0, 1, 2, 3, 4],
    screens: [0, 1, 2, 3],
  }
  for (const key of Object.keys(options) as (keyof typeof options)[]) {
    const value = raw[key]
    if (typeof value === 'number' && options[key].includes(value)) prefs[key] = value
  }
  if (raw.warm && ['off', 'smart', 'idle'].includes(raw.warm)) prefs.warm = raw.warm
  if (raw.cover && ['off', 'first', 'four'].includes(raw.cover)) prefs.cover = raw.cover
  prefs.coverRules = coverRules(raw.coverRules)
  if (
    raw.keys &&
    commandNames.every((k) => validKey(raw.keys![k])) &&
    new Set(commandNames.map((k) => raw.keys![k])).size === commandNames.length
  )
    prefs.keys = raw.keys
  prefs.network = raw.network === true
  prefs.children = raw.children === true
  return prefs
}
