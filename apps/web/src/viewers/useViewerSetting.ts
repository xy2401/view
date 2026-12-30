import { useEffectEvent, useLayoutEffect, useRef, useState } from 'react'
import { onViewerSettingsApplied, readViewerSettings, saveViewerSettings } from './viewerSettings'

export function useAppliedViewerSettings(viewer: string, apply: (changes: Record<string, unknown>) => void) {
  const update = useEffectEvent(apply)
  useLayoutEffect(() => onViewerSettingsApplied((target, changes) => {
    if (target === viewer) update(changes)
  }), [viewer])
}

// Bind one preference for a viewer's lifetime. Only write the changed field,
// so mounting a preview or remeasuring its viewport never replaces preferences.
export function useViewerSetting<T>(
  viewer: string,
  name: string,
  parse: (value: unknown) => T,
  delay = 0,
) {
  const [value, setValue] = useState(() => parse(readViewerSettings(viewer)[name]))
  const previous = useRef(value)
  useAppliedViewerSettings(viewer, (changes) => {
    if (!(name in changes)) return
    const next = parse(changes[name])
    previous.current = next
    setValue(next)
  })
  useLayoutEffect(() => {
    if (Object.is(previous.current, value)) return
    previous.current = value
    saveViewerSettings(viewer, { [name]: value }, delay)
  }, [viewer, name, value, delay])
  return [value, setValue] as const
}
