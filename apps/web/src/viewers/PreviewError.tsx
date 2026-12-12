import { createContext, useContext, type ReactNode } from 'react'

// A failed viewer can offer checks for the current file, without showing them during normal reading.
export const RecoveryActions = createContext<ReactNode>(null)

export function PreviewError({ children }: { children: ReactNode }) {
  const actions = useContext(RecoveryActions)
  return (
    <div className="stage-message">
      <p role="alert">{children}</p>
      {actions}
    </div>
  )
}
