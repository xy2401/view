import { ArrowRightToLine, ListOrdered, Repeat, Repeat1, Shuffle } from 'lucide-react'
import { rememberPlayback, type Mode } from './playback'

const modes = {
  stop: ['播完停止', ArrowRightToLine],
  sequence: ['顺序播放', ListOrdered],
  loop: ['列表循环', Repeat],
  repeat: ['单个循环', Repeat1],
  shuffle: ['随机播放', Shuffle],
} as const

export function nextIndex(mode: Mode, current: number, count: number, more = false) {
  if (mode === 'stop' || !count) return -1
  if (mode === 'repeat') return current
  if (mode === 'shuffle' && count > 1)
    return (current + 1 + Math.floor(Math.random() * (count - 1))) % count
  if (current + 1 < count) return current + 1
  return !more && mode !== 'sequence' ? 0 : -1
}

export function PlaybackMode({
  value,
  change,
  feed,
}: {
  value: Mode
  change: (value: Mode) => void
  feed?: boolean
}) {
  const [label, Icon] = modes[value]
  return (
    <label className="icon-btn play-mode" title={'播放模式 · ' + label}>
      <Icon size={17} />
      <select
        value={value}
        aria-label="播放模式"
        onChange={(event) => {
          const mode = event.target.value as Mode
          change(mode)
          rememberPlayback(feed ? { mode } : { previewMode: mode })
        }}
      >
        {(Object.keys(modes) as Mode[]).map((id) =>
          feed && id === 'stop' ? null : (
            <option key={id} value={id}>
              {modes[id][0]}
            </option>
          ),
        )}
      </select>
    </label>
  )
}
