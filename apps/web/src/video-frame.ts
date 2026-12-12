import { captureVideoFrame } from './browser/captureVideoFrame'

// Loaded only by the desktop's isolated frame decoder. Never accept a file path,
// arbitrary network address or a recursive thumbnail request.
if (location.origin === 'view-app://app') {
  Object.assign(window, {
    videoFrame(url: string, size: number) {
      const source = new URL(url)
      if (
        source.protocol !== 'view-file:' ||
        source.search ||
        !Number.isInteger(size) ||
        size <= 0 ||
        size > 2048
      )
        return null
      return captureVideoFrame(url, size, 'image/png')
    },
  })
}
