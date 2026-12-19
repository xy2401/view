import { useEffect, useEffectEvent, type RefObject, type ReactNode } from 'react'
import { ChevronDown, Columns2, GalleryVertical, PanelTop, RectangleVertical } from 'lucide-react'
import type { PageLayout } from './progress'

type Mode = PageLayout | 'scroll'
const labels = { scroll: '滚动', auto: '自动', single: '单页', double: '双页' }
const icons = { scroll: GalleryVertical, auto: PanelTop, single: RectangleVertical, double: Columns2 }

export function LayoutSelect({ value, change, reflow, paired, children }: {
  value: Mode
  change: (layout: Mode) => void
  reflow?: boolean
  paired: boolean
  children?: ReactNode
}) {
  const Icon = icons[value]
  const actual = value === 'scroll' ? '' : paired ? ' · 当前双页' : ' · 当前单页'
  const select = (
    <label className="reading-layout" title={'页面布局 · ' + labels[value] + actual}>
      {!children && <Icon aria-hidden="true" />}
      <span>{labels[value]}</span>
      <ChevronDown aria-hidden="true" />
      <select
        aria-label="页面布局"
        value={value}
        onChange={(event) => {
          change(event.target.value as Mode)
          const root = event.currentTarget.closest('.reader, .pdf-preview')
          if (!event.currentTarget.matches(':focus-visible'))
            root?.querySelector<HTMLElement>('.reader-page, .pdf-page')?.focus({ preventScroll: true })
        }}
      >
        {reflow && <option value="scroll">连续滚动</option>}
        <option value="auto">{reflow ? '翻页（自动单双页）' : '自动布局'}</option>
        <option value="single">{reflow ? '单页翻页' : '单页'}</option>
        <option value="double">{reflow ? '双页翻页' : '双页'}</option>
      </select>
    </label>
  )
  return children ? <div className="layout-group">{children}{select}</div> : select
}

// The outer preview normally uses arrow keys to change files. Handle reader
// navigation before that handler, even when fullscreen initially focuses the frame.
export function useReaderNavigation(
  ref: RefObject<HTMLElement | null>,
  enabled: boolean,
  paged: boolean,
  turn: (step: number) => void,
  boundary?: (end: boolean) => void,
) {
  const step = useEffectEvent(turn)
  const hasBoundary = !!boundary
  const jump = useEffectEvent((end: boolean) => boundary?.(end))
  useEffect(() => {
    const area = ref.current
    const frame = area?.closest('.preview-content')
    const reader = area?.closest('.reader, .pdf-preview')
    if (!enabled || !area || !frame || !reader) return
    const key = (event: KeyboardEvent) => {
      const target = event.target
      if (
        event.defaultPrevented || event.altKey || event.metaKey || event.ctrlKey ||
        event.shiftKey || event.isComposing || !(target instanceof HTMLElement) ||
        target.closest('input, select, textarea, [contenteditable=true], dialog') ||
        document.querySelector('dialog[open]') || !area.clientWidth || area.closest('[inert]')
      ) return
      const full = document.fullscreenElement
      const expanded = frame.getAttribute('aria-modal') === 'true'
      // Expand initially focuses the close button. A disabled navigation button
      // can also return focus to the body while the reader is the active surface.
      const inPreview = expanded && (frame.contains(target) || target === document.body)
      const inFullscreen = full?.matches('[data-fullscreen=preview]') && full.contains(frame) &&
        (full.contains(target) || target === document.body)
      if (target !== frame && !reader.contains(target) && !inPreview && !inFullscreen) return
      if (event.key === 'ArrowLeft' || (paged && event.key === 'PageUp')) step(-1)
      else if (event.key === 'ArrowRight' || (paged && event.key === 'PageDown')) step(1)
      else if (hasBoundary && (event.key === 'Home' || event.key === 'End')) jump(event.key === 'End')
      else return
      event.preventDefault()
    }
    let last = -Infinity
    const wheel = (event: WheelEvent) => {
      if (!paged || event.ctrlKey || event.metaKey || !event.deltaY ||
          area.scrollHeight > area.clientHeight + 1 || area.closest('[inert]')) return
      event.preventDefault()
      if (event.timeStamp - last > 240) step(Math.sign(event.deltaY))
      last = event.timeStamp
    }
    window.addEventListener('keydown', key, true)
    area.addEventListener('wheel', wheel, { passive: false })
    return () => {
      window.removeEventListener('keydown', key, true)
      area.removeEventListener('wheel', wheel)
    }
  }, [enabled, paged, ref, hasBoundary])
}
