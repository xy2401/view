import { useEffect, useLayoutEffect, useState, type CSSProperties, type ReactNode } from 'react'
import { defaultSizes, savedSizes } from './ThumbnailZoom'
import { appIcons, type AppIcon } from '../settings/appIcons'
import { readViewerPreferences, viewerDefaults } from '../settings/preferences'

const storageKey = 'view.explorer.v1'
export type FileLayout = 'list' | 'grid' | 'masonry'
export const defaults = {
  left: 18,
  right: 45,
  sources: true,
  preview: true,
  layout: 'list' as FileLayout,
  theme: 'system' as 'light' | 'dark' | 'system',
  appIcon: 'A' as AppIcon,
  restore: typeof window !== 'undefined' && !!window.viewDesktop,
  sizes: defaultSizes,
  viewer: viewerDefaults,
}
export type Preferences = typeof defaults
const clamp = (n: number, min: number, max: number) => Math.max(min, Math.min(n, max))

function preferences(): Preferences {
  try {
    const p = JSON.parse(localStorage.getItem(storageKey) ?? '{}')
    // Migrate the original two-view preference without changing the saved pane sizes.
    const layout: FileLayout =
      p.layout === 'masonry' || p.layout === 'grid' || p.layout === 'list'
        ? p.layout
        : p.grid === true
          ? 'grid'
          : 'list'
    return {
      left: Number.isFinite(p.left) ? clamp(p.left, 12, 32) : defaults.left,
      right: Number.isFinite(p.right) ? clamp(p.right, 24, 65) : defaults.right,
      sources: p.sources !== false,
      preview: p.preview !== false,
      layout,
      theme: p.theme === 'light' || p.theme === 'dark' ? p.theme : defaults.theme,
      appIcon: p.appIcon === 'D' ? 'D' : defaults.appIcon,
      restore: typeof p.restore === 'boolean' ? p.restore : defaults.restore,
      sizes: savedSizes(p.sizes),
      viewer: readViewerPreferences(p.viewer),
    }
  } catch {
    return defaults
  }
}

export function usePanes() {
  const [prefs, set] = useState(preferences)
  useLayoutEffect(() => {
    const favicon = document.querySelector<HTMLLinkElement>('link[rel="icon"]')
    if (favicon) favicon.href = appIcons[prefs.appIcon].src
    void window.viewDesktop?.setAppIcon?.(prefs.appIcon).catch(() => {})
  }, [prefs.appIcon])
  useEffect(() => {
    const system = matchMedia('(prefers-color-scheme: dark)')
    function apply() {
      document.documentElement.dataset.theme =
        prefs.theme === 'system' ? (system.matches ? 'dark' : 'light') : prefs.theme
    }
    apply()
    system.addEventListener('change', apply)
    return () => system.removeEventListener('change', apply)
  }, [prefs.theme])
  const [width, setWidth] = useState(window.innerWidth)
  const [drawer, setDrawer] = useState(false)
  const [mobilePreview, setMobilePreview] = useState(false)
  const narrow = width < 880
  const phone = width < 640
  useEffect(() => {
    const resize = () => setWidth(window.innerWidth)
    window.addEventListener('resize', resize)
    return () => window.removeEventListener('resize', resize)
  }, [])
  useEffect(() => {
    try {
      localStorage.setItem(storageKey, JSON.stringify(prefs))
    } catch {
      /* Session only. */
    }
  }, [prefs])
  useEffect(() => {
    setDrawer(false)
    setMobilePreview(false)
  }, [narrow, phone])
  return {
    prefs,
    set,
    narrow,
    phone,
    setDrawer,
    setMobilePreview,
    sources: narrow ? drawer : prefs.sources,
    preview: phone ? mobilePreview : prefs.preview,
    toggleSources: () => (narrow ? setDrawer(!drawer) : set({ ...prefs, sources: !prefs.sources })),
    setPreview: (visible: boolean) =>
      phone ? setMobilePreview(visible) : set((p) => ({ ...p, preview: visible })),
  }
}

type Layout = ReturnType<typeof usePanes>

function Divider({ side, layout }: { side: 'left' | 'right'; layout: Layout }) {
  const left = side === 'left'
  const min = left ? 12 : 24,
    max = left ? 32 : 65
  const value = layout.prefs[side]
  function resize(percent: number) {
    layout.set((p) => ({ ...p, [side]: clamp(Math.round(percent), min, max) }))
  }
  return (
    <div
      className="divider"
      role="separator"
      tabIndex={0}
      aria-orientation="vertical"
      aria-label={left ? '调整数据源宽度' : '调整预览宽度'}
      aria-valuemin={min}
      aria-valuemax={max}
      aria-valuenow={value}
      aria-valuetext={value + '%'}
      title="拖动调整宽度，双击恢复默认"
      onDoubleClick={() => resize(defaults[side])}
      onKeyDown={(e) => {
        if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return
        e.preventDefault()
        const direction = e.key === 'ArrowRight' ? 1 : -1
        resize(value + direction * (left ? 2 : -2))
      }}
      onPointerDown={(e) => {
        if (e.button !== 0) return
        e.preventDefault()
        e.currentTarget.focus({ preventScroll: true })
        e.currentTarget.setPointerCapture(e.pointerId)
      }}
      onPointerMove={(e) => {
        if (!e.currentTarget.hasPointerCapture(e.pointerId)) return
        const r = e.currentTarget.parentElement!.getBoundingClientRect()
        resize((100 * (left ? e.clientX - r.left : r.right - e.clientX)) / r.width)
      }}
    />
  )
}

export function Panes({
  layout,
  expanded,
  sidebar,
  children,
  preview,
  fileSelected,
  previewFullscreen,
}: {
  layout: Layout
  expanded: boolean
  sidebar: ReactNode
  children: ReactNode
  preview: ReactNode
  fileSelected: boolean
  previewFullscreen: boolean
}) {
  const nav = layout.sources && !layout.narrow
  const show = !!preview && (layout.preview || expanded)
  const drawer = layout.narrow && layout.sources
  const style = {
    '--nav-width': nav ? 'clamp(158px, ' + layout.prefs.left + '%, 360px)' : '0px',
    '--preview-width':
      show && !layout.phone
        ? 'clamp(268px, ' + layout.prefs.right + '%, calc(100% - var(--nav-width) - 270px))'
        : '0px',
  } as CSSProperties
  return (
    <div className="panes" style={style}>
      {drawer && (
        <button className="scrim" aria-label="关闭导航" onClick={() => layout.setDrawer(false)} />
      )}
      <aside
        className={'sidebar' + (drawer ? ' drawer' : '')}
        aria-label="数据源"
        hidden={!layout.sources}
        inert={expanded}
      >
        {sidebar}
      </aside>
      {nav && !expanded && <Divider side="left" layout={layout} />}
      <main className="workspace" hidden={layout.phone && show} inert={expanded || drawer}>
        {children}
      </main>
      {show && !layout.phone && !expanded && <Divider side="right" layout={layout} />}
      {/* Keep an empty fullscreen target for F when the pane is closed. Load the file only on demand. */}
      {preview && (
        <aside
          className={'inspector' + (expanded ? ' expanded' : '')}
          data-fullscreen={fileSelected ? 'preview' : undefined}
          hidden={!show && !previewFullscreen}
          aria-label="预览窗格"
          inert={drawer && !expanded}
        >
          {(show || previewFullscreen) && preview}
        </aside>
      )}
    </div>
  )
}
