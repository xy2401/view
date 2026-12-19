import type { AppIcon } from '../settings/appIcons'

export interface LocationRef {
  name: string
  url: string
  localPath?: string
  archiveRoot?: boolean
  archiveMember?: boolean
}

export interface Place extends LocationRef {
  mediaUrl?: string
  kind: 'autoindex' | 'webdav' | 'local' | 'hosted' | 'browser' | 'offline' | 'site'
}

export interface Entry extends LocationRef {
  directory: boolean
  pickedFromDisk?: boolean
  archiveStored?: boolean
  bookRoot?: string
  isolated?: boolean
  // Stable for the lifetime of an incremental directory scan.
  scan?: number
  // Stable listing URL when a WebDAV session uses a temporary playback URL.
  sourceUrl?: string
  fileId?: string
  thumbnailUrl?: string
  transportStream?: boolean
  directMedia?: boolean
  playlistUrl?: string
  playlistSession?: string
  hasDimensionsApi?: boolean
  size?: number
  modified?: string
}

export interface OpenTarget {
  folder: LocationRef
  file: Entry
}

export interface ThumbnailSettings {
  format: 'avif' | 'webp'
  size: number
  quality: number
  cacheLimitMB: number
  rootLimitsMB?: Record<string, number>
}

export interface ThumbnailBuild {
  name: string
  state: 'running' | 'complete' | 'stopped'
  recursive: boolean
  scanning: boolean
  folders: number
  total: number
  generated: number
  skipped: number
  failed: number
  unreadable: number
}

export interface ThumbnailBuildOptions {
  coverRules?: string
  id?: string
  url?: string
  recursive: boolean
}

export interface ThumbnailCacheInfo {
  directory: string
  roots: { id: string; name: string; count: number; bytes: number }[]
  count: number
  bytes: number
  hits: number
  misses: number
  writes: number
  writeMs: number
}

export interface AppDirectory {
  current: string
  defaultPath: string
  next: string
  warning?: string
}

export interface DesktopState {
  runtime?: {
    version: string
    platform: string
    arch: string
    electron: string
    chromium: string
    node: string
    hasChromiumNotices: boolean
    hasMediaNotices?: boolean
  }
  appDirectory: AppDirectory
  thumbnailSettings: ThumbnailSettings
  thumbnailPolicy: {
    defaults: ThumbnailSettings
    cacheLimitsMB: number[]
    minSize: number
    maxSize: number
    minQuality: number
    maxQuality: number
  }
  favorites: LocationRef[]
  fileFavorites: { id: string; name: string; localPath: string; url?: string }[]
  shares: LocationRef[]
  server: { url: string; key: string; portChanged?: boolean } | null
}

export interface NativeFrame {
  time: number
  duration: number
  loaded: boolean
  ended: boolean
  sourceWidth: number
  sourceHeight: number
  hwdec?: string
  width: number
  height: number
  pixels?: ArrayBuffer
}

export interface NativeMedia {
  open(url: string, muted: boolean, hover: boolean, hardware: boolean): Promise<string>
  poll(id: string, width: number, height: number): Promise<NativeFrame>
  set(id: string, name: 'pause' | 'mute' | 'speed' | 'volume' | 'seek', value: number): Promise<void>
  close(id: string): Promise<void>
}

export interface DiagnosticSnapshot {
  at: string
  session: string
  days: number
  writable: boolean
  crashReporter: boolean
  runtime: NonNullable<DesktopState['runtime']>
  media: {
    enabled: boolean
    version?: string
    created: number
    reused: number
    captured: number
    active: number
    idle: number
  }
  dumps: { at: string; size: number; source: 'crashpad' | 'windows'; code?: string }[]
  events: {
    at: string
    session: string
    event: string
    title: string
    abnormal: boolean
    code?: string | number
    version?: string
    kind?: string
    origin?: string
    reason?: string
    count?: number
    line?: number
    column?: number
  }[]
}
export interface DiagnosticBridge {
  read(): Promise<DiagnosticSnapshot>
  open(folder: 'logs' | 'crashpad' | 'windows'): Promise<void>
  export(): Promise<boolean>
  report(kind: 'error' | 'rejection', line?: number, column?: number): Promise<void>
}

interface DesktopBridge {
  diagnostics?: DiagnosticBridge
  nativeMedia?: NativeMedia
  state(): Promise<DesktopState>
  setAppIcon?(icon: AppIcon): Promise<void>
  openChromiumNotices(): Promise<void>
  openMediaNotices?(): Promise<void>
  chooseAppDirectory(): Promise<string | null>
  setAppDirectory(directory: string): Promise<AppDirectory>
  openAppDirectory(): Promise<void>
  setThumbnailSettings(settings: ThumbnailSettings): Promise<ThumbnailSettings>
  thumbnailCacheInfo(): Promise<ThumbnailCacheInfo>
  thumbnailBuildStatus(): Promise<ThumbnailBuild | null>
  startThumbnailBuild(options: ThumbnailBuildOptions): Promise<ThumbnailBuild | null>
  stopThumbnailBuild(): Promise<ThumbnailBuild | null>
  setThumbnailWorkers?(count: number): Promise<void>
  clearThumbnailCache(id?: string): Promise<ThumbnailCacheInfo>
  openThumbnailCache(): Promise<void>
  openFolder(defaultPath?: string): Promise<LocationRef | null>
  openFolderAddress(address: string): Promise<LocationRef & { localPath: string; file?: Entry }>
  openFile(): Promise<OpenTarget | null>
  openPlaylistAddress?(address: string): Promise<string>
  closePlaylist?(id: string): Promise<void>
  takeOpenTarget(): Promise<OpenTarget | null>
  onOpenTarget(notify: () => void): () => void
  list(url: string): Promise<Entry[]>
  directoryIndex?(url: string): Promise<[string, number][] | { members: Entry[] }>
  folderCover?(url: string, rules?: string): Promise<{ images: number; videos: number; audio?: number; documents?: number; archives?: number; names: string[] } | null>
  directoryDetails?(url: string, names: string[]): Promise<(Partial<Entry> | null)[]>
  imageDimensions?(
    urls: string[],
    id: string,
  ): Promise<({ width: number; height: number } | null)[]>
  cancelImageDimensions?(id: string): Promise<void>
  rememberWorkspace?(url: string | null): Promise<void>
  restoreWorkspace?(): Promise<LocationRef | null>
  copyPath?(url: string): Promise<void>
  reveal?(url: string, action: 'select' | 'openFolder'): Promise<void>
  openInSystem?(url: string): Promise<void>
  downloadFile(url: string): Promise<void>
  setFavorite(url: string, value: boolean): Promise<void>
  addFileFavorite(url: string): Promise<void>
  removeFileFavorite(id: string): Promise<void>
  openFileFavorite(id: string): Promise<OpenTarget>
  setShared(url: string, value: boolean): Promise<void>
  startServer(): Promise<void>
  stopServer(): Promise<void>
  pairingUrl(): Promise<string>
}

declare global {
  interface Window {
    viewDesktop?: DesktopBridge
  }
}
