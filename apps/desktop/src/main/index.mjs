import { app, BrowserWindow, clipboard, dialog, ipcMain, net, protocol, session, shell } from 'electron'
import { randomBytes } from 'node:crypto'
import { mkdirSync } from 'node:fs'
import { mkdir, stat } from 'node:fs/promises'
import { networkInterfaces } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createAppDirectory, defaultAppDirectory, directoryName } from './app-directory.mjs'
import { startDesktopSharing } from './sharing-port.mjs'
import { isVideo } from '../sharing/thumbnail-types.mjs'
import { openLibrary } from './library.mjs'
import { filesFromArgv } from './open-files.mjs'
import { createAssetHandler, fileResponse } from './protocols.mjs'
import { createThumbnailCache } from './thumbnail-cache.mjs'
import { createThumbnailBuilder } from './thumbnail-builder.mjs'
import { createVideoDecoder } from './video-decoder.mjs'
import {
  loadThumbnailSettings,
  saveThumbnailSettings,
  thumbnailPolicy,
} from './thumbnail-settings.mjs'

app.setName(directoryName)
const storage = createAppDirectory(defaultAppDirectory(app))
// Keep the single-instance lock stable even while a new directory is pending.
app.setPath('userData', storage.defaultPath)

const appUrl = 'view-app://app/index.html'
const preload = fileURLToPath(new URL('../preload/index.cjs', import.meta.url))
const webRoot = app.isPackaged
  ? path.join(process.resourcesPath, 'dist')
  : fileURLToPath(new URL('../../../web/dist/', import.meta.url))
let window
let server
let serviceQueue = Promise.resolve()
const pendingFiles = []
let windowReady = false

function focusWindow() {
  if (!windowReady) return
  if (window) {
    if (window.isMinimized()) window.restore()
    window.show()
    window.focus()
  } else {
    void createWindow()
  }
}

function queueOpenFiles(files) {
  for (const file of files) {
    if (typeof file === 'string' && path.isAbsolute(file) && !pendingFiles.includes(file)) {
      pendingFiles.push(file)
    }
  }
  focusWindow()
  if (pendingFiles.length && window) window.webContents.send('view:openTarget')
}

// Finder can deliver the initial document before the application is ready.
app.on('open-file', (event, filename) => {
  event.preventDefault()
  queueOpenFiles([filename])
})

protocol.registerSchemesAsPrivileged(
  ['view-app', 'view-file'].map((scheme) => ({
    scheme,
    privileges: {
      standard: true,
      secure: true,
      supportFetchAPI: true,
      corsEnabled: true,
      stream: true,
    },
  })),
)

function queueService(operation) {
  const result = serviceQueue.then(operation)
  serviceQueue = result.catch(() => {})
  return result
}

function lanAddress() {
  const addresses = Object.values(networkInterfaces())
    .flat()
    .filter((item) => item && !item.internal && item.family === 'IPv4')
  return (
    (
      addresses.find((item) => /^(192\.168\.|10\.|172\.(1[6-9]|2\d|3[01])\.)/.test(item.address)) ??
      addresses[0]
    )?.address ?? '127.0.0.1'
  )
}

function createWindow() {
  window = new BrowserWindow({
    width: 1180,
    height: 780,
    minWidth: 620,
    minHeight: 440,
    title: 'View',
    backgroundColor: '#e8edf4',
    autoHideMenuBar: true,
    webPreferences: {
      preload,
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      webviewTag: false,
    },
  })
  window.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  window.webContents.on('will-navigate', (event) => event.preventDefault())
  window.on('closed', () => {
    window = null
  })
  return window.loadURL(appUrl)
}

function configureStorage() {
  function subdirectory(name) {
    const directory = path.join(storage.current, name)
    mkdirSync(directory, { recursive: true, mode: 0o700 })
    return directory
  }
  app.setPath('userData', storage.current)
  app.setPath('sessionData', subdirectory('Session'))
  app.setAppLogsPath(subdirectory('Logs'))
  app.setPath('crashDumps', subdirectory('Crashpad'))
}

