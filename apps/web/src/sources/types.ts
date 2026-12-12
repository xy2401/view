export interface LocationRef {
  name: string
  url: string
  localPath?: string
}

export interface Place extends LocationRef {
  kind: 'autoindex' | 'webdav' | 'local' | 'hosted'
}

export interface Entry extends LocationRef {
  directory: boolean
  // Stable listing URL when a WebDAV session uses a temporary playback URL.
  sourceUrl?: string
  fileId?: string
  thumbnailUrl?: string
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
}

export interface DesktopState {
  thumbnailSettings: ThumbnailSettings
  thumbnailPolicy: {
    defaults: ThumbnailSettings
    minSize: number
    maxSize: number
    minQuality: number
    maxQuality: number
  }
  favorites: LocationRef[]
  fileFavorites: { id: string; name: string; localPath: string; url?: string }[]
  shares: LocationRef[]
  server: { url: string; key: string } | null
}

interface DesktopBridge {
  state(): Promise<DesktopState>
  setThumbnailSettings(settings: ThumbnailSettings): Promise<ThumbnailSettings>
  openFolder(defaultPath?: string): Promise<LocationRef | null>
  openFile(): Promise<OpenTarget | null>
  takeOpenTarget(): Promise<OpenTarget | null>
  onOpenTarget(notify: () => void): () => void
  list(url: string): Promise<Entry[]>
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
