import { GalleryThumbnails, PanelBottom, PanelLeft, PanelRight, PanelTop, EyeOff } from 'lucide-react'
import { AppSelect } from '../AppSelect'
import type { BarPosition, ChangeBar, FullscreenBar } from './preferences'

const positions = {
  left: ['左侧竖排', PanelLeft],
  right: ['右侧竖排', PanelRight],
  top: ['顶部横排', PanelTop],
  bottom: ['底部横排', PanelBottom],
  hidden: ['隐藏', EyeOff],
} as const

export function BarPositionSelect({
  bar,
  value,
  change,
  compact,
}: {
  bar: FullscreenBar
  value: BarPosition
  change: ChangeBar
  compact?: boolean
}) {
  const label = bar === 'filmstrip' ? '全屏胶卷栏' : '全屏工具栏'
  const Select = compact ? 'select' : AppSelect
  const select = (
    <Select
      name={bar}
      aria-label={label}
      value={value}
      onChange={(event) => {
        const position = event.currentTarget.value as BarPosition
        change(bar, position)
        // Give arrow keys back to the viewer after a pointer selection or hiding the bar.
        if (compact && (position === 'hidden' || !event.currentTarget.matches(':focus-visible'))) {
          event.currentTarget
            .closest<HTMLElement>('.fullscreen-controls')
            ?.focus({ preventScroll: true })
        }
      }}
    >
      {(Object.keys(positions) as BarPosition[]).map((position) => (
        <option key={position} value={position}>
          {positions[position][0]}
        </option>
      ))}
    </Select>
  )
  if (!compact) return select
  const Icon = bar === 'filmstrip' ? GalleryThumbnails : positions[value][1]
  return (
    <label className="bar-picker" title={label + ' · ' + positions[value][0]}>
      <Icon />
      {select}
    </label>
  )
}