async function initialize() {
  const settingsPath = path.join(storage.current, 'thumbnails.json')
  let thumbnailSettings = await loadThumbnailSettings(settingsPath)
  const thumbnailCacheDirectory = path.join(storage.current, 'Cache', 'thumbnails')
  const decoder = createVideoDecoder()
  const thumbnails = createThumbnailCache({
    directory: thumbnailCacheDirectory,
    getSettings: () => thumbnailSettings,
    generate: async (filename, settings) => {
      const { renderThumbnail, encodeThumbnail } = await import('./render-thumbnail.mjs')
      if (!isVideo(filename)) return renderThumbnail(filename, settings)
      const frame = await decoder.capture(library.fileUrl(filename), settings.size)
      return frame && { ...(await encodeThumbnail(frame.bytes, settings)), duration: frame.duration }
    },
  })
  try {
    thumbnails.enforceLimit()
  } catch (error) {
    console.warn('无法检查缩略图缓存', error)
  }
  const library = await openLibrary(path.join(storage.current, 'locations.json'), {
    onThumbnailRootRemoved(root) {
      builder.stop(root)
      thumbnails.discardRoot(root)
    },
  })
  const builder = createThumbnailBuilder({
    library,
    thumbnails,
    exclude: [storage.current, storage.defaultPath],
    async chooseDirectory(reopen) {
      const result = await dialog.showOpenDialog(window, {
        title: reopen ? '请选择该缓存对应的原文件夹' : '选择要生成缩略图缓存的文件夹',
        properties: ['openDirectory'],
        buttonLabel: '生成缓存',
      })
      return result.canceled ? null : result.filePaths[0]
    },
  })
  app.once('will-quit', () => {
    builder.stop()
    thumbnails.close()
    decoder.close()
  })
  function getThumbnail(filename, signal, options) {
    const root = library.thumbnailRoot(filename)
    return root ? thumbnails.get(root, filename, signal, options) : null
  }
  function getCover(dir, signal) {
    const root = library.thumbnailRoot(dir)
    return root ? thumbnails.cover(root, dir, signal) : null
  }
  async function getDimensions(filenames, signal) {
    const result = filenames.map(() => null)
    const groups = Map.groupBy(filenames.keys(), (i) => library.thumbnailRoot(filenames[i]))
    for (const [root, indices] of groups) {
      if (!root || signal?.aborted) continue
      const sizes = await thumbnails.dimensions(
        root,
        indices.map((i) => filenames[i]),
        signal,
      )
      indices.forEach((index, i) => {
        result[index] = sizes[i]
      })
    }
    return result
  }
  protocol.handle('view-app', createAssetHandler(webRoot, net))
  protocol.handle('view-file', (request) => fileResponse(request, library, getThumbnail))
  function allowsUiPermission(contents, permission, url) {
    return (
      contents === window?.webContents &&
      typeof url === 'string' &&
      (url === 'view-app://app' || url.startsWith('view-app://app/')) &&
      ['clipboard-sanitized-write', 'fullscreen'].includes(permission)
    )
  }
  session.defaultSession.setPermissionRequestHandler((contents, permission, callback, details) =>
    callback(
      details.isMainFrame && allowsUiPermission(contents, permission, details.requestingUrl),
    ),
  )
  session.defaultSession.setPermissionCheckHandler(allowsUiPermission)

  function register(name, fn) {
    ipcMain.handle('view:' + name, (event, ...args) => {
      if (
        !window ||
        event.sender !== window.webContents ||
        event.senderFrame !== window.webContents.mainFrame ||
        event.senderFrame.url.split(/[?#]/)[0] !== appUrl
      )
        throw new Error('此页面无权调用桌面操作')
      return fn(...args)
    })
  }

  register('state', () => ({
    ...library.state(),
    server: server?.info ?? null,
    thumbnailSettings,
    thumbnailPolicy,
    appDirectory: storage.state(),
  }))
  register('chooseAppDirectory', async () => {
    const result = await dialog.showOpenDialog(window, {
      title: '选择应用目录的存放位置',
      defaultPath: path.dirname(storage.current),
      properties: ['openDirectory', 'createDirectory'],
    })
    return result.canceled || !result.filePaths.length ? null : storage.choose(result.filePaths[0])
  })
  register('setAppDirectory', (directory) => queueService(() => storage.save(directory)))
  register('openAppDirectory', async () => {
    const message = await shell.openPath(storage.current)
    if (message) throw new Error(message)
  })
  register('setThumbnailSettings', (value) =>
    queueService(async () => {
      const next = await saveThumbnailSettings(settingsPath, value)
      if (['format', 'quality', 'size'].some((key) => next[key] !== thumbnailSettings[key]))
        builder.stop()
      thumbnailSettings = next
      thumbnails.enforceLimit()
      return thumbnailSettings
    }),
  )
  register('thumbnailCacheInfo', () => thumbnails.info())
  register('thumbnailBuildStatus', () => builder.snapshot())
  register('startThumbnailBuild', (options) => builder.start(options))
  register('stopThumbnailBuild', () => builder.stop())
  register('setThumbnailWorkers', (count) => thumbnails.setWorkers(count))
  register('clearThumbnailCache', (id) =>
    queueService(() => {
      if (builder.snapshot()?.state === 'running') throw new Error('请先停止生成缓存。')
      thumbnails.clear(id)
      return thumbnails.info()
    }),
  )
  register('openThumbnailCache', async () => {
    await mkdir(thumbnailCacheDirectory, { recursive: true, mode: 0o700 })
    const message = await shell.openPath(thumbnailCacheDirectory)
    if (message) throw new Error(message)
  })
  register('openFile', async () => {
    const result = await dialog.showOpenDialog(window, {
      title: '打开文件',
      properties: ['openFile'],
    })
    return result.canceled || !result.filePaths.length
      ? null
      : library.openFile(result.filePaths[0])
  })
  register('nativeDrop', (filename) => queueOpenFiles([filename]))
  register('takeOpenTarget', async () => {
    let unavailable
    while (pendingFiles.length) {
      const filename = pendingFiles.shift()
      try {
        return await library.openFile(filename)
      } catch {
        unavailable = path.basename(filename)
      }
    }
    if (unavailable) throw new Error('无法打开文件：' + unavailable)
    return null
  })
  register('openFolderAddress', (address) => library.openFolderAddress(address))
  register('openFolder', async (defaultPath) => {
    const result = await dialog.showOpenDialog(window, {
      title: '打开文件夹',
      defaultPath:
        typeof defaultPath === 'string' && path.isAbsolute(defaultPath) ? defaultPath : undefined,
      properties: ['openDirectory'],
    })
    return result.canceled || !result.filePaths.length ? null : library.select(result.filePaths[0])
  })
  register('list', (url) => library.list(url))
  register('directoryIndex', (url) => library.index(url))
  register('folderCover', async (url) => getCover(await library.resolveUrl(url)))
  register('directoryDetails', (url, names) => library.details(url, names))
  const dimensionRequests = new Map()
  register('cancelImageDimensions', (id) => dimensionRequests.get(id)?.abort())
  register('imageDimensions', async (urls, id) => {
    if (
      typeof id !== 'string' ||
      dimensionRequests.has(id) ||
      !Array.isArray(urls) ||
      urls.length > 48 ||
      urls.some((url) => typeof url !== 'string')
    )
      throw new Error('图片尺寸请求无效')
    const controller = new AbortController()
    dimensionRequests.set(id, controller)
    try {
      const resolve = (url) => library.resolveUrl(url).catch(() => null)
      const files = await Promise.all(urls.map(resolve))
      const sizes = await getDimensions(files, controller.signal)
      return await Promise.all(
        urls.map(async (url, i) =>
          sizes[i] && (await resolve(url)) === files[i] ? sizes[i] : null,
        ),
      )
    } finally {
      dimensionRequests.delete(id)
    }
  })
  register('rememberWorkspace', (url) => library.rememberWorkspace(url))
  register('restoreWorkspace', () => library.restoreWorkspace())
  register('copyPath', async (url) => clipboard.writeText(await library.resolveUrl(url)))
  register('reveal', async (url) => shell.showItemInFolder(await library.resolveUrl(url)))
  register('openInSystem', async (url) => {
    const target = await library.resolveUrl(url)
    if (!/\.(?:mp4|mov|mkv|webm|ogv|m4v|avi|mp3|wav|m4a|aac|flac|opus|ogg|oga|weba|jpg|jpeg|png|avif|tiff?|bmp|gif|webp|pdf|txt|md|docx|xlsx|pptx|epub|psd)$/i.test(target) ||
        !(await stat(target)).isFile()) throw new Error('仅支持用系统应用打开常用媒体和文档。')
    if (await shell.openPath(target)) throw new Error('系统没有可用的关联应用。')
  })
  register('downloadFile', async (url) => {
    if (typeof url !== 'string') throw new Error('文件地址无效。')
    await library.resolveUrl(url)
    window.webContents.downloadURL(url)
  })
  register('setFavorite', (url, value) => library.setFlag(url, 'favorite', value))
  register('addFileFavorite', (url) => library.addFileFavorite(url))
  register('removeFileFavorite', (id) => library.removeFileFavorite(id))
  register('openFileFavorite', (id) => library.openFileFavorite(id))
  register('setShared', (url, value) => library.setFlag(url, 'shared', value))
  register('startServer', () =>
    queueService(async () => {
      if (server) return
      const key = randomBytes(12).toString('base64url')
      const service = await startDesktopSharing(
        path.join(storage.current, 'sharing-port'),
        {
          webRoot,
          getShares: library.shares,
          accessKey: key,
          privateDirectories: [...new Set([storage.current, storage.defaultPath])],
          getThumbnail: (filename, _shareRoot, signal, options) =>
            getThumbnail(filename, signal, options),
          getDimensions,
          getCover,
        },
      )
      server = {
        service,
        info: {
          url: 'http://' + lanAddress() + ':' + service.port + '/',
          key,
          portChanged: service.portChanged,
        },
      }
    }),
  )
  register('stopServer', () =>
    queueService(async () => {
      if (!server) return
      await server.service.stop()
      server = null
    }),
  )
  register('pairingUrl', () => {
    if (!server) throw new Error('请先启动共享服务')
    return server.info.url + '#pair=' + encodeURIComponent(server.service.createPairingToken())
  })

  windowReady = true
  await createWindow()
  app.on('activate', focusWindow)
}

const launchFiles = filesFromArgv(process.argv, process.cwd(), process.defaultApp)
if (app.requestSingleInstanceLock({ files: launchFiles })) {
  configureStorage()
  queueOpenFiles(launchFiles)
  app.on('second-instance', (_event, argv, cwd, data) => {
    // Chromium can reorder argv for forwarded instances. Prefer the paths
    // the second process already resolved relative to its own working directory.
    queueOpenFiles(
      Array.isArray(data?.files) ? data.files : filesFromArgv(argv, cwd, process.defaultApp),
    )
  })
  app
    .whenReady()
    .then(initialize)
    .catch((error) => {
      console.error(error)
      app.exit(1)
    })
} else {
  app.quit()
}
app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit()
})
app.on('will-quit', () => {
  void server?.service.stop()
})
