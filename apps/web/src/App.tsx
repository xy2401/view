import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react'
import {
  ArrowRight,
  ChevronRight,
  CircleAlert,
  Clapperboard,
  Folder,
  FolderOpen,
  Globe2,
  Grid2X2,
  HardDrive,
  History,
  KeyRound,
  LayoutDashboard,
  Link,
  ListTree,
  Monitor,
  Settings2,
  Share2,
  Star,
  Trash2,
  X,
} from 'lucide-react'
import { ExplorerTools, FolderPreview } from './browser/ExplorerTools'
import { Panes, usePanes } from './browser/Panes'
import { useThumbnailZoom } from './browser/ThumbnailZoom'
import { findDirectory, type Directory } from './browser/navigation'
import { useTree, type TreeRow } from './browser/useTree'
import { FileFilters, useFileSearch } from './browser/FileFilters'
import { useBrowseHistory, clearViews, type Visit, type Section } from './browser/useBrowseHistory'
import { useRecent, Recent, type RecentItem } from './browser/Recent'
import { clearProgress } from './viewers/progress'
import { initialQuery, ObservedKinds, type FileQuery } from './sources/fileQuery'
import {
  listEntries,
  normalizeRemoteUrl,
  type DesktopState,
  type Entry,
  type Place,
} from './sources'
import { Files, groupForMasonry } from './browser/Files'
import { Favorites, StarButton, useRemoteFavorites, type FavoriteRow } from './browser/Favorites'
import { MediaFeed } from './viewers/MediaFeed'
import { FullscreenButton, fullscreenShortcut, useFullscreen } from './viewers/FullscreenButton'
import { asMedia, type FeedItem } from './viewers/useMediaFeed'
import { AddLocation } from './locations/AddLocation'
import { DavLogin } from './locations/DavLogin'
import { closeDavSession, hasDavSession } from './sources/davSession'
import { Sharing } from './locations/Sharing'
import { Preview } from './viewers/Preview'
import { Settings } from './settings/Settings'

