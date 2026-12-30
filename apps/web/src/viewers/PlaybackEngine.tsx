import { useEffect, useRef, useState, type RefObject } from 'react'
import { Cpu } from 'lucide-react'
import { engineNames, formatVideoOrder, type VideoEngine, type VideoOrder } from '../settings/videoEngines'
import type { PlaybackControl } from './NativePlayer'
import { readViewerSettings, saveViewerSettings } from './viewerSettings'
import { useAppliedViewerSettings } from './useViewerSetting'

export type PlaybackResume = Pick<PlaybackControl, 'currentTime' | 'muted' | 'paused' | 'volume'>
type Choice = VideoEngine | 'auto'
type Attempt = {
  id: number
  choice: Choice
  queue: readonly VideoEngine[]
  resume?: PlaybackResume
  decoder?: string
  error?: number
}

// Remember explicit selections for eligible videos. Decoder fallback and retry
// belong to the current file and must not replace the user's preference.
export function usePlaybackEngine(
  order: readonly VideoEngine[], player: RefObject<PlaybackControl | null>, switchable: boolean, suspended = false,
) {
  function preferredEngine(): Choice {
    const saved = switchable && readViewerSettings('video').engine
    return order.find((engine) => engine === saved) ?? 'auto'
  }
  function queueFor(choice: Choice) {
    return choice === 'auto' ? order : [choice, ...order.filter((v) => v !== choice)]
  }
  const [attempt, setAttempt] = useState<Attempt>(() => {
    const choice = preferredEngine()
    return { id: 0, choice, queue: queueFor(choice) }
  })
  const [message, setMessage] = useState('')
  const { id, choice, queue, decoder, error, resume } = attempt
  const engine = queue[0]
  const actual = decoder === 'no' ? 'software' : engine

  function snapshot() {
    const control = player.current
    if (!control || error !== undefined) return resume
    // A browser can open the audio track of an unsupported video. Its
    // initial zero must not replace the last position of a usable decoder.
    if (control instanceof HTMLVideoElement && !control.videoWidth) return resume
    if (control instanceof HTMLMediaElement && !control.readyState) return resume
    const { currentTime, volume, muted, paused } = control
    return { currentTime, volume, muted, paused }
  }

  function choose(next: Choice) {
    const queue = queueFor(next)
    setMessage('')
    if (queue[0] === engine && engine === actual && error === undefined) {
      setAttempt({ ...attempt, choice: next, queue })
    } else {
      setAttempt({ id: id + 1, choice: next, queue, resume: snapshot() })
    }
  }

  // Restore the player's pre-dialog pause state before snapshotting an engine
  // switch. Applying other playback settings must not restart the decoder.
  const [pending, setPending] = useState(false)
  useAppliedViewerSettings('video', (changes) => {
    if (switchable && 'engine' in changes) setPending(true)
  })
  const key = order.join()
  const previous = useRef(key)
  useEffect(() => {
    if (suspended) return
    // The feed can change the selected engine while the preview is suspended.
    const next = preferredEngine()
    if (next !== choice || key !== previous.current) choose(next)
    previous.current = key
    setPending(false)
  }, [key, pending, suspended])

  useEffect(() => {
    if (!message) return
    const timer = window.setTimeout(() => setMessage(''), 3000)
    return () => clearTimeout(timer)
  }, [message, id])

  function fail(code: number) {
    const next = queue.slice(1).filter((v) => v !== actual)
    const saved = snapshot()
    if (next.length && choice === engine) setMessage(engineNames[actual] + '不可用，已自动切换')
    setAttempt((current) => {
      if (current.id !== id || current.error !== undefined) return current
      if (!next.length) return { ...current, error: order.includes('hardware') ? 10 : code, resume: saved }
      return { id: id + 1, choice: current.choice, queue: next, resume: saved }
    })
  }

  function reportDecoder(value: string) {
    if (value === decoder || error !== undefined) return true
    if (engine === 'hardware' && value === 'no') {
      // mpv can silently decode on the CPU. Keep that session only if the
      // next preference is software, otherwise give the browser its turn.
      if (queue[1] !== 'software') {
        fail(3)
        return false
      }
      if (choice === 'hardware') setMessage('mpv 硬解不可用，已使用软解')
    }
    setAttempt((current) => current.id !== id ? current : { ...current, decoder: value })
    return true
  }

  function retry() {
    setMessage('')
    setAttempt({ id: id + 1, choice, queue: order, resume })
  }

  return { id, engine, actual, decoder, choice, resume, error, message, choose, retry, fail, reportDecoder }
}

export function EnginePicker({ state, order }: {
  state: ReturnType<typeof usePlaybackEngine>
  order: VideoOrder
}) {
  const { actual, decoder, choice, choose, error } = state
  const label = error !== undefined ? '切换引擎'
    : actual === 'hardware' && !decoder ? 'mpv' : engineNames[actual]
  const detail = decoder && decoder !== 'no' ? ' · ' + decoder : ''
  const reason = choice === 'auto' ? '自动 · ' + formatVideoOrder(order) : '本地视频优先 ' + engineNames[choice]
  return (
    <label className="icon-btn engine-control" title={label + detail + '（' + reason + '）'}>
      <Cpu />
      <span>{label}</span>
      <select aria-label="视频播放引擎" aria-description={label + detail} value={choice}
        onChange={(event) => {
          const engine = event.target.value as Choice
          saveViewerSettings('video', { engine })
          choose(engine)
        }}>
        <option value="auto">自动 · 按设置顺序</option>
        {order.map((v) => <option key={v} value={v}>{engineNames[v]}</option>)}
      </select>
    </label>
  )
}
