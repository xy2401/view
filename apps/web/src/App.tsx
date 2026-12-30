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
  LocateFixed,
  Share2,
  Star,
  Trash2,
  X,
} from 'lucide-react'
import { useOffline } from './browser/Offline'
import {
  droppedFiles,
  mountFiles,
  mountMediaLink,
  forgetBrowser,
  isVirtual,
  type Input,
} from './sources/browserFiles'
import { siteAddress, sitePlace, packageFolder, forgetSite } from './sources/sites'
import { ExplorerTools, FolderPreview } from './browser/ExplorerTools'
import { FolderStatus } from './browser/FolderOverview'
import { Panes, usePanes } from './browser/Panes'
import { useThumbnailZoom } from './browser/ThumbnailZoom'
import { usePreparation } from './browser/usePreparation'
import { processed, useThumbnailBuild } from './settings/useThumbnailBuild'
import { ChooseCover } from './browser/FolderCover'
import { DirectoryTree } from './browser/DirectoryTree'
import { addressOf, findDirectory, type Directory } from './browser/navigation'
import { useTree, type TreeRow } from './browser/useTree'
import { FileFilters, useFileSearch } from './browser/FileFilters'
import { useWorkspace, loadWorkspace, clearWorkspace } from './browser/workspace'
import { useBrowseHistory, clearViews, type Visit, type Section } from './browser/useBrowseHistory'
import { useRecent, Recent, type RecentItem } from './browser/Recent'
import { clearProgress } from './viewers/progress'
import { clearImageRatios } from './sources/imageDimensions'
import { readFolder, savedFolder, forgetFolder, saveFolder, clearFolders, folderError } from './sources/folder'
import { archiveFolder, isArchive, parentSelection, archiveSource } from './sources/archive'
import { setPhotoLimit, clearPhotos } from './viewers/photoCache'
import { initialQuery, ObservedKinds, type FileQuery } from './sources/fileQuery'
import {
  listEntries,
  networkPlace,
  normalizeRemoteUrl,
  type DesktopState,
  type Entry,
  type Place,
} from './sources'
import { FileMenu, menuPosition, type FileMenuTarget, type FolderMenuTarget } from './browser/FileMenu'
import { Files, groupForMasonry } from './browser/Files'
import {
  FavoriteMenu,
  Favorites,
  StarButton,
  useRemoteFavorites,
  type FavoriteMenuHandler,
  type FavoriteMenuTarget,
  type FavoriteRow,
} from './browser/Favorites'
import { MediaFeed } from './viewers/MediaFeed'
import { fullscreenShortcut, useFullscreen } from './viewers/FullscreenButton'
import { asMedia, type FeedItem } from './viewers/useMediaFeed'
import { AddLocation } from './locations/AddLocation'
import { DavLogin } from './locations/DavLogin'
import { closeDavSession, hasDavSession } from './sources/davSession'
import { Sharing } from './locations/Sharing'
import { Preview } from './viewers/Preview'
import { PageCount } from './viewers/PageCount'
import { Settings } from './settings/Settings'
import { setBar, type ViewerPreferences } from './settings/preferences'

type Mode = 'static' | 'hosted' | 'desktop'
type Crumb = Directory['trail'][number]
const remoteKey = 'view.remote-locations.v1'

