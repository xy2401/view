import type { LoaderCallbacks, LoaderConfiguration, LoaderContext } from 'hls.js'
import { browserPlaylistFile } from './browserFiles'
import type { Entry } from './types'

export const isPlaylist = (entry: Entry) => /\.m3u8$/i.test(entry.name)

export function attachPlaylist(
  video: HTMLMediaElement,
  entry: Entry,
  ready: () => void,
  fail: (code: number) => void,
) {
  const source = new URL(entry.playlistUrl ?? entry.url)
  let disposed = false
  let destroy: (() => void) | undefined

  async function start() {
    const { default: Hls, FetchLoader } = await import('hls.js')
    if (disposed) return
    if (!Hls.isSupported()) {
      if (!entry.playlistUrl && video.canPlayType('application/vnd.apple.mpegurl')) {
        video.src = entry.url
        ready()
      } else fail(4)
      return
    }

    // A blob URL has no parent directory. Keep the virtual path as the base
    // for nested playlists, keys and segments after reading a picked File.
    class SessionLoader extends FetchLoader {
      override load(context: LoaderContext, config: LoaderConfiguration, callbacks: LoaderCallbacks<LoaderContext>) {
        super.load(context, config, {
          ...callbacks,
          onSuccess(response, stats, current, details) {
            if (response.url.startsWith('blob:') || response.url.startsWith('view-hls:'))
              response.url = details instanceof Response
                ? details.headers.get('X-Playlist-URL') ?? current.url
                : current.url
            callbacks.onSuccess(response, stats, current, details)
          },
        })
      }
    }

    const hls = new Hls({
      loader: entry.playlistUrl || entry.playlistSession ? SessionLoader : FetchLoader,
      backBufferLength: 20,
      maxBufferLength: 20,
      liveDurationInfinity: true,
      async fetchSetup(context, init) {
        const url = new URL(context.url)
        const sameRoot = url.protocol === source.protocol && url.host === source.host
        if (url.username || url.password) throw new Error('播放地址不能包含登录凭据。')
        if (sameRoot && url.protocol === 'view-browser:')
          return new Request(browserPlaylistFile(url), init)
        if (sameRoot && url.protocol === 'view-file:') return new Request(url, init)
        if (url.protocol !== 'https:' && url.protocol !== 'http:')
          throw new Error('不支持的播放列表地址。')
        if (sameRoot && entry.playlistSession) {
          url.hash = ''
          const type = context.responseType === 'arraybuffer' ? 'part' : 'playlist'
          const route = new URL('view-hls://' + entry.playlistSession + '/' + type)
          route.searchParams.set('url', url.href)
          return new Request(route, init)
        }
        return new Request(url, init)
      },
    })
    destroy = () => hls.destroy()
    hls.on(Hls.Events.ERROR, (_, data) => {
      if (disposed || !data.fatal) return
      hls.stopLoad()
      if (data.type === Hls.ErrorTypes.NETWORK_ERROR)
        fail(entry.playlistUrl ? 6 : source.protocol === 'view-file:' ? 5 : 7)
      else fail(3)
    })
    hls.once(Hls.Events.MANIFEST_PARSED, ready)
    hls.attachMedia(video)
    hls.loadSource(source.href)
  }

  void start().catch(() => {
    if (!disposed) fail(4)
  })
  return () => {
    disposed = true
    destroy?.()
    video.removeAttribute('src')
    video.load()
  }
}
