import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { ChevronLeft, ChevronRight, Fullscreen, Maximize, Minimize, Shrink } from 'lucide-react'
import { BarPositionSelect } from '../settings/BarPositionSelect'
import type { BarPositions, ChangeBar, FullscreenBar } from '../settings/preferences'
import type { Entry } from '../sources'
import { Filmstrip } from './Filmstrip'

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

export function toggleFullscreen(target: HTMLElement) {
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
        className={app ? 'icon-btn app-fullscreen' : 'icon-btn preview-fullscreen'}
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
  preferences,
  onBarChange,
  navigation,
  video,
  children,
}: {
  scope: 'preview' | 'feed'
  preferences: BarPositions
  onBarChange: ChangeBar
  navigation?: {
    entries: Entry[]
    index: number
    choose: (index: number) => void
    spread?: { before: number; after: number; pick: (index: number) => void }
  }
  video?: boolean
  children?: React.ReactNode
}) {
  const controls = useRef<HTMLDivElement>(null)
  const [peek, setPeek] = useState(false)
  const hidden = preferences.toolbar === 'hidden'
  const toolbar = hidden && peek ? 'bottom' : preferences.toolbar
  const files = navigation && navigation.entries.length > 1 ? navigation : null
  const before = files ? (files.spread?.before ?? files.index - 1) : -1
  const after = files ? (files.spread?.after ?? files.index + 1) : 0
  const filmstrip = files ? preferences.filmstrip : 'hidden'
  const vertical = toolbar === 'left' || toolbar === 'right'
  const feed = scope === 'feed'

  useEffect(() => {
    const node = controls.current!
    const surface = node.closest<HTMLElement>('[data-fullscreen]')!
    let timer: number
    function reveal() {
      delete surface.dataset.idle
      clearTimeout(timer)
      timer = window.setTimeout(() => {
        if (node.querySelector('option:focus, .interval-panel')) return reveal()
        surface.dataset.idle = ''
        if (!node.querySelector(':focus-visible')) setPeek(false)
      }, 2200)
    }
    // A pan can produce a click when the image releases pointer capture.
    let start: { x: number; y: number } | null = null
    function pointerDown(event: PointerEvent) {
      start = event.isPrimary ? { x: event.clientX, y: event.clientY } : null
    }
    function click(event: MouseEvent) {
      const target = event.target as HTMLElement
      if (
        !start ||
        Math.hypot(event.clientX - start.x, event.clientY - start.y) > 6 ||
        node.contains(target) ||
        target.closest('button, input, select, a')
      )
        return
      setPeek((show) => !show)
      reveal()
    }
    function tab(event: KeyboardEvent) {
      if (event.key !== 'Tab' || node.dataset.toolbar !== 'hidden') return
      event.preventDefault()
      setPeek(true)
      requestAnimationFrame(() => {
        node
          .querySelector<HTMLSelectElement>('select[name=toolbar]')
          ?.focus({ preventScroll: true })
      })
    }
    const events = ['pointermove', 'pointerdown', 'keydown', 'wheel']
    node.addEventListener('focusin', reveal)
    for (const event of events) surface.addEventListener(event, reveal)
    if (hidden) {
      surface.addEventListener('pointerdown', pointerDown)
      surface.addEventListener('click', click)
      surface.addEventListener('keydown', tab)
    }
    reveal()
    return () => {
      node.removeEventListener('focusin', reveal)
      for (const event of events) surface.removeEventListener(event, reveal)
      surface.removeEventListener('pointerdown', pointerDown)
      surface.removeEventListener('click', click)
      surface.removeEventListener('keydown', tab)
      clearTimeout(timer)
      delete surface.dataset.idle
    }
  }, [hidden])

  return (
    <div
      className="fullscreen-controls"
      ref={controls}
      tabIndex={-1}
      data-video={video || undefined}
      data-toolbar={toolbar}
      data-filmstrip={filmstrip}
    >
      <div
        className="fullscreen-toolbar"
        role="toolbar"
        aria-label="全屏操作"
        aria-orientation={vertical ? 'vertical' : 'horizontal'}
        hidden={toolbar === 'hidden'}
      >
        {files && (
          <>
            <button
              className="icon-btn"
              aria-label={feed ? '上一项' : '上一个'}
              title={feed ? '上一项（↑）' : '上一个（←）'}
              disabled={before < 0}
              onClick={() => files.choose(before)}
            >
              <ChevronLeft />
            </button>
            <button
              className="icon-btn"
              aria-label={feed ? '下一项' : '下一个'}
              title={feed ? '下一项（↓）' : '下一个（→）'}
              disabled={after >= files.entries.length}
              onClick={() => files.choose(after)}
            >
              <ChevronRight />
            </button>
          </>
        )}
        {children}
        {files && (
          <BarPositionSelect compact bar="filmstrip" value={filmstrip} change={onBarChange} />
        )}
        <BarPositionSelect
          compact
          bar="toolbar"
          value={preferences.toolbar}
          change={(bar, position) => {
            setPeek(false)
            onBarChange(bar, position)
          }}
        />
        <FullscreenButton scope={scope} />
      </div>
      {files && filmstrip !== 'hidden' && (
        <Filmstrip
          entries={files.entries}
          index={files.index}
          last={after - 1}
          choose={files.spread?.pick ?? files.choose}
          vertical={filmstrip === 'left' || filmstrip === 'right'}
        />
      )}
    </div>
  )
}
