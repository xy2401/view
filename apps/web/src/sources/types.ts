export interface LocationRef {
  name: string
  url: string
  localPath?: string
}

export interface Place extends LocationRef {
  kind: 'autoindex' | 'webdav' | 'local' | 'hosted' | 'browser' | 'offline' | 'site'
}

export interface Entry extends LocationRef {
  directory: boolean
  bookRoot?: string
  isolated?: boolean
  // Stable for the lifetime of an incremental directory scan.
  scan?: number
  // Stable listing URL when a WebDAV session uses a temporary playback URL.
  sourceUrl?: string
  fileId?: string
  thumbnailUrl?: string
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

interface DesktopBridge {
  state(): Promise<DesktopState>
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
  openFolderAddress(address: string): Promise<LocationRef & { localPath: string }>
  openFile(): Promise<OpenTarget | null>
  takeOpenTarget(): Promise<OpenTarget | null>
  onOpenTarget(notify: () => void): () => void
  list(url: string): Promise<Entry[]>
  directoryIndex?(url: string): Promise<[string, number][]>
  folderCover?(url: string): Promise<{ images: number; videos: number; names: string[] } | null>
  directoryDetails?(url: string, names: string[]): Promise<(Partial<Entry> | null)[]>
  imageDimensions?(
    urls: string[],
    id: string,
  ): Promise<({ width: number; height: number } | null)[]>
  cancelImageDimensions?(id: string): Promise<void>
  rememberWorkspace?(url: string | null): Promise<void>
  restoreWorkspace?(): Promise<LocationRef | null>
  copyPath?(url: string): Promise<void>
  reveal?(url: string): Promise<void>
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
