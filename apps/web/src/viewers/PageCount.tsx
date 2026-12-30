import type { CSSProperties, ReactNode } from 'react'

type Props = {
  first: number | undefined
  last?: number
  total: number | undefined
  prefix?: ReactNode
  suffix?: ReactNode
  reserveRange?: boolean
  alwaysRange?: boolean
  compact?: boolean
  title?: string
  className?: string
}

// Size both sides from the total, not the current page. A cover or odd last
// page can occupy the same slot as a pair without adding zeros to the text.
export function PageCount({
  first, last, total, prefix, suffix, reserveRange, alwaysRange, compact, title, className,
}: Props) {
  const range = last !== undefined && (alwaysRange || last !== first)
  const digits = Math.max(3, String(total ?? '').length)
  return (
    <span className={className ? 'page-count ' + className : 'page-count'} title={title}
      style={{ '--count-width': digits + 'ch' } as CSSProperties}>
      {prefix}<bdi className="count-position" data-range={range || reserveRange || undefined}>
        {range ? <><bdi>{first}</bdi>–<bdi>{last}</bdi></> : first ?? '—'}
      </bdi>{compact ? '/' : ' / '}<bdi className="count-total">{total ?? '—'}</bdi>{suffix}
    </span>
  )
}