function belongsTo(directory: Directory | null, place: Place) {
  return directory?.place.url === place.url && directory.place.kind === place.kind
}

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
          (p.kind === 'autoindex' || p.kind === 'webdav' || p.kind === 'site'),
      )
      .flatMap((p) => {
        try {
          const url = p.kind === 'site' ? siteAddress(p.url) : normalizeRemoteUrl(p.url)
          return url ? [{ name: p.name, kind: p.kind, url }] : []
        } catch {
          return []
        }
      })
  } catch {
    return []
  }
}
function message(err: unknown) {
  return err instanceof Error
    ? err.message.replace(/^Error invoking remote method 'view:openFolderAddress': Error: /, '')
    : '操作失败，请重试。'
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
  if (p.kind === 'site') return '虚拟书架'
  return p.kind === 'local' ? '本地文件夹' : p.kind === 'webdav' ? 'WebDAV' : 'HTTP autoindex'
}
function Home({
  places,
  mode,
  onOpen,
  onRemove,
  onMenu,
}: {
  places: Place[]
  mode: Mode
  onOpen: (p: Place) => void
  onRemove: (p: Place) => void
  onMenu?: FavoriteMenuHandler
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
        <div
          className="location-card"
          key={p.kind + p.url}
          onContextMenu={(event) => onMenu?.(event, p.url)}
        >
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
  // Only a tree click or an explicit locate request moves the sidebar.
  const [treeSelection, setTreeSelection] = useState<Directory | null>(null)
  const [section, setSection] = useState<Section>('home')
  const [entries, setEntries] = useState<Entry[]>([])
  const [query, setQuery] = useState(initialQuery)
  const [loading, setLoading] = useState(true)
  const [reading, setReading] = useState<number | null>(null)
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
  const [listedVersion, setListedVersion] = useState(0)
  const [busy, setBusy] = useState(false)
  const running = useRef(false)
  const [addAddress, setAddAddress] = useState<string | null>(null)
  const [menu, setMenu] = useState<FileMenuTarget | FolderMenuTarget | FavoriteMenuTarget | null>(null)
  const [selected, setSelected] = useState<Entry | null>(null)
  const [feed, setFeed] = useState<{
    start: FeedItem | null
    folder?: Entry
    items?: Entry[]
  } | null>(null)
  const pendingFavorite = useRef<string | null>(null)
  const nativeTarget = useRef<Entry | null>(null)
  const remoteFavorites = useRemoteFavorites(mode === 'hosted', setError)
  const [expanded, setExpanded] = useState(false)
  const previewFullscreen = useFullscreen('preview')
  const [opened, setOpened] = useState<Place[]>([])
  const returnFocus = useRef<string | null>(null)
  const panes = usePanes()
  const bridge = window.viewDesktop
  const browsing = panes.prefs.viewer.browsing
  useEffect(() => {
    setPhotoLimit(browsing.memoryMB)
  }, [browsing.memoryMB])
  useEffect(() => {
    void bridge?.setThumbnailWorkers?.(browsing.workers).catch(() => {})
  }, [bridge, browsing.workers])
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
  const profile = thumbnails && [thumbnails.format, thumbnails.size, thumbnails.quality].join('-')
  const cacheBuild = useThumbnailBuild(browsing.coverRules)
  const build = cacheBuild.progress
  const preparation = usePreparation(
    directory?.place,
    current?.url,
    entries,
    panes.prefs.layout,
    browsing,
    profile,
    ready && reading === null && !cacheBuild.running,
    !!feed || expanded || previewFullscreen,
  )
  const history = useBrowseHistory(
    { directory, section, query, layout: panes.prefs.layout },
    selected,
    ready,
  )
  const { leave, returning, reset: resetNavigation } = history
  const sessionLost = useCallback(() => {
    clearFolders()
    clearPhotos()
    resetNavigation()
    pendingFavorite.current = null
    setFeed(null)
    setSection('home')
    setLocked(true)
    setPlaces([])
    setDirectory(null)
    setTreeSelection(null)
    setSelected(null)
    setExpanded(false)
    setMobilePreview(false)
    setEntries([])
    setRootLoading(false)
  }, [setMobilePreview, resetNavigation])
  const sortingMetadata = query.sort === 'size' || query.sort === 'modified'
  const tree = useTree(
    directory?.place,
    entries,
    sessionLost,
    reading !== null && sortingMetadata ? initialQuery : query,
  )
  const observed = useMemo(() => new ObservedKinds(), [directory, dirVersion, showDavLogin])
  const search = useFileSearch(
    directory?.place,
    current?.url,
    entries,
    listedVersion,
    tree.rows,
    query,
    observed,
    sessionLost,
  )
  const rows = search.rows
  const remoteFolder = !!bridge && directory?.place.kind === 'autoindex'
  const virtual = isVirtual(directory?.place) || remoteFolder
  const inArchive = !!(current?.archiveRoot || current?.archiveMember || entries[0]?.archiveMember)
  const galleries = useMemo(
    () =>
      panes.prefs.layout === 'masonry'
        ? groupForMasonry(rows, mode === 'static' || virtual || inArchive, directory?.place)
        : null,
    [panes.prefs.layout, rows, mode, virtual, inArchive, directory?.place],
  )
  const thumbnailZoom = useThumbnailZoom(
    directory && !showDavLogin ? panes.prefs.layout : 'list',
    galleries?.columnLimit ?? 0,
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
  // Temporary HTTP roots are unavailable on restart. Preserve the last local workspace.
  const rememberLocation = ready && !remoteFolder
  useWorkspace(
    mode,
    panes.prefs.restore,
    rememberLocation && reading === null,
    { directory, layout: panes.prefs.layout, query },
    selected,
    selectedRow?.parents,
  )
  const recent = useRecent(mode, directory, file, selectedRow, rememberLocation)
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
    setReading(null)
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
          visit?.query ??
          (target ? undefined : saved.query) ?? {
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
      nativeTarget.current = target ?? null
      setDavChallenge(null)
      setSelected(target ?? fromChild ?? null)
      setExpanded(false)
      const cached =
        next.place.kind === 'local' ? savedFolder(next.place, next.trail.at(-1)!.url) : undefined
      setEntries(cached ?? [])
      setReading(null)
      setError('')
      setDirError('')
      setLoading(!cached)
    },
    [leave, stop, setDrawer, setMobilePreview, setPanePrefs],
  )

  const open = useCallback(
    (p: Place, file?: Entry, trail: Crumb[] = [p]) => {
      clear()
      if (
        p.kind === 'local' ||
        p.kind === 'browser' ||
        (window.viewDesktop && (p.kind === 'site' || p.kind === 'autoindex'))
      )
        setOpened((prev) => [p, ...prev.filter((x) => x.url !== p.url)])
      if (file && isArchive(p, file)) navigate({ place: p, trail: [...trail, archiveFolder(file)] })
      else navigate({ place: p, trail }, file)
    },
    [clear, navigate],
  )

  const offline = useOffline(mode, open, setError)
  function importFiles(input: Input[]) {
    const { root, target } = mountFiles(input)
    open(root, target)
  }
  function closeSession(p: Place) {
    if (directory?.place.url === p.url) home()
    if (belongsTo(treeSelection, p)) setTreeSelection(null)
    setOpened((all) => all.filter((item) => item.url !== p.url))
    resetNavigation()
    clearFolders()
    clearPhotos()
    forgetBrowser(p)
  }
  const openBranch = useCallback(
    (next: Directory) => {
      setTreeSelection(next)
      if (directory && belongsTo(directory, next.place)) {
        if (next.trail.at(-1)?.url === current?.url && ready) {
          setDrawer(false)
          return
        }
        navigate({ place: directory.place, trail: next.trail })
      } else open(next.place, undefined, next.trail)
    },
    [directory, current, ready, setDrawer, navigate, open],
  )

  const [nativeReady, setNativeReady] = useState(!bridge)
  const startup = useRef(true)
  useEffect(() => {
    if (!mode || !nativeReady || rootLoading || locked || !startup.current) return
    if (directory || !panes.prefs.restore || section !== 'home') {
      startup.current = false
      return
    }
    let active = true
    void loadWorkspace(mode, places).then((visit) => {
      if (!active || !startup.current) return
      startup.current = false
      if (!visit?.directory) return
      const { place } = visit.directory
      if (place.kind === 'local') setOpened([place])
      navigate(visit.directory, undefined, undefined, visit)
    })
    return () => {
      active = false
    }
  }, [
    mode,
    nativeReady,
    rootLoading,
    locked,
    directory,
    section,
    places,
    panes.prefs.restore,
    navigate,
  ])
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
            startup.current = false
            open(localPlace(target.folder), target.file)
            setVersion((v) => v + 1)
          }
        })
        .catch((err) => {
          if (active) setError(message(err))
        })
        .finally(() => {
          if (active) setNativeReady(true)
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
    navigate(
      { ...directory, trail: directory.trail.slice(0, index + 1) },
      undefined,
      parentSelection(directory.trail[index + 1]),
    )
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
          if (state.appDirectory?.warning) setError(state.appDirectory.warning)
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
    const old = savedFolder(directory.place, current.url)
    setLoading(!(directory.place.kind === 'local' && old))
    setReading(null)
    setDirError('')
    void readFolder(directory.place, current.url, controller.signal, (partial, count) => {
      if (controller.signal.aborted || (sortingMetadata && count < partial.length)) return
      setReading(count === partial.length ? null : count)
      setEntries(partial)
      setLoading(false)
    })
      .then((result) => {
        if (controller.signal.aborted) return
        remember(current.url, result)
        setEntries(result)
        // An unchanged root can still have changed descendants. Rescan once the new listing is ready.
        setListedVersion(dirVersion)
        if (old && result !== old)
          setSelected((entry) => {
            if (!entry || !old.some((e) => e.url === entry.url)) return entry
            return result.find((e) => e.url === entry.url) ?? null
          })
      })
      .catch((err) => {
        if (controller.signal.aborted) return
        forgetFolder(directory.place, current.url)
        // An explicitly opened local file may still be readable when its
        // parent directory cannot be listed.
        if (old) {
          setSelected((entry) => (entry === nativeTarget.current ? entry : null))
          if (!nativeTarget.current) {
            setExpanded(false)
            clearPhotos()
          }
        }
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
          setTreeSelection((previous) => (belongsTo(previous, directory.place) ? null : previous))
          clearFolders()
          clearPhotos()
          clear()
          setSelected(null)
          setExpanded(false)
          setMobilePreview(false)
          setDavChallenge({
            directory,
            notice: expired ? '登录已失效，请重新登录。' : err.status === 403 ? message(err) : '',
          })
        } else setDirError(folderError(err))
      })
      .finally(() => {
        if (!controller.signal.aborted) {
          setLoading(false)
          setReading(null)
        }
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
    if (running.current) return false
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
      return true
    } catch (err) {
      setError(message(err))
      return false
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
      if (belongsTo(treeSelection, p)) setTreeSelection(null)
      resetNavigation()
      clearFolders()
      clearPhotos()
      if (p.kind === 'webdav') closeDavSession(p.url)
      if (p.kind === 'site') forgetSite(p.url, true)
    } catch {
      setError('浏览器无法保存位置，请检查存储权限。')
    }
  }
  function add() {
    if (!bridge) {
      setAddAddress('')
      return
    }
    void run(async () => {
      const p = await bridge.openFolder()
      if (p) open(localPlace(p))
    })
  }
  async function submitAddress(raw: string) {
    try {
      const address = raw.replace(/^"(.+)"$/, '$1')
      const link = mode !== 'hosted' && mountMediaLink(address)
      if (link) {
        if (bridge?.openPlaylistAddress && /\.m3u8$/i.test(link.target.name)) {
          try {
            link.target.playlistSession = await bridge.openPlaylistAddress(raw)
          } catch (error) {
            forgetBrowser(link.root)
            throw error
          }
        }
        open(link.root, link.target)
        return true
      }
      const source = mode !== 'hosted' && siteAddress(address)
      if (source) {
        return run(async () => {
          const site = await sitePlace(source)
          if (!bridge && !places.some((p) => p.url === source)) savePlaces([...places, site])
          open(site)
        })
      }
      const roots = [
        ...(directory ? [directory.place] : []),
        ...places,
        ...opened,
        ...(desktop?.shares.map(localPlace) ?? []),
      ]
      function visit(next: Directory) {
        if (next.place !== directory?.place) clear()
        navigate(next)
      }
      if (bridge && !/^https?:\/\//i.test(address)) {
        if (directory && address === addressOf(directory)) return true
        // Validate even children of known roots before changing the current view.
        return run(async () => {
          const { file, ...folder } = await bridge.openFolderAddress(raw)
          const existing = findDirectory(folder.localPath, roots)
          if (existing && !file) visit(existing)
          else open(existing?.place ?? localPlace(folder), file, existing?.trail)
        })
      }
      const next = findDirectory(address, roots)
      if (next) visit(next)
      else if (mode === 'hosted') {
        throw new Error('请输入已共享位置内的目录地址。')
      } else if (!bridge) {
        setAddAddress(address)
      } else {
        const url = normalizeRemoteUrl(address)
        open({ kind: 'autoindex', name: new URL(url).host, url })
      }
      return true
    } catch (err) {
      setError(message(err))
      return false
    }
  }
  function enter(row: TreeRow) {
    if (!directory) return
    returnFocus.current = null
    if (isArchive(directory.place, row.entry)) {
      navigate({ ...directory, trail: [...directory.trail, ...row.parents, archiveFolder(row.entry)] })
      return
    }
    if (row.entry.bookRoot && directory.place.kind === 'site') {
      void run(async () => {
        const book = await packageFolder(directory.place, row.entry)
        navigate({ ...directory, trail: [...directory.trail, ...row.parents, book] })
      })
      return
    }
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
      if (item.file) setQuery(initialQuery)
      pendingFavorite.current = item.file ?? null
    })
  }
  function select(row: TreeRow) {
    if (panes.phone && (row.entry.directory || isArchive(directory?.place, row.entry))) return enter(row)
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
  const showFavoriteMenu = useCallback<FavoriteMenuHandler>((event, id) => {
    // A tree can also contain temporary locations and unpinned subfolders.
    if (desktop && !desktop.favorites.some((p) => p.url === id) &&
        !desktop.fileFavorites?.some((item) => item.id === id)) return
    setMenu({ favoriteId: id, ...menuPosition(event) })
  }, [desktop])
  async function removeFolderFavorite(url: string) {
    if (!bridge || !(await run(() => bridge.setFavorite(url, false)))) return
    const failed = dirError && current?.url === url && !file
    if (failed || directory?.place.url !== url) {
      setOpened((all) => all.filter((p) => p.url !== url))
      setTreeSelection((previous) => previous?.place.url === url ? null : previous)
    }
    if (failed) home()
  }
  function toggleStar(entry: Entry) {
    if (!directory) return
    if (!bridge) return remoteFavorites.toggle(directory.place, entry)
    if (entry.directory) {
      const pinned = desktop?.favorites.some((p) => p.url === entry.url)
      if (pinned) void removeFolderFavorite(entry.url)
      else void run(() => bridge.setFavorite(entry.url, true))
    } else {
      const id = localStars.get(entry.url)
      void run(() => (id ? bridge.removeFileFavorite(id) : bridge.addFileFavorite(entry.url)))
    }
  }
  function renderStar(entry: Entry) {
    if (!directory || virtual || (bridge && entry.archiveMember)) return null
    const id = localStars.get(entry.url)
    return (
      <StarButton
        active={bridge ? !!id : !!remoteFavorites.find(directory.place, entry)}
        onClick={() => toggleStar(entry)}
      />
    )
  }
  const bookmarks: FavoriteRow[] = bridge
    ? [
        ...(desktop?.favorites ?? []).map((p) => ({
          id: p.url,
          name: p.name,
          path: p.localPath ?? p.name,
          directory: true,
          open: () => open(localPlace(p)),
          remove: () => void removeFolderFavorite(p.url),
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
            if (!item.directory) {
              setQuery(initialQuery)
              pendingFavorite.current = item.url
            }
          } catch (err) {
            setError(message(err))
          }
        },
        remove: () => remoteFavorites.remove(item),
      }))
  const favorites = [...offline.rows, ...bookmarks]
  const isShared = desktop?.shares.some((p) => p.url === current?.url)
  function refresh() {
    if (directory?.place.kind === 'site' && !current?.url.includes('#opf='))
      forgetSite(directory.place.url)
    if (
      directory &&
      current &&
      directory.place.kind === 'local' &&
      ready &&
      savedFolder(directory.place, current.url) === entries
    ) {
      setError('')
      setVersion((v) => v + 1)
      setDirVersion((v) => v + 1)
      tree.refreshOpen()
      return
    }
    if (directory && current) forgetFolder(directory.place, current.url)
    clearPhotos()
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
  const shared = useMemo(() => desktop?.shares.map(localPlace) ?? [], [desktop])
  const temporary = opened.filter(
    (p) => !places.some((f) => f.url === p.url) && !shared.some((s) => s.url === p.url),
  )
  const canLocate =
    !showDavLogin &&
    [places, temporary, shared].some((group) => group.some((p) => belongsTo(directory, p)))
  function placeTree(p: Place) {
    const samePlace = belongsTo(directory, p)
    const active = samePlace && !showDavLogin
    const authenticated = p.kind === 'webdav' && hasDavSession(p.url)
    return (
      <DirectoryTree
        key={JSON.stringify([p.kind, p.url, authenticated, samePlace && showDavLogin])}
        place={p}
        visible={panes.sources}
        trail={belongsTo(treeSelection, p) ? treeSelection?.trail : undefined}
        currentUrl={active ? current?.url : undefined}
        entries={active && ready ? entries : undefined}
        error={active ? dirError : undefined}
        branches={active ? tree.branches : undefined}
        onOpen={openBranch}
        onMenu={bridge ? showFavoriteMenu : undefined}
        onUnauthorized={sessionLost}
      />
    )
  }
  const sidebar = (
    <>
      <div className="sidebar-heading">
        <h2 className="sidebar-label">数据源</h2>
        {directory && canLocate && (
          <button
            className="locate-folder"
            aria-label="定位当前目录"
            title="在左侧目录树中定位当前目录"
            onClick={() => {
              // A second click must reveal the same folder even after collapsing or scrolling.
              setTreeSelection({ place: directory.place, trail: [...directory.trail] })
            }}
          >
            <LocateFixed />
            定位
          </button>
        )}
      </div>
      <button
        className="nav-item"
        aria-label="所有位置"
        aria-current={section === 'home' && !directory ? 'page' : undefined}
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
      {places.map(placeTree)}
      {!places.length && <small className="sidebar-empty">暂无位置</small>}
      {temporary.length > 0 && (
        <>
          <h2 className="sidebar-label">本次打开</h2>
          {temporary.map((p) =>
            p.kind === 'browser' || p.kind === 'site' || p.kind === 'autoindex' ? (
              <div className="session-tree" key={p.url}>
                {placeTree(p)}
                <button
                  className="icon-btn"
                  aria-label={'关闭位置 ' + p.name}
                  title="关闭位置"
                  onClick={() => closeSession(p)}
                >
                  <X />
                </button>
              </div>
            ) : (
              placeTree(p)
            ),
          )}
        </>
      )}
      {shared.length > 0 && (
        <>
          <h2 className="sidebar-label">已共享</h2>
          {shared.map((p) =>
            places.some((f) => f.url === p.url) ? (
              <button
                key={p.url}
                className="sidebar-place"
                title={p.localPath}
                onClick={() => openBranch({ place: p, trail: [p] })}
              >
                <Folder />
                <span>{p.name}</span>
              </button>
            ) : (
              placeTree(p)
            ),
          )}
        </>
      )}
    </>
  )
  function changeViewer(change: Partial<ViewerPreferences>) {
    setPanePrefs((p) => ({ ...p, viewer: { ...p.viewer, ...change } }))
  }
  const inspector = !canPreview ? null : file ? (
    <Preview
      observed={observed}
      archiveSource={archiveSource(directory?.place, file)}
      preferences={panes.prefs.viewer}
      onPreferences={changeViewer}
      remote={networkPlace(directory?.place)}
      entry={file}
      entries={visibleEntries}
      directoryEntries={directoryEntries}
      star={
        <>
          {renderStar(file)}
          {directory?.place.kind !== 'offline' &&
            directory?.place.kind !== 'local' &&
            offline.button(file)}
        </>
      }
      coverAction={
        directory && !virtual ? <ChooseCover place={directory.place} entry={file} /> : null
      }
      suspended={!!feed || settingsOpen}
      expanded={expanded}
      onExpand={() => (expanded ? exitExpanded() : setExpanded(true))}
      onSelect={setSelected}
      onClose={closePreview}
    />
  ) : (
    <FolderPreview
      coverRules={browsing.coverRules}
      place={directory?.place}
      openChild={(entry) => {
        if (directory && selectedRow)
          navigate(
            {
              ...directory,
              trail: [...directory.trail, ...selectedRow.parents, selectedRow.entry],
            },
            entry,
          )
      }}
      playFolder={(items) => {
        if (selected) setFeed({ start: null, folder: selected, items })
      }}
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
    <div
      className="app-shell"
      data-no-hover={!panes.prefs.viewer.hoverVideo || undefined}
      onKeyDown={(e) => {
        // An open select focuses an option. Keep its keys out of the surrounding viewer.
        if (e.target instanceof HTMLOptionElement) e.stopPropagation()
      }}
      onDragOver={(e) => {
        if (!bridge && e.dataTransfer.types.includes('Files')) e.preventDefault()
      }}
      onDrop={(e) => {
        if (bridge || !e.dataTransfer.types.includes('Files')) return
        e.preventDefault()
        if (locked || busy || document.querySelector('dialog[open]')) return
        const files = droppedFiles(e.dataTransfer)
        void run(async () => importFiles(await files))
      }}
    >
      <div className="explorer">
        <div inert={expanded}>
          <ExplorerTools
            key={current?.url ?? section}
            directory={directory}
            folderStar={
              folderEntry && !virtual && !inArchive && !locked && !showDavLogin && (
                <StarButton
                  active={!!isFavorite}
                  label={isFavorite ? '取消收藏当前文件夹' : '收藏当前文件夹'}
                  disabled={busy}
                  onClick={() => toggleStar(folderEntry)}
                />
              )
            }
            desktop={!!bridge}
            hosted={mode === 'hosted'}
            busy={busy || !mode}
            locked={locked}
            sources={panes.sources}
            preview={panes.preview}
            canPreview={canPreview}
            showPreviewFullscreen={
              canPreview && !!file && !panes.preview && !expanded && !previewFullscreen
            }
            onHome={() => home()}
            onSettings={canConfigure ? () => setSettingsOpen(true) : undefined}
            onSources={panes.toggleSources}
            onPreview={() => panes.setPreview(!panes.preview)}
            onAdd={add}
            onAddress={submitAddress}
            onCrumb={crumb}
            onBack={!locked && history.canBack ? () => travel('back') : undefined}
            onForward={!locked && history.canForward ? () => travel('forward') : undefined}
            onUp={() => crumb((directory?.trail.length ?? 1) - 2)}
            onRefresh={refresh}
            onFiles={(files) =>
              void run(async () =>
                importFiles(
                  files.map((file) => ({ file, path: file.webkitRelativePath || file.name })),
                ),
              )
            }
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
          {!directory && (
            <header className="pane-heading">
              <div className="heading-text">
                <small>{modeName}</small>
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
              </div>
            </header>
          )}
          {directory && current && !showDavLogin && !locked && (
            <div className="directory-toolbar">
              <div className="directory-actions" role="group" aria-label="目录操作">
                <button
                  className="feed-launch"
                  title="媒体流"
                  aria-label="媒体流"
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
                  <span>媒体流</span>
                </button>
                {bridge && !virtual && !inArchive && (
                  <button
                    aria-label={isShared ? '已共享' : 'HTTP 共享'}
                    title={isShared ? '取消共享当前文件夹' : 'HTTP 共享当前文件夹'}
                    disabled={busy}
                    aria-pressed={!!isShared}
                    onClick={() => void run(() => bridge.setShared(current.url, !isShared))}
                  >
                    <Share2 />
                    <span>{isShared ? '已共享' : 'HTTP 共享'}</span>
                  </button>
                )}
                {directory.place.kind === 'webdav' && (
                  <button
                    aria-label={hasDavSession(directory.place.url) ? '退出登录' : '登录 WebDAV'}
                    title={hasDavSession(directory.place.url) ? '退出登录' : '登录 WebDAV'}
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
                        if (belongsTo(treeSelection, directory.place)) setTreeSelection(null)
                        clearFolders()
                        clearPhotos()
                        setLoading(true)
                        setDirVersion((v) => v + 1)
                      } else setDavChallenge({ directory, notice: '' })
                    }}
                  >
                    <Link />
                    <span>{hasDavSession(directory.place.url) ? '退出登录' : '登录 WebDAV'}</span>
                  </button>
                )}
              </div>
              <FileFilters query={query} change={changeQuery} search={search} />
              <div className="directory-view">
                {thumbnailZoom.controls}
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
              </div>
            </div>
          )}
          <div
            className="file-scroll"
            ref={thumbnailZoom.setScroll}
            key={current?.url ?? section}
            tabIndex={current ? -1 : undefined}
            onContextMenu={(event) => {
              if (!current || !canPreview || expanded || event.defaultPrevented) return
              if ((event.target as Element).closest('button, a, input, select, textarea, .entry-header')) return
              setMenu({ folder: current, ...menuPosition(event) })
            }}
          >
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
            {!locked && mode && section === 'favorites' && (
              <Favorites items={favorites} onMenu={showFavoriteMenu} />
            )}
            {!locked && mode && section === 'history' && (
              <Recent
                items={recent.items}
                onOpen={openRecent}
                onRemove={recent.remove}
                onClear={() => {
                  recent.clear()
                  clearWorkspace(mode)
                  resetNavigation()
                  clearProgress()
                  clearImageRatios()
                  clearPhotos()
                  clearFolders()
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
                <Home
                  mode={mode}
                  places={places}
                  onOpen={open}
                  onRemove={removePlace}
                  onMenu={bridge ? showFavoriteMenu : undefined}
                />
              ))}
            {directory && current && showDavLogin && davChallenge && (
              <DavLogin
                key={current.url}
                place={directory.place}
                url={current.url}
                notice={davChallenge.notice}
                onSuccess={(result) => {
                  saveFolder(directory.place, current.url, result)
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
                  <div className="folder-actions">
                    <button className="btn" onClick={refresh}>
                      重试
                    </button>
                    {isFavorite && folderEntry && (
                      <button className="text-btn" disabled={busy} onClick={() => toggleStar(folderEntry)}>
                        取消收藏
                      </button>
                    )}
                  </div>
                </Empty>
              ) : rows.length ? (
                <Files
                  place={directory.place}
                  browsing={browsing}
                  order={query}
                  sortBy={(sort) =>
                    changeQuery({
                      ...query,
                      sort,
                      descending: query.sort === sort && !query.descending,
                    })
                  }
                  thumbnailVersion={profile}
                  rows={rows}
                  layout={panes.prefs.layout}
                  galleries={galleries}
                  gridZoom={panes.prefs.sizes.grid}
                  zoomAnchor={thumbnailZoom.anchor}
                  columns={thumbnailZoom.columns}
                  selected={selected?.url ?? null}
                  onSelect={select}
                  onOpen={enter}
                  onMenu={setMenu}
                  allowOriginalThumbnails={mode === 'static' || virtual || inArchive}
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
          <div className="status-summary">
            {directory ? (
              <FolderStatus entries={entries} observed={observed} />
            ) : (
              <span>
                {section === 'favorites'
                  ? favorites.length + ' 项收藏'
                  : section === 'history'
                    ? recent.items.length + ' 条记录'
                    : section === 'sharing'
                      ? '共享管理'
                      : places.length + ' 个位置'}
              </span>
            )}
            {!search.active && tree.rows.length > entries.length && (
              <span>展开后 {tree.rows.length} 项</span>
            )}
            {selected && <span className="selection" title={selected.name}>已选择 {selected.name}</span>}
          </div>
          {directory && reading !== null && (
            <PageCount prefix="读取文件信息 " first={reading} total={entries.length} />
          )}
          {build?.state === 'running' ? (
            <button
              className="text-btn"
              onClick={cacheBuild.stop}
              disabled={cacheBuild.busy}
              title={'停止生成缓存 · ' + build.name}
              aria-label="停止生成缓存"
            >
              生成缓存 {processed(build).toLocaleString()} 张 <X size={13} />
            </button>
          ) : directory && preparation.status.running && (
            <button
              className="text-btn"
              onClick={preparation.stop}
              title="停止预生成"
              aria-label="停止预生成"
            >
              <PageCount prefix={preparation.status.paused ? '预生成暂停 ' : '预生成 '}
                first={preparation.status.done} total={preparation.status.total} compact />
              <X size={13} />
            </button>
          )}
          {tree.scanning && (
            <button className="text-btn" onClick={tree.stop}>
              停止展开
            </button>
          )}
          <span className="readonly">只读</span>
        </footer>
      </div>
      {menu && 'favoriteId' in menu && (
        <FavoriteMenu target={menu} items={bookmarks} close={() => setMenu(null)} />
      )}
      {menu && 'folder' in menu && menu.folder === current && (
        <FileMenu
          target={menu}
          folder={menu.folder}
          close={() => setMenu(null)}
          refresh={refresh}
          error={setError}
        />
      )}
      {menu && 'row' in menu && directory && (
        <FileMenu
          target={menu}
          entry={menu.row.entry}
          close={() => setMenu(null)}
          refresh={refresh}
          open={() => enter(menu.row)}
          archive={isArchive(directory.place, menu.row.entry)}
          error={setError}
          star={virtual || (bridge && menu.row.entry.archiveMember) ? undefined : () => toggleStar(menu.row.entry)}
          offline={
            menu.row.entry.directory ||
            directory.place.kind === 'offline' ||
            offline.saved(menu.row.entry)
              ? undefined
              : () => void offline.save(menu.row.entry)
          }
          starred={
            bridge
              ? menu.row.entry.directory
                ? !!desktop?.favorites.some((p) => p.url === menu.row.entry.url)
                : localStars.has(menu.row.entry.url)
              : !!remoteFavorites.find(directory.place, menu.row.entry)
          }
        />
      )}
      {feed && directory && current && (
        <MediaFeed
          observed={observed}
          preferences={panes.prefs.viewer}
          onBarChange={(bar, position) => changeViewer({ bars: setBar(panes.prefs.viewer.bars, 'feed', bar, position) })}
          onOptionsChange={changeViewer}
          place={directory.place}
          root={feed.folder ?? current}
          entries={feed.items ?? entries}
          start={feed.start}
          renderStar={renderStar}
          onClose={() => setFeed(null)}
          onUnauthorized={sessionLost}
          error={error}
        />
      )}
      {settingsOpen && (
        <Settings
          preparation={preparation}
          cacheBuild={cacheBuild}
          currentFolder={directory?.place.kind === 'local' ? current : undefined}
          preferences={panes.prefs}
          desktop={desktop}
          hosted={mode === 'hosted'}
          onClose={() => setSettingsOpen(false)}
          onSave={async (prefs, next, directory) => {
            if (
              bridge &&
              next &&
              (next.format !== thumbnails?.format ||
                next.size !== thumbnails?.size ||
                next.quality !== thumbnails?.quality ||
                next.cacheLimitMB !== thumbnails?.cacheLimitMB ||
                next.rootLimitsMB !== thumbnails?.rootLimitsMB)
            ) {
              const saved = await bridge.setThumbnailSettings(next)
              setDesktop((state) => state && { ...state, thumbnailSettings: saved })
            }
            if (bridge && directory && directory !== desktop?.appDirectory?.next) {
              const appDirectory = await bridge.setAppDirectory(directory)
              setDesktop((state) => state && { ...state, appDirectory })
              if (desktop?.appDirectory?.warning) setError('')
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
