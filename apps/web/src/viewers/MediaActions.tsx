import { useContext, useEffect, useRef, useState, type RefObject } from 'react'
import { RecoveryActions } from './PreviewError'
import type { Entry } from '../sources'
import { DownloadButton } from './DownloadButton'
import { toggleFullscreen } from './FullscreenButton'

const errors: Record<number, string> = {
  1: '媒体加载已中止。',
  2: '网络传输中断，请检查连接后重试。',
  3: '解码失败，文件可能损坏或编码不受支持。',
  4: '无法读取媒体来源，请检查文件格式、网络地址和访问权限。',
  5: '无法加载播放列表或分片，请检查本地文件是否完整、路径是否正确。',
  6: '无法加载分片，请选择包含 M3U8 播放列表和分片的完整文件夹。',
  7: '无法加载在线播放列表或分片，请检查链接是否有效、服务器是否允许跨域读取。',
  9: '当前播放器无法解码 MOV 画面。请检查文件或使用桌面版。',
  10: '浏览器和 mpv 均无法播放此视频。请检查文件是否完整，或尝试系统播放器。',
}
export function MediaFailure({
  entry,
  code,
  retry,
}: {
  entry: Entry
  code: number
  retry: () => void
}) {
  const [message, setMessage] = useState('')
  const checks = useContext(RecoveryActions)
  return (
    <div className="media-failure" role="alert">
      <p>{errors[code] ?? '无法播放此文件。'}</p>
      <div>
        <button className="btn" onClick={retry}>
          重新加载
        </button>
        {window.viewDesktop?.openInSystem && entry.url.startsWith('view-file:') && !/\.m3u8$/i.test(entry.name) && (
          <button
            className="btn"
            onClick={() =>
              void window.viewDesktop!.openInSystem!(entry.url).catch(() =>
                setMessage('无法使用系统应用打开此文件。'),
              )
            }
          >
            系统播放器打开
          </button>
        )}
        <DownloadButton entry={entry} showLabel />
      </div>
      {message && <small>{message}</small>}
      {checks}
    </div>
  )
}

// Keep native scrubbing/volume controls untouched. A temporary rate must never be saved.
export function useVideoGestures(ref: RefObject<HTMLMediaElement | null>, suspended?: boolean) {
  const boosting = useRef(false)
  const [badge, setBadge] = useState('')
  useEffect(() => {
    const video = ref.current
    if (suspended || !(video instanceof HTMLVideoElement)) return
    let timer = 0
    let previous = 1
    let held = false
    function stop() {
      clearTimeout(timer)
      if (!boosting.current) return
      boosting.current = false
      video!.playbackRate = previous
      setBadge('')
    }
    let wasPaused = true
    const click = (event: MouseEvent) => {
      if (event.clientY > video.getBoundingClientRect().bottom - 55) return
      // The second native click would fullscreen just the video, hiding our navigation.
      if (event.detail === 2) {
        event.preventDefault()
        if (wasPaused) video.pause()
        else void video.play().catch(() => {})
        return
      }
      wasPaused = video.paused
      if (!held) return
      held = false
      event.preventDefault()
      event.stopPropagation()
      // Chromium's native controls may still translate release into a pause.
      window.setTimeout(() => {
        if (video.isConnected && video.paused && !video.ended && !document.hidden)
          void video.play().catch(() => {})
      }, 0)
    }
    const start = (event: PointerEvent) => {
      held = false
      if (
        event.button !== 0 ||
        video.paused ||
        event.pointerType !== 'mouse' ||
        event.clientY > video.getBoundingClientRect().bottom - 60
      )
        return
      clearTimeout(timer)
      timer = window.setTimeout(() => {
        if (video.paused) return
        previous = video.playbackRate
        held = true
        boosting.current = true
        video.playbackRate = Math.min(4, Math.max(2, previous * 2))
        setBadge(video.playbackRate + '×')
      }, 380)
    }
    const full = (event: MouseEvent) => {
      const surface = video.closest<HTMLElement>('[data-fullscreen]')
      if (!surface || event.clientY > video.getBoundingClientRect().bottom - 55) return
      event.preventDefault()
      void toggleFullscreen(surface).catch(() => {})
    }
    video.addEventListener('click', click, true)
    video.addEventListener('dblclick', full)
    video.addEventListener('pointerdown', start)
    video.addEventListener('pause', stop)
    window.addEventListener('pointerup', stop)
    window.addEventListener('pointercancel', stop)
    window.addEventListener('blur', stop)
    return () => {
      stop()
      video.removeEventListener('click', click, true)
      video.removeEventListener('dblclick', full)
      video.removeEventListener('pointerdown', start)
      video.removeEventListener('pause', stop)
      window.removeEventListener('pointerup', stop)
      window.removeEventListener('pointercancel', stop)
      window.removeEventListener('blur', stop)
    }
  }, [ref, suspended])
  return { boosting, badge }
}
