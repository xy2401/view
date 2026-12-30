import type { ReactNode } from 'react'

export type Row = { name: string; hint?: string; control?: ReactNode; wide?: boolean; keywords?: string }
export type Group = { title: string; note?: string; rows: Row[]; layout?: 'pair' | 'manager' }

export function Toggle({
  label,
  value,
  change,
}: {
  label: string
  value: boolean
  change: (v: boolean) => void
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-label={label}
      aria-checked={value}
      className="pref-switch"
      onClick={() => change(!value)}
    >
      <span />
    </button>
  )
}

export function Range({
  label,
  value,
  min,
  max,
  step = 1,
  unit = '',
  change,
}: {
  label: string
  value: number
  min: number
  max: number
  step?: number
  unit?: string
  change: (v: number) => void
}) {
  return (
    <div className="pref-range">
      <input
        type="range"
        aria-label={label}
        min={min}
        max={max}
        step={step}
        value={Math.round(value)}
        aria-valuetext={Math.round(value) + unit}
        onChange={(e) => change(e.target.valueAsNumber)}
      />
      <output>
        {Math.round(value)}
        {unit}
      </output>
    </div>
  )
}
