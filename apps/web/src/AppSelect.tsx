import { createElement, type KeyboardEvent, type SelectHTMLAttributes } from 'react'

const customizable = 'HTMLSelectedContentElement' in window && CSS.supports('appearance', 'base-select')

// The settings panel and playback speed support direct changes while closed.
// Once open, the event targets an option and the browser handles navigation.
export function selectWithKeys(event: KeyboardEvent<HTMLElement>) {
  const select = event.target
  if (!customizable || !(select instanceof HTMLSelectElement) || event.defaultPrevented || event.nativeEvent.isComposing ||
      event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return
  let step: number
  switch (event.key) {
    case 'ArrowUp': case 'ArrowLeft': step = -1; break
    case 'ArrowDown': case 'ArrowRight': step = 1; break
    case 'PageUp': step = -3; break
    case 'PageDown': step = 3; break
    case 'Home': step = -Infinity; break
    case 'End': step = Infinity; break
    default: return
  }
  event.preventDefault()
  const options = Array.from(select.options).filter((option) => !option.matches(':disabled, [hidden]'))
  const current = options.indexOf(select.selectedOptions[0])
  const next = options[Math.max(0, Math.min(options.length - 1, current + step))]
  if (!next || next.selected) return
  select.selectedIndex = next.index
  select.dispatchEvent(new Event('change', { bubbles: true }))
}

export function AppSelect({ children, className, ...props }: SelectHTMLAttributes<HTMLSelectElement>) {
  return (
    <select className={className ? 'app-select ' + className : 'app-select'} {...props}>
      {customizable && (
        <button type="button">{createElement('selectedcontent')}</button>
      )}
      {children}
    </select>
  )
}
