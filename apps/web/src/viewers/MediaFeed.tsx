import {
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type ReactNode,
} from 'react'
import {
  ChevronDown,
  ChevronUp,
  Eye,
  EyeOff,
  FolderTree,
  Image,
  ListMusic,
  Music2,
  Pause,
  Play,
  Video,
  X,
} from 'lucide-react'
import type { Entry, LocationRef, Place } from '../sources'
import type { ObservedKinds } from '../sources/fileQuery'
import { Modal } from '../locations/Modal'
import { FullscreenButton, FullscreenControls, useFullscreen } from './FullscreenButton'
import { DownloadButton } from './DownloadButton'
import { FeedPlaylist } from './FeedPlaylist'
import { FeedImage } from './FeedImage'
import { PlaybackMode, nextIndex } from './PlaybackMode'
import { playbackSettings } from './playback'
import { MediaPlayer } from './MediaPlayer'
import { useMediaFeed, type FeedItem, type FeedKind } from './useMediaFeed'
import { slideshowIntervals, type ChangeBar, type ViewerPreferences } from '../settings/preferences'

const filters = [
  ['image', '图片', Image],
  ['video', '视频', Video],
  ['audio', '音频', Music2],
] as const

export function MediaFeed({
  observed,
  preferences,
  onBarChange,
  place,
  root,
  entries,
  start,
  renderStar,
  onClose,
  onUnauthorized,
  error,
}: {
  observed: ObservedKinds
  preferences: ViewerPreferences
  onBarChange: ChangeBar
  place: Place
  root: LocationRef
  entries: Entry[]
  start: FeedItem | null
  renderStar: (entry: Entry) => ReactNode
  onClose: () => void
  onUnauthorized: () => void
  error: string
}) {
  const [mode, setMode] = useState(playbackSettings.mode)
  const [deep, setDeep] = useState(preferences.recursive)
  const [enabled, setEnabled] = useState({ image: true, video: true, audio: true })
  const [playlist, setPlaylist] = useState(false)
  const fullscreen = useFullscreen('feed')
  const showPlaylist = playlist && !fullscreen
  const [quiet, setQuiet] = useState(false)
  const [interval, setIntervalSeconds] = useState(preferences.interval)
  const [paused, setPaused] = useState(false)
  const [url, setUrl] = useState(start?.entry.url)
  const [search, setSearch] = useState('')
  const [scanAll, setScanAll] = useState(false)
  const [pendingNext, setPendingNext] = useState<string>()
  const { items, loading, more, skipped, readMore } = useMediaFeed(
    place,
    root,
    entries,
    deep,
    observed,
    onUnauthorized,
  )
  const player = useRef<HTMLMediaElement>(null)
  const [playbackSlot, setPlaybackSlot] = useState<HTMLDivElement | null>(null)
  const feedMuted = useRef(preferences.muted)
  const rail = useRef<HTMLDivElement>(null)

  // An already selected photo in a nested folder can open immediately while scanning.
  const all = useMemo(
    () =>
      deep && more && start && !items.some((i) => i.entry.url === start.entry.url)
        ? [start, ...items]
        : items,
    [items, deep, more, start],
  )
  const visible = useMemo(() => all.filter((item) => enabled[item.kind]), [all, enabled])
  const fullscreenEntries = useMemo(
    () => (fullscreen ? visible.map((item) => item.entry) : []),
    [fullscreen, visible],
  )
  const filterText = search.trim().toLowerCase()
  const matches = useMemo(
    () =>
      filterText
        ? visible.filter((item) =>
            (item.entry.name + ' ' + item.folder).toLowerCase().includes(filterText),
          )
        : visible,
    [visible, filterText],
  )
  const counts = useMemo(() => {
    const result = { image: 0, video: 0, audio: 0 }
    for (const item of all) result[item.kind]++
    return result
  }, [all])
  const index = Math.max(
    0,
    visible.findIndex((item) => item.entry.url === url),
  )
  const current = visible[index]
  const firstSlide = Math.max(0, index - 2)
  const endSlide = Math.min(visible.length, index + 3)
  const activeUrl = current?.entry.url
  const nextUrl = useMemo(
    () => visible[nextIndex(mode, index, visible.length, more)]?.entry.url,
    [visible, index, mode, more],
  )
  function go(n: number) {
    if (visible[n]) setUrl(visible[n].entry.url)
  }

  useLayoutEffect(() => {
    const element = rail.current!
    // clientHeight rounds away fractional pixels, which shifts the index in long albums.
    const height = element.getBoundingClientRect().height
    const top = index * height
    if (Math.abs(element.scrollTop - top) >= height / 2) element.scrollTop = top
  }, [index, activeUrl])
  const align = useEffectEvent((node: HTMLElement) => {
    node.scrollTop = index * node.getBoundingClientRect().height
  })
  const wheelStep = useEffectEvent((delta: number) => go(index + Math.sign(delta)))
  useLayoutEffect(() => {
    rail.current?.focus({ preventScroll: true })
  }, [fullscreen])
  useEffect(() => {
    const node = rail.current!
    const observer = new ResizeObserver(() => align(node))
    observer.observe(node)
    let last = -Infinity
    function wheel(event: WheelEvent) {
      if (event.ctrlKey || !event.deltaY || (event.target as HTMLElement).closest('select')) return
      event.preventDefault()
      // Don't let native snapping and the same wheel notch advance twice.
      if (event.timeStamp - last < 230) return
      last = event.timeStamp
      wheelStep(event.deltaY)
    }
    node.addEventListener('wheel', wheel, { passive: false })
    return () => {
      observer.disconnect()
      node.removeEventListener('wheel', wheel)
    }
  }, [])
  const fullScan = scanAll || (showPlaylist && !!filterText)
  const nearEnd = visible.length - index <= 8 && Object.values(enabled).some(Boolean)
  useEffect(() => {
    if (more && !loading && (fullScan || nearEnd)) readMore(fullScan)
  }, [more, loading, fullScan, nearEnd, readMore, items])
  useEffect(() => {
    if (!pendingNext) return
    if (activeUrl !== pendingNext || nextUrl || !more) {
      if (activeUrl === pendingNext && nextUrl) setUrl(nextUrl)
      setPendingNext(undefined)
    }
  }, [activeUrl, nextUrl, more, pendingNext])
  useEffect(() => {
    if (!interval || paused || showPlaylist || current?.kind !== 'image' || !nextUrl) return
    const timer = window.setTimeout(() => setUrl(nextUrl), interval * 1000)
    return () => clearTimeout(timer)
  }, [activeUrl, current?.kind, nextUrl, interval, paused, showPlaylist])

  function togglePlayback() {
    const element = player.current
    if (element) {
      if (element.paused) void element.play().catch(() => {})
      else element.pause()
    } else if (interval) setPaused(!paused)
    else {
      setPaused(false)
      setIntervalSeconds(3)
    }
  }
  function toggleQuiet() {
    setPlaylist(false)
    setQuiet(!quiet)
    rail.current?.focus({ preventScroll: true })
  }
  function keyDown(event: KeyboardEvent) {
    if (event.ctrlKey || event.metaKey || event.altKey) return
    const target = event.target as HTMLElement
    if (target.closest('input, select')) return
    const media = player.current
    switch (event.key.toLowerCase()) {
      case 'arrowdown':
      case 'pagedown':
      case 'j':
        go(index + 1)
        break
      case 'arrowup':
      case 'pageup':
      case 'k':
        go(index - 1)
        break
      case 'arrowright':
      case 'arrowleft':
        if (media)
          media.currentTime = Math.max(
            0,
            media.currentTime + (event.key === 'ArrowRight' ? preferences.seek : -preferences.seek),
          )
        else go(index + (event.key === 'ArrowRight' ? 1 : -1))
        break
      case ' ':
        if (target.closest('button') && target.matches(':focus-visible')) return
        togglePlayback()
        break
      case 'm':
        if (media) media.muted = !media.muted
        break
      case 'z':
        toggleQuiet()
        break
      default:
        return
    }
    event.preventDefault()
  }
  function filter(kind: FeedKind) {
    setEnabled({ ...enabled, [kind]: !enabled[kind] })
  }

  return (
    <Modal className="feed-dialog" label="媒体流" onClose={onClose}>
      <div
        className={'feed' + (quiet ? ' quiet' : '')}
        data-fullscreen="feed"
        onKeyDown={keyDown}
      >
        <header className="feed-bar" hidden={quiet}>
          <button
            className="btn"
            aria-label="播放列表"
            title="播放列表"
            aria-expanded={playlist}
            onClick={() => setPlaylist(!playlist)}
          >
            <ListMusic />
            {current ? index + 1 : 0} / {visible.length}
            {more ? '+' : ''}
          </button>
          <div className="feed-filters" role="group" aria-label="媒体类型">
            {filters.map(([kind, name, Icon]) => (
              <button key={kind} aria-pressed={enabled[kind]} onClick={() => filter(kind)}>
                <Icon />
                {name} {counts[kind]}
              </button>
            ))}
            <button
              aria-pressed={deep}
              onClick={() => setDeep(!deep)}
              title="递归读取当前目录下的媒体"
            >
              <FolderTree />
              含子目录
            </button>
          </div>
          <div className="feed-actions">
            {current && current.kind !== 'image' && (
              <div className="playback-slot" ref={setPlaybackSlot} />
            )}
            <button
              className="icon-btn"
              title="隐藏工具栏（Z）"
              aria-label="隐藏工具栏"
              onClick={toggleQuiet}
            >
              <EyeOff />
            </button>
            <FullscreenButton scope="feed" />
            <button
              className="icon-btn"
              title="退出媒体流（Esc）"
              aria-label="退出媒体流"
              onClick={onClose}
            >
              <X />
            </button>
          </div>
        </header>
        <div className="feed-body">
          {showPlaylist && (
            <FeedPlaylist
              items={matches}
              current={current}
              query={search}
              onQuery={setSearch}
              more={more}
              onMore={() => readMore()}
              scanningAll={fullScan}
              onScan={() => {
                if (fullScan) setSearch('')
                setScanAll(!fullScan)
              }}
              onChoose={(item) => {
                setUrl(item.entry.url)
                setPlaylist(false)
                rail.current?.focus()
              }}
            />
          )}
          <div
            className="feed-rail"
            ref={rail}
            tabIndex={0}
            aria-label="上下滚动切换媒体"
            onScroll={(event) => {
              const node = event.currentTarget
              const height = node.getBoundingClientRect().height
              if (height) go(Math.round(node.scrollTop / height))
            }}
          >
            {!current && (
              <p className="feed-empty">
                {loading
                  ? '正在查找媒体…'
                  : all.length
                    ? '当前筛选没有媒体，请打开上方的类型开关。'
                    : '这个范围内没有图片、视频或音频。'}
              </p>
            )}
            {/* Preserve native touch snapping without mounting a screen for every file. */}
            <div style={{ height: firstSlide * 100 + '%' }} />
            {visible.slice(firstSlide, endSlide).map((item, offset) => (
              <div className="feed-slide" key={item.entry.url} aria-hidden={item !== current}>
                {Math.abs(firstSlide + offset - index) === 1 && item.kind === 'image' && (
                  <img alt="" src={item.entry.thumbnailUrl ?? item.entry.url} />
                )}
                {item === current &&
                  (item.kind === 'image' ? (
                    <FeedImage entry={item.entry} />
                  ) : (
                    <MediaPlayer
                      controlsHost={playbackSlot}
                      autoSubtitles={preferences.subtitles}
                      entry={item.entry}
                      siblings={item.siblings}
                      kind={item.kind}
                      player={player}
                      feedMuted={feedMuted}
                      quiet={quiet && !fullscreen}
                      seek={preferences.seek}
                      onEnded={(element) => {
                        if (activeUrl === nextUrl) {
                          element.currentTime = 0
                          void element.play().catch(() => {})
                        } else if (nextUrl) setUrl(nextUrl)
                        else if (more) setPendingNext(activeUrl)
                      }}
                    />
                  ))}
              </div>
            ))}
            <div style={{ height: (visible.length - endSlide) * 100 + '%' }} />
          </div>
          {quiet && (
            <button
              className="icon-btn feed-reveal"
              aria-label="显示工具栏"
              title="显示工具栏（Z）"
              onClick={toggleQuiet}
            >
              <Eye />
            </button>
          )}
        </div>
        {error && (
          <p className="feed-error" role="alert">
            {error}
          </p>
        )}
        <footer className="feed-bar" hidden={quiet}>
          <div className="feed-title">
            <strong title={current?.entry.name}>{current?.entry.name ?? root.name}</strong>
            <small>
              {current?.folder ?? '媒体流'}
              {loading && ' · 正在扫描…'}
              {skipped > 0 && ' · 跳过 ' + skipped + ' 个无法读取的目录'}
            </small>
          </div>
          {current && renderStar(current.entry)}
          {current && <DownloadButton entry={current.entry} />}
          <PlaybackMode feed value={mode} change={setMode} />
          {current?.kind !== 'video' && current?.kind !== 'audio' && (
            <div className="feed-slideshow">
              <button
                className="icon-btn"
                aria-label={interval && !paused ? '暂停幻灯片' : '播放幻灯片'}
                title="图片幻灯片"
                onClick={() => {
                  if (!interval) setIntervalSeconds(3)
                  setPaused(!!interval && !paused)
                }}
              >
                {interval && !paused ? <Pause /> : <Play />}
              </button>
              <select
                aria-label="幻灯片间隔"
                value={interval}
                onChange={(e) => {
                  setPaused(false)
                  setIntervalSeconds(Number(e.target.value))
                }}
              >
                <option value={0}>幻灯片关</option>
                {slideshowIntervals.slice(1).map((s) => (
                  <option key={s} value={s}>
                    {s} 秒 / 张
                  </option>
                ))}
              </select>
            </div>
          )}
          <button
            className="icon-btn"
            disabled={index <= 0}
            aria-label="上一项"
            title="上一项（↑）"
            onClick={() => go(index - 1)}
          >
            <ChevronUp />
          </button>
          <button
            className="icon-btn"
            disabled={index >= visible.length - 1}
            aria-label="下一项"
            title="下一项（↓）"
            onClick={() => go(index + 1)}
          >
            <ChevronDown />
          </button>
        </footer>
        {fullscreen && (
          <FullscreenControls
            scope="feed"
            preferences={preferences}
            onBarChange={onBarChange}
            navigation={{ entries: fullscreenEntries, index, choose: go }}
            video={current?.kind === 'video'}
          />
        )}
      </div>
    </Modal>
  )
}
