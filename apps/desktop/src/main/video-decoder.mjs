import { WebContentsView } from 'electron'

// Independent of the visible UI (also used by LAN clients). The decoder has
// no preload, IPC bridge or Node access and only receives granted view-file URLs.
export function createVideoDecoder() {
  let view
  let ready
  let idle
  let active = 0

  function release() {
    clearTimeout(idle)
    if (view && !view.webContents.isDestroyed()) view.webContents.close()
    view = ready = undefined
  }

  return {
    close: release,
    async capture(url, size) {
      clearTimeout(idle)
      active++
      try {
        if (!view || view.webContents.isDestroyed()) {
          view = new WebContentsView({
            webPreferences: {
              contextIsolation: true,
              sandbox: true,
              nodeIntegration: false,
              backgroundThrottling: false,
            },
          })
          const page = view.webContents
          page.setWindowOpenHandler(() => ({ action: 'deny' }))
          page.on('will-navigate', (event) => event.preventDefault())
          ready = page.loadURL('view-app://app/video-frame.html')
        }
        const page = view.webContents
        await ready
        const args = JSON.stringify([url, size])
        const data = await page.executeJavaScript('window.videoFrame(...' + args + ')')
        const prefix = 'data:image/png;base64,'
        if (!data?.image?.startsWith(prefix)) return null
        return { bytes: Buffer.from(data.image.slice(prefix.length), 'base64'), duration: data.duration }
      } catch (error) {
        if (active === 1) release()
        throw error
      } finally {
        if (!--active && view) idle = setTimeout(release, 30_000).unref()
      }
    },
  }
}
