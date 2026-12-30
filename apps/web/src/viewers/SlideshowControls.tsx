import { useId, useLayoutEffect, useRef, useState, type CSSProperties } from 'react'
import { ChevronDown, Pause, Play } from 'lucide-react'
import { slideshowIntervals } from '../settings/browsing'

// Changing pictures can unmount the toolbar while the user is choosing a delay.
export function startSlideshow(seconds: number, advance: () => void) {
  const timer = window.setInterval(() => {
    if (!document.querySelector('.interval-panel')) advance()
  }, seconds * 1000)
  return () => clearInterval(timer)
}

// The toolbar can sit on any edge of the screen, including inside a narrow flyout.
function placePanel(button: HTMLElement, panel: HTMLElement) {
  const anchor = button.getBoundingClientRect()
  const { width, height } = panel.getBoundingClientRect()
  const gap = 8
  const vertical = button.closest('.fullscreen-toolbar[aria-orientation=vertical]')
  const left = vertical
    ? anchor.left < innerWidth / 2 ? anchor.right + gap : anchor.left - width - gap
    : anchor.left + (anchor.width - width) / 2
  const top = vertical
    ? anchor.top + (anchor.height - height) / 2
    : anchor.bottom + height + gap <= innerHeight ? anchor.bottom + gap : anchor.top - height - gap
  panel.style.left = Math.max(gap, Math.min(left, innerWidth - width - gap)) + 'px'
  panel.style.top = Math.max(gap, Math.min(top, innerHeight - height - gap)) + 'px'
}

export function SlideshowControls({ playing, toggle, seconds, change }: {
  playing: boolean
  toggle: () => void
  seconds: number
  change: (seconds: number) => void
}) {
  const label = playing ? '暂停幻灯片' : '播放幻灯片'
  const trigger = useRef<HTMLButtonElement>(null)
  const panel = useRef<HTMLDivElement>(null)
  const id = useId()
  const [draft, setDraft] = useState<number | null>(null)
  const open = draft !== null
  const value = draft ?? seconds
  const index = slideshowIntervals.indexOf(value)
  useLayoutEffect(() => {
    if (!open) return
    const popup = panel.current!
    const button = trigger.current!
    popup.showPopover?.()
    const position = () => placePanel(button, popup)
    position()
    popup.querySelector('input')?.focus({ preventScroll: true })
    window.addEventListener('resize', position)
    return () => window.removeEventListener('resize', position)
  }, [open])

  function close(selected?: number) {
    if (selected !== undefined && selected !== seconds) change(selected)
    setDraft(null)
    trigger.current?.focus({ preventScroll: true })
  }

  return (
    <div className="slideshow-controls">
      <button className="icon-btn" aria-label={label} title={label} aria-pressed={playing} onClick={toggle}>
        {playing ? <Pause /> : <Play />}
      </button>
      <div className="slideshow-interval" onBlur={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget)) setDraft(null)
      }}>
        <button ref={trigger} className="interval-button" title="调整幻灯片间隔" aria-label="幻灯片间隔"
          aria-expanded={open} aria-controls={open ? id : undefined} aria-description={value + ' 秒'}
          onClick={() => setDraft(open ? null : seconds)}>
          {value} 秒<ChevronDown aria-hidden="true" />
        </button>
        {open && (
          <div id={id} ref={panel} className="interval-panel" popover="manual"
            style={{
              '--choices': slideshowIntervals.length,
              '--progress': index * 100 / (slideshowIntervals.length - 1) + '%',
            } as CSSProperties}
            onKeyDown={(e) => {
              e.stopPropagation()
              if (e.key === 'Escape' || e.key === 'Enter') {
                e.preventDefault()
                close(e.key === 'Enter' ? value : undefined)
              }
            }}>
            <div className="interval-title">幻灯片间隔<bdi>{value} 秒</bdi></div>
            <input type="range" aria-label="幻灯片间隔" aria-valuetext={value + ' 秒'}
              min={0} max={slideshowIntervals.length - 1} step={1} value={index}
              onChange={(e) => setDraft(slideshowIntervals[e.currentTarget.valueAsNumber])}
              onPointerUp={(e) => {
                if (e.button === 0) close(slideshowIntervals[e.currentTarget.valueAsNumber])
              }}
            />
            <div className="interval-labels">
              {slideshowIntervals.map((s) => (
                <button key={s} tabIndex={-1} aria-label={s + ' 秒'} aria-pressed={s === value}
                  onMouseDown={(e) => e.preventDefault()} onClick={() => close(s)}>{s}</button>
              ))}
            </div>
          </div>
        )}
      </div>
    </div>
  )
}
