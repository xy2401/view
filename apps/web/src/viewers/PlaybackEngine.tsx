import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react'
import { Cpu } from 'lucide-react'
import { engineNames, formatVideoOrder, type VideoEngine, type VideoOrder } from '../settings/videoEngines'
import type { PlaybackControl } from './NativePlayer'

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

// Each file starts with the configured order. A manual choice only changes
// this player's queue. A failed engine is never retried within the same queue.
export function usePlaybackEngine(order: readonly VideoEngine[], player: RefObject<PlaybackControl | null>) {
  const [attempt, setAttempt] = useState<Attempt>({ id: 0, choice: 'auto', queue: order })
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
    const queue = next === 'auto' ? order : [next, ...order.filter((v) => v !== next)]
    setMessage('')
    if (queue[0] === engine && engine === actual && error === undefined) {
      setAttempt({ ...attempt, choice: next, queue })
    } else {
      setAttempt({ id: id + 1, choice: next, queue, resume: snapshot() })
    }
  }

  // Settings may be saved while the preview is still mounted.
  const key = order.join()
  const previous = useRef(key)
  useLayoutEffect(() => {
    if (key === previous.current) return
    previous.current = key
    choose('auto')
  }, [key])

  useEffect(() => {
    if (!message) return
    const timer = window.setTimeout(() => setMessage(''), 3000)
    return () => clearTimeout(timer)
  }, [message, id])

  function fail(code: number) {
    const next = queue.slice(1).filter((v) => v !== actual)
    const saved = snapshot()
    if (next.length && choice !== 'auto') setMessage(engineNames[actual] + '不可用，已自动切换')
    setAttempt((current) => {
      if (current.id !== id || current.error !== undefined) return current
      if (!next.length) return { ...current, error: order.includes('hardware') ? 10 : code, resume: saved }
      return { id: id + 1, choice: 'auto', queue: next, resume: saved }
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
      if (choice !== 'auto') setMessage('mpv 硬解不可用，已使用软解')
    }
    setAttempt((current) => current.id !== id ? current : {
      ...current, decoder: value, choice: value === 'no' && engine === 'hardware' ? 'auto' : current.choice,
    })
    return true
  }

  return { id, engine, actual, decoder, choice, resume, error, message, choose, fail, reportDecoder }
}

export function EnginePicker({ state, order }: {
  state: ReturnType<typeof usePlaybackEngine>
  order: VideoOrder
}) {
  const { actual, decoder, choice, choose, error } = state
  const label = error !== undefined ? '切换引擎'
    : actual === 'hardware' && !decoder ? 'mpv' : engineNames[actual]
  const detail = decoder && decoder !== 'no' ? ' · ' + decoder : ''
  const reason = choice === 'auto' ? '自动 · ' + formatVideoOrder(order) : '仅当前视频'
  return (
    <label className="icon-btn engine-control" title={label + detail + '（' + reason + '）'}>
      <Cpu />
      <span>{label}</span>
      <select aria-label="视频播放引擎" aria-description={label + detail} value={choice}
        onChange={(event) => choose(event.target.value as Choice)}>
        <option value="auto">自动 · 按设置顺序</option>
        {order.map((v) => <option key={v} value={v}>{engineNames[v]}</option>)}
      </select>
    </label>
  )
}
