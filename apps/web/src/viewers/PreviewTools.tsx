import type { ReactNode } from 'react'
import { createPortal } from 'react-dom'

// A nested viewer (e.g. an archive member) keeps its own controls local.
// Only the active top-level viewer shares the preview's title bar.
export function PreviewTools({ host, className, children }: {
  host?: HTMLElement | null
  className: string
  children: ReactNode
}) {
  const tools = <div className={'media-tools ' + className}>{children}</div>
  return host ? createPortal(tools, host) : tools
}
