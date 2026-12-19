const { contextBridge, ipcRenderer, webUtils } = require('electron')

// Keep native paths inside the isolated preload. A synthetic renderer event
// or JavaScript-created File must never grant access to a directory.
window.addEventListener(
  'dragover',
  (event) => {
    if (event.isTrusted && event.dataTransfer?.types.includes('Files')) event.preventDefault()
  },
  true,
)
window.addEventListener(
  'drop',
  (event) => {
    if (!event.isTrusted || !event.dataTransfer?.files.length) return
    event.preventDefault()
    const path = webUtils.getPathForFile(event.dataTransfer.files[0])
    if (path) void ipcRenderer.invoke('view:nativeDrop', path).catch(console.error)
  },
  true,
)

// Only a user edit followed by a live address-bar submission can grant a new
// directory. Keep the original value in the isolated world, as for a file drop.
const edits = new WeakMap()
let submission
window.addEventListener(
  'input',
  (event) => {
    const input = event.target
    if (event.isTrusted && input instanceof HTMLInputElement && input.matches('.addressbar input'))
      edits.set(input, input.value.trim())
  },
  true,
)
window.addEventListener(
  'submit',
  (event) => {
    submission = undefined
    const form = event.target
    if (!event.isTrusted || !navigator.userActivation.isActive || !form.matches('form.addressbar'))
      return
    const input = form.querySelector('input')
    if (input && edits.get(input) === input.value.trim())
      submission = { event, address: edits.get(input) }
  },
  true,
)
window.addEventListener('submit', () => {
  submission = undefined
})

async function submitAddress(channel, address) {
  const current = submission
  submission = undefined
  if (!current?.event.eventPhase || !address || current.address !== address)
    throw new Error('请在地址栏输入地址并按回车。')
  return ipcRenderer.invoke(channel, current.address)
}

contextBridge.exposeInMainWorld('viewDesktop', {
  state: () => ipcRenderer.invoke('view:state'),
  setAppIcon: (id) => ipcRenderer.invoke('view:setAppIcon', id),
  diagnostics: {
    read: () => ipcRenderer.invoke('view:diagnostics'),
    open: (kind) => ipcRenderer.invoke('view:openDiagnostics', kind),
    export: () => ipcRenderer.invoke('view:exportDiagnostics'),
    report: (kind, line, column) => ipcRenderer.invoke('view:rendererIssue', kind, line, column),
  },
  openChromiumNotices: () => ipcRenderer.invoke('view:openChromiumNotices'),
  chooseAppDirectory: () => ipcRenderer.invoke('view:chooseAppDirectory'),
  setAppDirectory: (directory) => ipcRenderer.invoke('view:setAppDirectory', directory),
  openAppDirectory: () => ipcRenderer.invoke('view:openAppDirectory'),
  setThumbnailSettings: (settings) => ipcRenderer.invoke('view:setThumbnailSettings', settings),
  thumbnailCacheInfo: () => ipcRenderer.invoke('view:thumbnailCacheInfo'),
  thumbnailBuildStatus: () => ipcRenderer.invoke('view:thumbnailBuildStatus'),
  startThumbnailBuild: (options) => ipcRenderer.invoke('view:startThumbnailBuild', options),
  stopThumbnailBuild: () => ipcRenderer.invoke('view:stopThumbnailBuild'),
  setThumbnailWorkers: (count) => ipcRenderer.invoke('view:setThumbnailWorkers', count),
  clearThumbnailCache: (id) => ipcRenderer.invoke('view:clearThumbnailCache', id),
  openThumbnailCache: () => ipcRenderer.invoke('view:openThumbnailCache'),
  openFile: () => ipcRenderer.invoke('view:openFile'),
  takeOpenTarget: () => ipcRenderer.invoke('view:takeOpenTarget'),
  onOpenTarget(callback) {
    const notify = () => callback()
    ipcRenderer.on('view:openTarget', notify)
    return () => ipcRenderer.removeListener('view:openTarget', notify)
  },
  openFolder: (defaultPath) => ipcRenderer.invoke('view:openFolder', defaultPath),
  openFolderAddress: (address) => submitAddress('view:openFolderAddress', address),
  openPlaylistAddress: (address) => submitAddress('view:openPlaylistAddress', address),
  closePlaylist: (id) => ipcRenderer.invoke('view:closePlaylist', id),
  list: (url) => ipcRenderer.invoke('view:list', url),
  directoryIndex: (url) => ipcRenderer.invoke('view:directoryIndex', url),
  folderCover: (url, rules) => ipcRenderer.invoke('view:folderCover', url, rules),
  directoryDetails: (url, names) => ipcRenderer.invoke('view:directoryDetails', url, names),
  imageDimensions: (urls, id) => ipcRenderer.invoke('view:imageDimensions', urls, id),
  cancelImageDimensions: (id) => ipcRenderer.invoke('view:cancelImageDimensions', id),
  rememberWorkspace: (url) => ipcRenderer.invoke('view:rememberWorkspace', url),
  restoreWorkspace: () => ipcRenderer.invoke('view:restoreWorkspace'),
  copyPath: (url) => ipcRenderer.invoke('view:copyPath', url),
  reveal: (url, action) => ipcRenderer.invoke('view:reveal', url, action),
  openMediaNotices: () => ipcRenderer.invoke('view:openMediaNotices'),
  nativeMedia: process.argv.includes('--view-native-media') ? {
    open: (url, muted, hover, hardware) => ipcRenderer.invoke('view:mediaOpen', url, muted, hover, hardware),
    poll: (id, w, h) => ipcRenderer.invoke('view:mediaPoll', id, w, h),
    set: (id, name, value) => ipcRenderer.invoke('view:mediaSet', id, name, value),
    close: (id) => ipcRenderer.invoke('view:mediaClose', id),
  } : undefined,
  openInSystem: (url) => ipcRenderer.invoke('view:openInSystem', url),
  downloadFile: (url) => ipcRenderer.invoke('view:downloadFile', url),
  setFavorite: (url, value) => ipcRenderer.invoke('view:setFavorite', url, value),
  addFileFavorite: (url) => ipcRenderer.invoke('view:addFileFavorite', url),
  removeFileFavorite: (id) => ipcRenderer.invoke('view:removeFileFavorite', id),
  openFileFavorite: (id) => ipcRenderer.invoke('view:openFileFavorite', id),
  setShared: (url, value) => ipcRenderer.invoke('view:setShared', url, value),
  startServer: () => ipcRenderer.invoke('view:startServer'),
  stopServer: () => ipcRenderer.invoke('view:stopServer'),
  pairingUrl: () => ipcRenderer.invoke('view:pairingUrl'),
})
