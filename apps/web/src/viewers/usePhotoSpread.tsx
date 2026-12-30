import { useMemo, useReducer } from 'react'
import { BookOpen } from 'lucide-react'
import { pictureSpread } from './spreadPreferences'
import { useAppliedViewerSettings } from './useViewerSetting'
import { applyViewerSettings, readViewerSettings } from './viewerSettings'

// Archive quick preview and the folder reader can both display comic pages.
// Subscribe to the same preferences even when the outer preview stays mounted.
export function usePhotoSpread(viewer: 'image' | 'archive') {
  const [revision, refresh] = useReducer((n) => n + 1, 0)
  useAppliedViewerSettings(viewer, refresh)
  const settings = useMemo(() => pictureSpread(readViewerSettings(viewer)), [viewer, revision])
  function change(patch: Partial<typeof settings>) {
    applyViewerSettings(viewer, settings, patch)
  }
  return { ...settings, change }
}

export function SpreadButton({ active, onClick }: { active: boolean; onClick: () => void }) {
  return (
    <button className="icon-btn" aria-label="双页阅读" aria-pressed={active}
      title={active ? '切换为单页阅读' : '双页阅读'} onClick={onClick}>
      <BookOpen />
    </button>
  )
}