type Mode = 'static' | 'hosted' | 'desktop'
type Crumb = Directory['trail'][number]
const remoteKey = 'view.remote-locations.v1'
function localPlace(p: Crumb): Place {
  return { ...p, kind: 'local' }
}
function placesFromStorage(): Place[] {
  try {
    const raw: unknown = JSON.parse(localStorage.getItem(remoteKey) ?? '[]')
    if (!Array.isArray(raw)) return []
    return raw
      .filter(
        (p) =>
          p &&
          typeof p.name === 'string' &&
          typeof p.url === 'string' &&
          (p.kind === 'autoindex' || p.kind === 'webdav'),
      )
      .flatMap((p) => {
        try {
          return [{ name: p.name, kind: p.kind, url: normalizeRemoteUrl(p.url) }]
        } catch {
          return []
        }
      })
  } catch {
    return []
  }
}
function message(err: unknown) {
  return err instanceof Error ? err.message : '操作失败，请重试。'
}
function isUnauthorized(err: unknown) {
  return err instanceof Error && 'status' in err && err.status === 401
}
function hostedRoot(): Place {
  return { name: '共享位置', kind: 'hosted', url: new URL('/files/', location.href).href }
}
async function authenticate(body: { key: string } | { pairingToken: string }) {
  const res = await fetch('/api/session', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
  if (!res.ok)
    throw new Error(
      res.status === 401 || res.status === 403
        ? '密钥或配对码无效，请重新输入。'
        : '暂时无法登录，请重试。',
    )
}
async function detectRuntime(): Promise<{ mode: Mode; notice?: string }> {
  if (window.viewDesktop) return { mode: 'desktop' }
  const res = await fetch('./view-runtime.json', { cache: 'no-store' })
  if (!res.ok) throw new Error('无法加载运行配置，请刷新页面。')
  if ((await res.json()).mode !== 'hosted') return { mode: 'static' }
  const pair = new URLSearchParams(location.hash.slice(1)).get('pair')
  if (pair) {
    history.replaceState(null, '', location.pathname + location.search)
    try {
      await authenticate({ pairingToken: pair })
    } catch (err) {
      return { mode: 'hosted', notice: message(err) }
    }
  }
  return { mode: 'hosted' }
}
let boot: ReturnType<typeof detectRuntime> | undefined
function bootstrap() {
  boot ??= detectRuntime().catch((err) => {
    boot = undefined
    throw err
  })
  return boot
}

function Empty({
  icon,
  title,
  description,
  children,
}: {
  icon: ReactNode
  title: string
  description?: string
  children?: ReactNode
}) {
  return (
    <div className="empty-state">
      <div className="empty-icon">{icon}</div>
      <h2>{title}</h2>
      {description && <p>{description}</p>}
      {children}
    </div>
  )
}
function placeKind(p: Place) {
  return p.kind === 'local' ? '本地文件夹' : p.kind === 'webdav' ? 'WebDAV' : 'HTTP autoindex'
}
function Home({
  places,
  mode,
  onOpen,
  onRemove,
}: {
  places: Place[]
  mode: Mode
  onOpen: (p: Place) => void
  onRemove: (p: Place) => void
}) {
  if (!places.length)
    return (
      <Empty
        icon={<FolderOpen size={40} />}
        title={
          mode === 'hosted'
            ? '还没有共享文件夹'
            : mode === 'desktop'
              ? '还没有收藏的文件夹'
              : '还没有添加位置'
        }
        description={
          mode === 'hosted'
            ? '在电脑的 View 中开启文件夹的 HTTP 共享。'
            : mode === 'desktop'
              ? '从上方打开文件夹，或将文件拖入窗口。收藏的目录会显示在这里。'
              : '添加 HTTP autoindex 或 WebDAV 地址，开始浏览文件。'
        }
      />
    )
  return (
    <div className="location-grid">
      {places.map((p) => (
        <div className="location-card" key={p.kind + p.url}>
          <button className="location-open" onClick={() => onOpen(p)}>
            <span className="location-icon">
              {mode === 'hosted' || p.kind === 'local' ? <Folder /> : <Globe2 />}
            </span>
            <span>
              <strong>{p.name}</strong>
              <small>{mode === 'hosted' ? '共享文件夹' : placeKind(p)}</small>
            </span>
            <ChevronRight size={16} />
          </button>
          {mode === 'static' && (
            <button
              className="icon-btn remove-place"
              title="移除位置"
              aria-label={'移除位置 ' + p.name}
              onClick={() => onRemove(p)}
            >
              <Trash2 size={15} />
            </button>
          )}
        </div>
      ))}
    </div>
  )
}

export default function App() {
  const [mode, setMode] = useState<Mode | null>(null)
  const [places, setPlaces] = useState<Place[]>([])
  const [desktop, setDesktop] = useState<DesktopState | null>(null)
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [directory, setDirectory] = useState<Directory | null>(null)
  const [section, setSection] = useState<Section>('home')
  const [entries, setEntries] = useState<Entry[]>([])
  const [query, setQuery] = useState(initialQuery)
  const [loading, setLoading] = useState(true)
  const [rootLoading, setRootLoading] = useState(true)
  const [rootError, setRootError] = useState('')
  const [error, setError] = useState('')
  const [dirError, setDirError] = useState('')
  const [davChallenge, setDavChallenge] = useState<{ directory: Directory; notice: string } | null>(
    null,
  )
  const [locked, setLocked] = useState(false)
  const [key, setKey] = useState('')
  const [version, setVersion] = useState(0)
  const [dirVersion, setDirVersion] = useState(0)
  const [busy, setBusy] = useState(false)
  const running = useRef(false)
  const [addAddress, setAddAddress] = useState<string | null>(null)
  const [selected, setSelected] = useState<Entry | null>(null)
  const [feed, setFeed] = useState<{ start: FeedItem | null } | null>(null)
  const pendingFavorite = useRef<string | null>(null)
  const remoteFavorites = useRemoteFavorites(mode === 'hosted', setError)
  const [expanded, setExpanded] = useState(false)
  const previewFullscreen = useFullscreen('preview')
  const [opened, setOpened] = useState<Place[]>([])
  const returnFocus = useRef<string | null>(null)
  const panes = usePanes()
  const bridge = window.viewDesktop
  const thumbnails = desktop?.thumbnailSettings
  const canConfigure = !!mode && (!bridge || !!desktop)
  useEffect(() => {
    function shortcut(event: KeyboardEvent) {
      if (
        !(event.ctrlKey || event.metaKey) ||
        event.key !== ',' ||
        !canConfigure ||
        expanded ||
        (document.fullscreenElement && document.fullscreenElement !== document.documentElement) ||
        document.querySelector('dialog[open]')
      )
        return
      event.preventDefault()
      setSettingsOpen(true)
    }
    window.addEventListener('keydown', shortcut)
    return () => window.removeEventListener('keydown', shortcut)
  }, [canConfigure, expanded])
  const { set: setPanePrefs, setDrawer, setMobilePreview } = panes
  const current = directory?.trail.at(-1)
  const showDavLogin = !!directory && davChallenge?.directory === directory
  const ready = !!directory && !loading && !locked && !dirError && !showDavLogin
  const history = useBrowseHistory(
    { directory, section, query, layout: panes.prefs.layout },
    selected,
    ready,
  )
  const { leave, returning, reset: resetNavigation } = history
  const sessionLost = useCallback(() => {
    resetNavigation()
    pendingFavorite.current = null
    setFeed(null)
    setSection('home')
    setLocked(true)
    setPlaces([])
    setDirectory(null)
    setSelected(null)
    setExpanded(false)
    setMobilePreview(false)
    setEntries([])
    setRootLoading(false)
  }, [setMobilePreview, resetNavigation])
  const tree = useTree(directory?.place, entries, sessionLost, query)
  const observed = useMemo(() => new ObservedKinds(), [directory, dirVersion, showDavLogin])
  const search = useFileSearch(
    directory?.place,
    current?.url,
    entries,
    tree.rows,
    query,
    observed,
    sessionLost,
  )
  const rows = search.rows
  const galleries = useMemo(
    () => (panes.prefs.layout === 'masonry' ? groupForMasonry(rows, mode === 'static') : null),
    [panes.prefs.layout, rows, mode],
  )
  const thumbnailZoom = useThumbnailZoom(
    directory && !showDavLogin ? panes.prefs.layout : 'list',
    galleries?.largestAlbum ?? 0,
    panes.prefs.sizes,
    (change) => setPanePrefs((previous) => ({ ...previous, sizes: change(previous.sizes) })),
  )
  const { clear, stop, remember } = tree
  useEffect(() => {
    if (locked) clear()
  }, [locked, clear])
  const visibleEntries = useMemo(() => rows.map((row) => row.entry), [rows])
  const selectedRow = selected ? rows.find((row) => row.entry.url === selected.url) : undefined
  const file = selected && !selected.directory ? selected : null
  const parent = selectedRow?.parents.at(-1)
  const directoryEntries = selectedRow?.siblings ?? entries
  const recent = useRecent(mode, directory, file, selectedRow, ready)
  function changeQuery(next: FileQuery) {
    if (
      next.text !== query.text ||
      next.kind !== query.kind ||
      next.recursive !== query.recursive
    ) {
      setSelected(null)
      setMobilePreview(false)
      if (tree.scanning) stop()
    }
    document.querySelector('.file-scroll')?.scrollTo(0, 0)
    setQuery(next)
  }

  function home(next: Section = 'home', visit?: Visit) {
    leave(null, next, visit)
    setQuery(initialQuery)
    pendingFavorite.current = null
    setFeed(null)
    returnFocus.current = null
    clear()
    setDrawer(false)
    setMobilePreview(false)
    setDirectory(null)
    setEntries([])
    setDavChallenge(null)
    setSection(next)
    setExpanded(false)
    setSelected(null)
    setError('')
    setDirError('')
  }

  const navigate = useCallback(
    (next: Directory, target?: Entry, fromChild?: Entry, visit?: Visit) => {
      const saved = leave(next, 'home', visit)
      stop()
      setQuery(
        (q) =>
          visit?.query ?? {
            ...initialQuery,
            sort: saved?.sort ?? q.sort,
            descending: saved?.descending ?? q.descending,
          },
      )
      const layout = visit?.layout ?? saved?.layout
      if (layout) setPanePrefs((p) => (p.layout === layout ? p : { ...p, layout }))
      pendingFavorite.current = null
      setFeed(null)
      returnFocus.current = target?.url ?? fromChild?.url ?? null
      setDrawer(false)
      setMobilePreview(!!target)
      // A native open should show the file even when the user previously hid the pane.
      if (target) setPanePrefs((p) => (p.preview ? p : { ...p, preview: true }))
      setSection('home')
      setDirectory(next)
      setDavChallenge(null)
      setSelected(target ?? fromChild ?? null)
      setExpanded(false)
      setEntries([])
      setError('')
      setDirError('')
      setLoading(true)
    },
    [leave, stop, setDrawer, setMobilePreview, setPanePrefs],
  )

  const open = useCallback(
    (p: Place, file?: Entry) => {
      clear()
      if (p.kind === 'local') setOpened((prev) => [p, ...prev.filter((x) => x.url !== p.url)])
      navigate({ place: p, trail: [p] }, file)
    },
    [clear, navigate],
  )

  useEffect(() => {
    if (mode !== 'desktop' || !bridge) return
    let active = true
    let reads = Promise.resolve()
    function drain() {
      reads = reads
        .then(async () => {
          while (active) {
            const target = await bridge!.takeOpenTarget()
            if (!active || !target) return
            open(localPlace(target.folder), target.file)
            setVersion((v) => v + 1)
          }
        })
        .catch((err) => {
          if (active) setError(message(err))
        })
    }
    // Launch arguments, second-instance events and native drops share this queue.
    const unsubscribe = bridge.onOpenTarget(drain)
    drain()
    return () => {
      active = false
      unsubscribe()
    }
  }, [mode, bridge, open])

  function crumb(index: number) {
    if (!directory || index === directory.trail.length - 1) return
    if (index < 0) return home()
    navigate({ ...directory, trail: directory.trail.slice(0, index + 1) }, undefined, {
      ...directory.trail[index + 1],
      directory: true,
    })
  }

  useEffect(() => {
    if (mode) return
    let active = true
    bootstrap()
      .then(({ mode: detected, notice }) => {
        if (active) {
          setMode(detected)
          if (notice) setError(notice)
        }
      })
      .catch((err) => {
        if (active) {
          setError(message(err))
          setRootLoading(false)
        }
      })
    return () => {
      active = false
    }
  }, [mode, version])

  useEffect(() => {
    if (!mode) return
    const controller = new AbortController()
    async function loadPlaces() {
      setRootLoading(true)
      setRootError('')
      if (mode === 'desktop') {
        const state = await bridge!.state()
        if (!controller.signal.aborted) {
          setDesktop(state)
          setPlaces(state.favorites.map(localPlace))
        }
      } else if (mode === 'hosted') {
        const root = hostedRoot()
        const roots = await listEntries(root, root.url, controller.signal)
        if (!controller.signal.aborted) {
          setLocked(false)
          setPlaces(
            roots.filter((e) => e.directory).map((e) => ({ ...root, name: e.name, url: e.url })),
          )
        }
      } else setPlaces(placesFromStorage())
    }
    void loadPlaces()
      .catch((err) => {
        if (controller.signal.aborted) return
        if (mode === 'hosted' && isUnauthorized(err)) sessionLost()
        else setRootError(message(err))
      })
      .finally(() => {
        if (!controller.signal.aborted) setRootLoading(false)
      })
    return () => controller.abort()
  }, [bridge, mode, version, sessionLost])

  useEffect(() => {
    if (!directory || !current) return
    const controller = new AbortController()
    setLoading(true)
    setDirError('')
    void listEntries(directory.place, current.url, controller.signal)
      .then((result) => {
        if (controller.signal.aborted) return
        remember(current.url, result)
        setEntries(result)
      })
      .catch((err) => {
        if (controller.signal.aborted) return
        remember(current.url)
        setEntries([])
        if (mode === 'hosted' && isUnauthorized(err)) sessionLost()
        else if (
          mode === 'static' &&
          directory.place.kind === 'webdav' &&
          err instanceof Error &&
          'status' in err &&
          (err.status === 401 || err.status === 403)
        ) {
          const expired = hasDavSession(directory.place.url) && err.status === 401
          if (expired) closeDavSession(directory.place.url)
          clear()
          setSelected(null)
          setExpanded(false)
          setMobilePreview(false)
          setDavChallenge({
            directory,
            notice: expired ? '登录已失效，请重新登录。' : err.status === 403 ? message(err) : '',
          })
        } else setDirError(message(err))
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false)
      })
    return () => controller.abort()
  }, [directory, current, mode, dirVersion, sessionLost, clear, remember, setMobilePreview])

  // Restore offsets only after the real list is mounted. Look up the fresh
  // entry so historical handles never get passed to the preview.
  useLayoutEffect(() => {
    const saved = returning.current
    if (!saved || (directory && (!ready || search.starting))) return
    if (directory && saved.selected && !selected && !pendingFavorite.current) {
      const row = rows.find(({ entry }) => (entry.sourceUrl ?? entry.url) === saved.selected)
      if (row) {
        returnFocus.current = row.entry.url
        setSelected(row.entry)
      } else if (query.recursive && search.scanning) return
    }
    returning.current = null
    if (!pendingFavorite.current) document.querySelector('.file-scroll')?.scrollTo(0, saved.top)
  }, [
    returning,
    directory,
    ready,
    rows,
    selected,
    query.recursive,
    search.starting,
    search.scanning,
  ])

  // Re-resolve favorites and recent files through the listing, including after a fresh WebDAV login.
  useEffect(() => {
    if (!pendingFavorite.current || loading || showDavLogin || dirError) return
    const target = entries.find(
      (e) =>
        !e.directory &&
        (directory?.place.kind === 'local' ? e.name : (e.sourceUrl ?? e.url)) ===
          pendingFavorite.current,
    )
    pendingFavorite.current = null
    if (!target) {
      setError('此目录中已找不到该文件。')
      return
    }
    returnFocus.current = target.url
    setSelected(target)
    setPanePrefs((p) => ({ ...p, preview: true }))
    setMobilePreview(true)
  }, [entries, directory, loading, showDavLogin, dirError, setPanePrefs, setMobilePreview])

  async function run(action: () => Promise<unknown>) {
    if (running.current) return
    running.current = true
    setBusy(true)
    setError('')
    try {
      await action()
      if (bridge) {
        const state = await bridge.state()
        setDesktop(state)
        setPlaces(state.favorites.map(localPlace))
      }
    } catch (err) {
      setError(message(err))
    } finally {
      running.current = false
      setBusy(false)
    }
  }
  function savePlaces(list: Place[]) {
    localStorage.setItem(remoteKey, JSON.stringify(list))
    setPlaces(list)
  }
  function removePlace(p: Place) {
    try {
      savePlaces(places.filter((v) => v.url !== p.url || v.kind !== p.kind))
      resetNavigation()
      if (p.kind === 'webdav') closeDavSession(p.url)
    } catch {
      setError('浏览器无法保存位置，请检查存储权限。')
    }
  }
  function add(address = '') {
    if (!bridge) {
      setAddAddress(address)
      return
    }
    void run(async () => {
      const p = await bridge.openFolder(address || undefined)
      if (p) open(localPlace(p))
    })
  }
  function submitAddress(address: string) {
    try {
      const roots = [
        ...(directory ? [directory.place] : []),
        ...places,
        ...opened,
        ...(desktop?.shares.map(localPlace) ?? []),
      ]
      const next = findDirectory(address, roots)
      if (next) {
        if (next.place !== directory?.place) clear()
        navigate(next)
      } else if (mode === 'hosted') setError('请输入已共享位置内的目录地址。')
      else add(address)
    } catch (err) {
      setError(message(err))
    }
  }
  function enter(row: TreeRow) {
    if (!directory) return
    returnFocus.current = null
    if (!row.entry.directory) {
      setSelected(row.entry)
      setExpanded(true)
      return
    }
    navigate({ ...directory, trail: [...directory.trail, ...row.parents, row.entry] })
  }
  function travel(direction: 'back' | 'forward') {
    if (locked) return
    const previous = history.move(direction)
    if (!previous) return
    if (!previous.directory) return home(previous.section, previous)
    if (previous.directory.place !== directory?.place) clear()
    navigate(previous.directory, undefined, undefined, previous)
  }
  function openRecent(item: RecentItem) {
    void run(async () => {
      const available = [...places, ...opened, ...(desktop?.shares.map(localPlace) ?? [])]
      let next = findDirectory(
        item.folder,
        available.filter((p) => p.kind === item.kind),
      )
      if (!next && item.kind === 'local' && bridge) {
        const location = await bridge.openFolder(item.folder)
        if (!location) return
        const place = localPlace(location)
        setOpened((prev) => [place, ...prev.filter((p) => p.url !== place.url)])
        next = findDirectory(item.folder, [place])
      }
      if (!next) throw new Error('请先重新打开原位置。')
      clear()
      navigate(next)
      pendingFavorite.current = item.file ?? null
    })
  }
  function select(row: TreeRow) {
    if (panes.phone && row.entry.directory) return enter(row)
    returnFocus.current = null
    setSelected(row.entry)
    if (panes.phone) setMobilePreview(true)
  }
  function exitExpanded() {
    returnFocus.current = selected?.url ?? null
    setExpanded(false)
  }
  function closePreview() {
    if (previewFullscreen) void document.exitFullscreen().catch(() => setError('无法退出全屏'))
    exitExpanded()
    panes.setPreview(false)
  }
  useEffect(() => {
    if (previewFullscreen) {
      if (!panes.preview && !expanded) returnFocus.current = selected?.url ?? null
      return
    }
    const url = returnFocus.current
    if (!url || expanded || loading || (panes.phone && panes.preview)) return
    const selector = '[data-entry-url="' + CSS.escape(url) + '"]'
    function focusRow() {
      if (returnFocus.current !== url) return true
      const target = document.querySelector<HTMLButtonElement>(selector)
      if (!target) return false
      target.focus({ preventScroll: true })
      target.scrollIntoView({ block: 'nearest' })
      returnFocus.current = null
      return true
    }
    if (focusRow()) return
    // The row may not exist until the windowed list has scrolled to its saved offset.
    const list = document.querySelector('.file-bands')
    if (!list || !selectedRow) return
    const observer = new MutationObserver(() => {
      if (focusRow()) observer.disconnect()
    })
    observer.observe(list, { childList: true, subtree: true })
    return () => observer.disconnect()
  }, [expanded, loading, selected, rows, panes.phone, panes.preview, previewFullscreen])
  useEffect(() => {
    function shortcut(event: KeyboardEvent) {
      if (event.defaultPrevented) return
      const dialog = document.querySelector('dialog[open]')
      if (
        !locked &&
        !expanded &&
        !dialog &&
        !previewFullscreen &&
        event.altKey &&
        !event.ctrlKey &&
        !event.metaKey &&
        !event.shiftKey &&
        (event.key === 'ArrowLeft' || event.key === 'ArrowRight')
      ) {
        event.preventDefault()
        if (!event.repeat) travel(event.key === 'ArrowLeft' ? 'back' : 'forward')
        return
      }
      if (event.key !== 'Escape') return fullscreenShortcut(event, dialog, setError)
      const full = document.fullscreenElement
      // In Electron, pop just the active fullscreen layer before dismissing its container.
      if (dialog && (!full || !dialog.contains(full))) return
      if (event.repeat) return
      const previewFull = full && full !== document.documentElement
      if (!previewFull && panes.narrow && panes.sources) setDrawer(false)
      else if (!previewFull && expanded) exitExpanded()
      else if (!previewFull && panes.phone && panes.preview) closePreview()
      else if (full) void document.exitFullscreen().catch(() => setError('无法退出全屏'))
      else return
      event.preventDefault()
    }
    window.addEventListener('keydown', shortcut)
    return () => window.removeEventListener('keydown', shortcut)
  })

  const folderEntry = current && { ...current, directory: true }
  const isFavorite = bridge
    ? desktop?.favorites.some((p) => p.url === current?.url)
    : !!(directory && folderEntry && remoteFavorites.find(directory.place, folderEntry))
  const localStars = useMemo(
    () =>
      new Map(
        desktop?.fileFavorites?.filter((item) => item.url).map((item) => [item.url, item.id]),
      ),
    [desktop],
  )
  function renderStar(entry: Entry) {
    if (!directory) return null
    const id = localStars.get(entry.url)
    return (
      <StarButton
        active={bridge ? !!id : !!remoteFavorites.find(directory.place, entry)}
        onClick={() => {
          if (bridge)
            void run(() => (id ? bridge.removeFileFavorite(id) : bridge.addFileFavorite(entry.url)))
          else remoteFavorites.toggle(directory.place, entry)
        }}
      />
    )
  }
  const favorites: FavoriteRow[] = bridge
    ? [
        ...(desktop?.favorites ?? []).map((p) => ({
          id: p.url,
          name: p.name,
          path: p.localPath ?? p.name,
          directory: true,
          open: () => open(localPlace(p)),
          remove: () => void run(() => bridge.setFavorite(p.url, false)),
        })),
        ...(desktop?.fileFavorites ?? []).map((item) => ({
          id: item.id,
          name: item.name,
          path: item.localPath,
          directory: false,
          open: () =>
            void run(async () => {
              const target = await bridge.openFileFavorite(item.id)
              open(localPlace(target.folder), target.file)
            }),
          remove: () => void run(() => bridge.removeFileFavorite(item.id)),
        })),
      ]
    : remoteFavorites.items.map((item) => ({
        id: item.place.kind + item.url,
        name: item.name,
        path: item.url,
        directory: item.directory,
        open: () => {
          try {
            const folder = item.directory ? item.url : new URL('.', item.url).href
            const next = findDirectory(folder, [item.place])
            if (!next) throw new Error('收藏地址不在原位置中。')
            clear()
            navigate(next)
            if (!item.directory) pendingFavorite.current = item.url
          } catch (err) {
            setError(message(err))
          }
        },
        remove: () => remoteFavorites.remove(item),
      }))
  const isShared = desktop?.shares.some((p) => p.url === current?.url)
  function refresh() {
    returnFocus.current = null
    setError('')
    setDavChallenge(null)
    clear()
    setSelected(null)
    setExpanded(false)
    setMobilePreview(false)
    setVersion((v) => v + 1)
    if (directory) setDirVersion((v) => v + 1)
  }
  const modeName = mode === 'desktop' ? '桌面端' : mode === 'hosted' ? '局域网共享' : '网页版'
  const canPreview = !locked && section === 'home' && !showDavLogin
  const temporary = opened.filter((p) => !places.some((f) => f.url === p.url))
  function placeButton(p: Place) {
    return (
      <button
        key={p.kind + p.url}
        className="sidebar-place"
        title={p.localPath ?? p.name}
        aria-current={
          directory?.place.url === p.url && directory.place.kind === p.kind ? 'page' : undefined
        }
        onClick={() => open(p)}
      >
        <Folder size={16} />
        <span>{p.name}</span>
      </button>
    )
  }
  const sidebar = (
    <>
      <h2 className="sidebar-label">数据源</h2>
      <button
        className="nav-item"
        aria-label="所有位置"
        aria-current={section === 'home' ? 'page' : undefined}
        onClick={() => home()}
      >
        {bridge ? <HardDrive /> : <Globe2 />}
        <span>
          <strong>{bridge ? '本地文件' : mode === 'hosted' ? '共享位置' : '所有位置'}</strong>
          <small>{bridge ? '此电脑' : mode === 'hosted' ? '局域网' : 'HTTP · WebDAV'}</small>
        </span>
      </button>
      {!locked && mode && (
        <button
          className="nav-item"
          aria-label="我的收藏"
          aria-current={section === 'favorites' ? 'page' : undefined}
          onClick={() => home('favorites')}
        >
          <Star />
          <span>
            <strong>我的收藏</strong>
            <small>{favorites.length} 项 · 文件和文件夹</small>
          </span>
        </button>
      )}
      {bridge && (
        <button
          className="nav-item"
          aria-current={section === 'sharing' ? 'page' : undefined}
          onClick={() => home('sharing')}
        >
          <Share2 />
          <span>
            <strong>共享管理</strong>
            <small>{desktop?.server ? '服务运行中' : '服务已停止'}</small>
          </span>
        </button>
      )}
      {!locked && mode && (
        <button
          className="nav-item"
          aria-label="浏览历史"
          aria-current={section === 'history' ? 'page' : undefined}
          onClick={() => home('history')}
        >
          <History />
          <span>
            <strong>浏览历史</strong>
            <small>最近打开 · {recent.items.length} 项</small>
          </span>
        </button>
      )}
      <h2 className="sidebar-label">
        {bridge ? '收藏的文件夹' : mode === 'hosted' ? '共享文件夹' : '已添加的位置'}
      </h2>
      {places.map(placeButton)}
      {!places.length && <small className="sidebar-empty">暂无位置</small>}
      {temporary.length > 0 && (
        <>
          <h2 className="sidebar-label">本次打开</h2>
          {temporary.map(placeButton)}
        </>
      )}
      {desktop && desktop.shares.length > 0 && (
        <>
          <h2 className="sidebar-label">已共享</h2>
          {desktop.shares.map((p) => placeButton(localPlace(p)))}
        </>
      )}
    </>
  )
  const inspector = !canPreview ? null : file ? (
    <Preview
      observed={observed}
      preferences={panes.prefs.viewer}
      onCheckerboard={(checkerboard) =>
        panes.set((p) => ({ ...p, viewer: { ...p.viewer, checkerboard } }))
      }
      entry={file}
      entries={visibleEntries}
      directoryEntries={directoryEntries}
      star={renderStar(file)}
      suspended={!!feed}
      expanded={expanded}
      onExpand={() => (expanded ? exitExpanded() : setExpanded(true))}
      onSelect={setSelected}
      onClose={closePreview}
    />
  ) : (
    <FolderPreview
      name={selected?.name ?? current?.name}
      selected={selected}
      count={
        selected
          ? selectedRow?.branch?.children?.length
          : current && !loading
            ? entries.length
            : undefined
      }
      canExpand={!search.active && (!!selectedRow || entries.some((e) => e.directory))}
      scanning={tree.scanning}
      onExpand={(depth) =>
        void tree.expandLevels(selectedRow ? [selectedRow.entry] : entries, depth)
      }
      onStop={tree.stop}
      onEnter={() => {
        if (selectedRow) enter(selectedRow)
      }}
      onClose={closePreview}
    />
  )
  return (
    <div className="app-shell">
      <header className="titlebar" inert={expanded}>
        <button className="brand" aria-label="返回首页" onClick={() => home()}>
          <span className="brand-mark">v</span>
          <span>
            <strong>view</strong>
            <small>Browser is only you have</small>
          </span>
        </button>
        <div className="title-actions">
          <span className="mode-name">
            <Monitor size={14} />
            {modeName}
          </span>
          {canPreview && file && !panes.preview && !expanded && !previewFullscreen && (
            <FullscreenButton scope="preview" />
          )}
          <FullscreenButton scope="app" />
          <button
            className="settings-launch"
            aria-label="设置"
            title="设置（Ctrl + ,）"
            disabled={!canConfigure}
            onClick={() => setSettingsOpen(true)}
          >
            <Settings2 />
            设置
          </button>
        </div>
      </header>
      <div className="explorer">
        <div inert={expanded}>
          <ExplorerTools
            key={current?.url ?? section}
            directory={directory}
            desktop={!!bridge}
            hosted={mode === 'hosted'}
            busy={busy || !mode}
            locked={locked}
            sources={panes.sources}
            preview={panes.preview}
            canPreview={canPreview}
            onSources={panes.toggleSources}
            onPreview={() => panes.setPreview(!panes.preview)}
            onAdd={() => add()}
            onAddress={submitAddress}
            onBack={!locked && history.canBack ? () => travel('back') : undefined}
            onForward={!locked && history.canForward ? () => travel('forward') : undefined}
            onUp={() => crumb((directory?.trail.length ?? 1) - 2)}
            onRefresh={refresh}
            onOpenFile={() =>
              void run(async () => {
                const target = await bridge?.openFile()
                if (target) open(localPlace(target.folder), target.file)
              })
            }
          />
        </div>
        {error && (
          <div className="error" role="alert">
            <CircleAlert size={16} />
            <span>{error}</span>
            <button className="icon-btn" aria-label="关闭提示" onClick={() => setError('')}>
              <X />
            </button>
          </div>
        )}
        <Panes
          layout={panes}
          expanded={expanded}
          sidebar={sidebar}
          preview={inspector}
          fileSelected={!!file}
          previewFullscreen={previewFullscreen}
        >
          <header className="pane-heading">
            <div className="heading-text">
              <small>{directory ? '当前位置' : modeName}</small>
              {directory ? (
                <nav className="breadcrumbs" aria-label="当前位置">
                  {directory.trail.map((c, i) => (
                    <span className="crumb" key={c.url}>
                      {i > 0 && <ChevronRight size={13} />}
                      <button
                        title={c.name}
                        aria-current={i === directory.trail.length - 1 ? 'page' : undefined}
                        onClick={() => crumb(i)}
                      >
                        {c.name}
                      </button>
                    </span>
                  ))}
                </nav>
              ) : (
                <h1>
                  {locked
                    ? '访问共享位置'
                    : section === 'sharing'
                      ? '共享管理'
                      : section === 'favorites'
                        ? '我的收藏'
                        : section === 'history'
                          ? '浏览历史'
                          : '文件位置'}
                </h1>
              )}
            </div>
            {directory && !showDavLogin && (
              <div className="view-controls" role="group" aria-label="文件视图">
                {(
                  [
                    ['list', '列表视图', '树形列表', ListTree],
                    ['grid', '网格视图', '缩略图网格', Grid2X2],
                    ['masonry', '瀑布流视图', '瀑布流缩略图', LayoutDashboard],
                  ] as const
                ).map(([layout, label, title, Icon]) => (
                  <button
                    key={layout}
                    className="icon-btn"
                    aria-label={label}
                    title={title}
                    aria-pressed={panes.prefs.layout === layout}
                    onClick={() => panes.set((p) => ({ ...p, layout }))}
                  >
                    <Icon />
                  </button>
                ))}
              </div>
            )}
          </header>
          {directory && current && !showDavLogin && (
            <div className="directory-actions">
              <button
                className="btn feed-launch"
                disabled={loading || !!dirError}
                onClick={() => {
                  setError('')
                  setFeed({
                    start: file
                      ? asMedia(
                          {
                            entry: file,
                            siblings: directoryEntries,
                            folder: parent?.name ?? current.name,
                          },
                          observed,
                        )
                      : null,
                  })
                }}
              >
                <Clapperboard />
                媒体流
              </button>
              <button
                className="btn"
                disabled={busy}
                title={isFavorite ? '取消收藏当前文件夹' : '收藏当前文件夹'}
                aria-pressed={!!isFavorite}
                onClick={() =>
                  bridge
                    ? void run(() => bridge.setFavorite(current.url, !isFavorite))
                    : remoteFavorites.toggle(directory.place, folderEntry!)
                }
              >
                <Star fill={isFavorite ? 'currentColor' : 'none'} />
                {isFavorite ? '已收藏' : '收藏'}
              </button>
              {bridge && (
                <button
                  className="btn"
                  disabled={busy}
                  aria-pressed={!!isShared}
                  onClick={() => void run(() => bridge.setShared(current.url, !isShared))}
                >
                  <Share2 />
                  {isShared ? '已共享' : 'HTTP 共享'}
                </button>
              )}
              {directory.place.kind === 'webdav' && (
                <button
                  className="btn"
                  disabled={loading}
                  onClick={() => {
                    const authenticated = hasDavSession(directory.place.url)
                    clear()
                    setEntries([])
                    setSelected(null)
                    setExpanded(false)
                    setMobilePreview(false)
                    if (authenticated) {
                      closeDavSession(directory.place.url)
                      setLoading(true)
                      setDirVersion((v) => v + 1)
                    } else setDavChallenge({ directory, notice: '' })
                  }}
                >
                  <Link />
                  {hasDavSession(directory.place.url) ? '退出登录' : '登录 WebDAV'}
                </button>
              )}
              {thumbnailZoom.controls}
            </div>
          )}
          {directory && !showDavLogin && !locked && (
            <FileFilters query={query} change={changeQuery} search={search} />
          )}
          <div className="file-scroll" ref={thumbnailZoom.setScroll} key={current?.url ?? section}>
            {locked && (
              <form
                className="login-panel"
                onSubmit={(e) => {
                  e.preventDefault()
                  void run(async () => {
                    await authenticate({ key })
                    setKey('')
                    setVersion((v) => v + 1)
                  })
                }}
              >
                <KeyRound size={26} />
                <h2>输入访问密钥</h2>
                <label className="field">
                  访问密钥
                  <input
                    autoFocus
                    required
                    value={key}
                    type="password"
                    onChange={(e) => setKey(e.target.value)}
                    autoComplete="current-password"
                  />
                </label>
                <button className="btn primary" disabled={busy}>
                  打开共享位置
                  <ArrowRight size={16} />
                </button>
              </form>
            )}
            {!locked && !mode && (
              <p className="status">{rootLoading ? '正在加载…' : '请刷新后重试。'}</p>
            )}
            {!locked && mode && section === 'sharing' && desktop && (
              <Sharing state={desktop} busy={busy} run={run} />
            )}
            {!locked && mode && section === 'favorites' && <Favorites items={favorites} />}
            {!locked && mode && section === 'history' && (
              <Recent
                items={recent.items}
                onOpen={openRecent}
                onRemove={recent.remove}
                onClear={() => {
                  recent.clear()
                  resetNavigation()
                  clearProgress()
                  clearViews()
                }}
              />
            )}
            {!locked &&
              mode &&
              !directory &&
              section === 'home' &&
              (rootLoading ? (
                <p className="status">正在读取位置…</p>
              ) : rootError ? (
                <Empty icon={<CircleAlert />} title="无法读取位置" description={rootError}>
                  <button className="btn" onClick={refresh}>
                    重试
                  </button>
                </Empty>
              ) : (
                <Home mode={mode} places={places} onOpen={open} onRemove={removePlace} />
              ))}
            {directory && current && showDavLogin && davChallenge && (
              <DavLogin
                key={current.url}
                place={directory.place}
                url={current.url}
                notice={davChallenge.notice}
                onSuccess={(result) => {
                  remember(current.url, result)
                  setEntries(result)
                  setLoading(false)
                  setDirError('')
                  setDavChallenge(null)
                }}
              />
            )}
            {directory &&
              !locked &&
              !showDavLogin &&
              (loading ? (
                <p className="status">正在读取目录…</p>
              ) : dirError ? (
                <Empty icon={<CircleAlert />} title="无法读取目录" description={dirError}>
                  <button className="btn" onClick={refresh}>
                    重试
                  </button>
                </Empty>
              ) : rows.length ? (
                <Files
                  order={query}
                  sortBy={(sort) =>
                    changeQuery({
                      ...query,
                      sort,
                      descending: query.sort === sort && !query.descending,
                    })
                  }
                  thumbnailVersion={
                    thumbnails && [thumbnails.format, thumbnails.size, thumbnails.quality].join('-')
                  }
                  rows={rows}
                  renderStar={renderStar}
                  layout={panes.prefs.layout}
                  galleries={galleries}
                  gridZoom={panes.prefs.sizes.grid}
                  zoomAnchor={thumbnailZoom.anchor}
                  columns={thumbnailZoom.columns}
                  selected={selected?.url ?? null}
                  onSelect={select}
                  onOpen={enter}
                  allowOriginalThumbnails={mode === 'static'}
                  onToggle={(row) => {
                    if (
                      row.branch?.open &&
                      selectedRow?.parents.some((p) => p.url === row.entry.url)
                    )
                      setSelected(row.entry)
                    tree.toggle(row.entry)
                  }}
                />
              ) : (
                <Empty
                  icon={<FolderOpen />}
                  title={
                    search.scanning ? '正在搜索…' : search.active ? '没有匹配的文件' : '空文件夹'
                  }
                />
              ))}
          </div>
        </Panes>
        <footer className="statusbar" inert={expanded}>
          <span>
            {section === 'favorites'
              ? favorites.length + ' 项收藏'
              : section === 'history'
                ? recent.items.length + ' 条记录'
                : section === 'sharing'
                  ? '共享管理'
                  : directory
                    ? entries.length + ' 个项目'
                    : places.length + ' 个位置'}
          </span>
          {!search.active && tree.rows.length > entries.length && (
            <span>展开后 {tree.rows.length} 项</span>
          )}
          {selected && <span className="selection">已选择 {selected.name}</span>}
          {tree.scanning && (
            <button className="text-btn" onClick={tree.stop}>
              停止展开
            </button>
          )}
          <span className="readonly">只读</span>
        </footer>
      </div>
      {feed && directory && current && (
        <MediaFeed
          observed={observed}
          preferences={panes.prefs.viewer}
          place={directory.place}
          root={current}
          entries={entries}
          start={feed.start}
          renderStar={renderStar}
          onClose={() => setFeed(null)}
          onUnauthorized={sessionLost}
          error={error}
        />
      )}
      {settingsOpen && (
        <Settings
          preferences={panes.prefs}
          desktop={desktop}
          hosted={mode === 'hosted'}
          onClose={() => setSettingsOpen(false)}
          onSave={async (prefs, next) => {
            if (
              bridge &&
              next &&
              (next.format !== thumbnails?.format ||
                next.size !== thumbnails?.size ||
                next.quality !== thumbnails?.quality ||
                next.cacheLimitMB !== thumbnails?.cacheLimitMB)
            ) {
              const saved = await bridge.setThumbnailSettings(next)
              setDesktop((state) => state && { ...state, thumbnailSettings: saved })
            }
            panes.set(prefs)
          }}
        />
      )}
      {addAddress !== null && (
        <AddLocation
          initialAddress={addAddress}
          onClose={() => setAddAddress(null)}
          onSave={(p) => {
            const existing = places.findIndex((v) => v.url === p.url && v.kind === p.kind)
            savePlaces(
              existing < 0 ? [...places, p] : places.map((v, i) => (i === existing ? p : v)),
            )
            setAddAddress(null)
            open(p)
          }}
        />
      )}
    </div>
  )
}
