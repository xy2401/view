import { createContext, useCallback, useContext, useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Mic, Square, X } from 'lucide-react'
import { Modal } from '../locations/Modal'
import { openSoundMeter, soundThreshold, soundTrigger } from './soundTurn'
import { readViewerSettings, saveViewerSettings } from './viewerSettings'

export const SoundTurnSuspended = createContext(false)
type Viewer = 'image' | 'archive' | 'pdf' | 'epub' | 'feed'
type Input = Awaited<ReturnType<typeof openSoundMeter>>

function microphoneError(error: unknown) {
  if (error instanceof DOMException) {
    if (error.name === 'NotAllowedError' || error.name === 'SecurityError')
      return '无法访问麦克风。请在系统或浏览器设置中允许麦克风访问后重试。'
    if (error.name === 'NotFoundError') return '没有找到麦克风，请连接后重试。'
  }
  return '麦克风不可用，请检查设备是否被占用或已断开。'
}

// Keep the stream in the reader, outside the toolbar and individually keyed pages.
export function useSoundTurn(viewer: Viewer, available: boolean, next: () => void, onStart?: () => void) {
  const suspended = useContext(SoundTurnSuspended)
  const [open, setOpen] = useState(false)
  const [active, setActive] = useState(false)
  const [input, setInput] = useState<Input | 'waiting'>()
  const [error, setError] = useState('')
  const [threshold, setThreshold] = useState(() => soundThreshold(undefined))
  const request = useRef<AbortController | null>(null)
  const meter = useRef<HTMLProgressElement>(null)
  const advance = useEffectEvent(next)
  const stop = useCallback(() => {
    request.current?.abort()
    request.current = null
    setActive(false)
    setInput(undefined)
    setOpen(false)
  }, [])
  useLayoutEffect(() => stop, [viewer, stop])
  useLayoutEffect(() => {
    if (!available || suspended) stop()
  }, [available, suspended, stop])
  useEffect(() => {
    if (!input) return
    function visibility() {
      if (document.hidden) stop()
    }
    document.addEventListener('visibilitychange', visibility)
    window.addEventListener('pagehide', stop)
    if (input !== 'waiting') window.addEventListener('blur', stop)
    return () => {
      document.removeEventListener('visibilitychange', visibility)
      window.removeEventListener('pagehide', stop)
      window.removeEventListener('blur', stop)
    }
  }, [input, stop])

  useEffect(() => {
    if (!input || input === 'waiting') return
    const triggered = soundTrigger(threshold)
    const timer = window.setInterval(() => {
      const value = input.level()
      if (open) {
        // Decay the display gently so a short clap stays visible. Detect on raw levels.
        const bar = meter.current
        if (bar) {
          bar.value = Math.max(value, bar.value - 3)
          bar.toggleAttribute('data-reached', bar.value >= threshold)
        }
      } else if (active && triggered(value, performance.now()) && !document.hidden &&
        !document.querySelector('dialog[open]:not(.feed-dialog), .interval-panel')) {
        advance()
      }
    }, 25)
    return () => clearInterval(timer)
  }, [input, open, active, threshold])

  function start() {
    if (request.current) return
    const controller = new AbortController()
    request.current = controller
    setInput('waiting')
    setError('')
    function fail(message: string) {
      if (controller.signal.aborted) return
      stop()
      setError(message)
      setOpen(true)
    }
    void openSoundMeter(controller.signal, () => fail('麦克风已断开，请重新连接。'))
      .then((source) => {
        if (!controller.signal.aborted) setInput(source)
      })
      .catch((err) => fail(microphoneError(err)))
  }
  function dismiss() {
    if (active) setOpen(false)
    else stop()
  }
  const unavailable = !window.isSecureContext ? '麦克风需要安全连接。请使用桌面版或通过 HTTPS 打开网页。'
    : !navigator.mediaDevices?.getUserMedia || !window.AudioContext ? '当前浏览器不支持麦克风音量检测。' : ''
  const listening = input && input !== 'waiting'
  const button = available && (
    <button className="icon-btn sound-turn" aria-label="语音翻页" aria-pressed={active}
      aria-haspopup="dialog" title={active ? '语音翻页已开启，点击调整或关闭' : '语音翻页'}
      onClick={() => {
        setThreshold(soundThreshold(readViewerSettings(viewer).soundThreshold))
        setError('')
        setOpen(true)
      }}>
      <Mic />
    </button>
  )
  const dialog = open && createPortal(
    <Modal label="语音翻页" className="dialog sound-dialog" onClose={dismiss}>
      <div className="dialog-heading">
        <Mic />
        <h2>语音翻页</h2>
        <button className="icon-btn" aria-label="关闭面板" onClick={dismiss}><X /></button>
      </div>
      <p>拍手或短促出声即可翻页。持续的声音只翻一次。</p>
      <div className="sound-adjust">
        <div className="sound-line">
          <span>麦克风音量</span>
          <span role="status">{listening ? '试音中，暂不翻页' : input ? '正在请求权限…' : '麦克风已关闭'}</span>
        </div>
        <div className="sound-meter">
          <progress ref={meter} aria-label="麦克风音量" max="100" value={0} />
          <i style={{ left: threshold + '%' }} />
        </div>
        <label className="sound-line">
          触发阈值
          <input type="range" min={10} max={90} value={threshold} aria-label="触发阈值"
            aria-valuetext={threshold + '%'} onChange={(e) => {
              const value = e.currentTarget.valueAsNumber
              setThreshold(value)
              saveViewerSettings(viewer, { soundThreshold: value }, 150)
            }} />
          <bdi>{threshold}%</bdi>
        </label>
        <p>调低更灵敏。试着拍手，让音量条超过刻度线并变绿。</p>
      </div>
      {error || unavailable ? <p role="alert">{error || unavailable}</p>
        : <p>仅在本机检测音量，不录音、不上传。离开阅读器后自动关闭。</p>}
      <div className="form-actions">
        {listening ? (
          <>
            <button className="btn" onClick={stop}><Square />关闭麦克风</button>
            <button className="btn primary" onClick={() => {
              onStart?.()
              setActive(true)
              setOpen(false)
            }}>{active ? '继续翻页' : '开始翻页'}</button>
          </>
        ) : (
          <>
            <button className="btn" onClick={dismiss}>取消</button>
            <button className="btn primary" disabled={!!unavailable || !!input} onClick={start}>
              <Mic />开启麦克风
            </button>
          </>
        )}
      </div>
    </Modal>, document.body,
  )
  return { button, dialog, open, stop }
}
