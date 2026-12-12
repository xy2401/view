import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { ChevronLeft, ChevronRight, Fullscreen, Maximize, Minimize, Shrink } from 'lucide-react'

type Scope = 'app' | 'preview' | 'feed'

function subscribe(sync: () => void) {
  document.addEventListener('fullscreenchange', sync)
  return () => document.removeEventListener('fullscreenchange', sync)
}

function surfaceFor(scope: Scope) {
  return scope === 'app'
    ? document.documentElement
    : document.querySelector<HTMLElement>('[data-fullscreen="' + scope + '"]')
}

// A preview can be on top of an already fullscreen app. Both still match :fullscreen.
export function useFullscreen(scope: Scope) {
  return useSyncExternalStore(subscribe, () => !!surfaceFor(scope)?.matches(':fullscreen'))
}

function toggleFullscreen(target: HTMLElement) {
  // Read the live stack, even if React hasn't rendered the last fullscreenchange yet.
  const current = document.fullscreenElement
  if (current && (current === target || current !== document.documentElement)) {
    return document.exitFullscreen()
  }
  return target.requestFullscreen()
}

export function FullscreenButton({ scope }: { scope: Scope }) {
  const active = useFullscreen(scope)
  const [failed, setFailed] = useState(false)
  if (!document.fullscreenEnabled) return null
  const app = scope === 'app'
  const label = (active ? '退出' : '') + (app ? '应用全屏' : '预览全屏')
  const key = app ? 'F11' : 'F'
  const Icon = app ? (active ? Minimize : Maximize) : active ? Shrink : Fullscreen
  return (
    <>
      <button
        className={app ? 'app-fullscreen' : 'icon-btn preview-fullscreen'}
        aria-label={label}
        aria-keyshortcuts={key}
        title={label + '（' + key + (active ? ' / Esc' : '') + '）'}
        onClick={() => {
          const target = surfaceFor(scope)
          if (!target) return
          setFailed(false)
          void toggleFullscreen(target).catch(() => setFailed(true))
        }}
      >
        <Icon />
        {(app || (scope === 'preview' && !active)) && <span>{label}</span>}
      </button>
      {failed && <small role="alert">无法切换全屏</small>}
    </>
  )
}

export function fullscreenShortcut(
  event: KeyboardEvent,
  dialog: Element | null,
  onError: (message: string) => void,
) {
  if (
    !document.fullscreenEnabled ||
    event.ctrlKey ||
    event.metaKey ||
    event.altKey ||
    event.shiftKey ||
    event.isComposing
  )
    return
  const app = event.key === 'F11'
  if (!app && event.key.toLowerCase() !== 'f') return
  const focus = event.target
  if (
    !app &&
    focus instanceof HTMLElement &&
    (focus.isContentEditable || focus.closest('input, textarea, select'))
  )
    return
  // A modal owns its shortcuts. Never fullscreen a folder or a pane behind a dialog.
  const target = surfaceFor(dialog ? 'feed' : app ? 'app' : 'preview')
  if (!target || target.inert || (dialog && !dialog.contains(target))) return
  if (app && dialog && !target.matches(':fullscreen')) return
  event.preventDefault()
  if (!event.repeat) void toggleFullscreen(target).catch(() => onError('无法切换全屏'))
}

export function FullscreenControls({
  scope,
  previous,
  next,
}: {
  scope: 'preview' | 'feed'
  previous?: () => void
  next?: () => void
}) {
  const controls = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const surface = controls.current!.closest<HTMLElement>('[data-fullscreen]')!
    let timer: number
    function reveal() {
      delete surface.dataset.idle
      clearTimeout(timer)
      timer = window.setTimeout(() => {
        surface.dataset.idle = ''
      }, 2200)
    }
    const events = ['pointermove', 'pointerdown', 'keydown', 'focusin', 'wheel']
    for (const event of events) surface.addEventListener(event, reveal)
    reveal()
    return () => {
      for (const event of events) surface.removeEventListener(event, reveal)
      clearTimeout(timer)
      delete surface.dataset.idle
    }
  }, [])
  const feed = scope === 'feed'
  return (
    <div className="fullscreen-controls" ref={controls}>
      <FullscreenButton scope={scope} />
      {previous && (
        <button
          className="fullscreen-previous"
          aria-label={feed ? '上一项' : '上一个'}
          title={feed ? '上一项（↑）' : '上一个（←）'}
          onClick={previous}
        >
          <ChevronLeft />
        </button>
      )}
      {next && (
        <button
          className="fullscreen-next"
          aria-label={feed ? '下一项' : '下一个'}
          title={feed ? '下一项（↓）' : '下一个（→）'}
          onClick={next}
        >
          <ChevronRight />
        </button>
      )}
    </div>
  )
}
