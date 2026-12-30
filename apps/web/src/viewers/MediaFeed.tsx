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
import { PageCount } from './PageCount'
import {
  ChevronDown,
  ChevronUp,
  Eye,
  EyeOff,
  FolderTree,
  Image,
  ListMusic,
  Music2,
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
import { SlideshowControls, startSlideshow } from './SlideshowControls'
import { useSoundTurn } from './useSoundTurn'
import { PlaybackMode, nextIndex, usePlaybackMode } from './PlaybackMode'
import type { PlaybackControl } from './NativePlayer'
import { MediaPlayer } from './MediaPlayer'
import { mediaStep, useMediaWheel } from './mediaNavigation'
import { useMediaFeed, type FeedItem, type FeedKind } from './useMediaFeed'
import type { ChangeBar, ViewerPreferences } from '../settings/preferences'

const filters = [
  ['image', '图片', Image],
  ['video', '视频', Video],
  ['audio', '音频', Music2],
] as const

export function MediaFeed({
  observed,
  preferences,
  onBarChange,
  onOptionsChange,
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
  onOptionsChange: (change: Partial<Pick<ViewerPreferences, 'feedSlideshow' | 'interval' | 'recursive' | 'muted'>>) => void
  place: Place
  root: LocationRef
  entries: Entry[]
  start: FeedItem | null
  renderStar: (entry: Entry) => ReactNode
  onClose: () => void
  onUnauthorized: () => void
  error: string
}) {
  const [mode, setMode] = usePlaybackMode('feed')
  const { recursive: deep, interval, feedSlideshow } = preferences
  const [enabled, setEnabled] = useState({ image: true, video: true, audio: true })
  const [playlist, setPlaylist] = useState(false)
  const fullscreen = useFullscreen('feed')
  const showPlaylist = playlist && !fullscreen
  const [quiet, setQuiet] = useState(false)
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
  const player = useRef<PlaybackControl>(null)
  const [playbackSlot, setPlaybackSlot] = useState<HTMLDivElement | null>(null)
  const [engineSlot, setEngineSlot] = useState<HTMLDivElement | null>(null)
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
  useMediaWheel(rail, (delta) => go(index + delta))
  useLayoutEffect(() => {
    rail.current?.focus({ preventScroll: true })
  }, [fullscreen])
  useEffect(() => {
    const node = rail.current!
    const observer = new ResizeObserver(() => align(node))
    observer.observe(node)
    return () => observer.disconnect()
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
  const sound = useSoundTurn('feed', current?.kind === 'image', () => {
    if (showPlaylist) return
    const next = visible.findIndex((item, i) => i > index && item.kind === 'image')
    if (next !== -1) go(next)
  }, () => {
    if (feedSlideshow) onOptionsChange({ feedSlideshow: false })
  })
  const playing = feedSlideshow && !showPlaylist && !sound.open && current?.kind === 'image'
  useEffect(() => {
    if (!playing || !nextUrl || nextUrl === activeUrl) return
    return startSlideshow(interval, () => setUrl(nextUrl))
  }, [activeUrl, nextUrl, interval, playing])

  function togglePlayback() {
    const element = player.current
    if (element) {
      if (element.paused) void element.play().catch(() => {})
      else element.pause()
    } else if (current?.kind === 'image') {
      sound.stop()
      onOptionsChange({ feedSlideshow: !feedSlideshow })
    }
  }
  function toggleQuiet() {
    setPlaylist(false)
    setQuiet(!quiet)
    rail.current?.focus({ preventScroll: true })
  }
  function keyDown(event: KeyboardEvent) {
    if (event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey || event.nativeEvent.isComposing) return
    const target = event.target as HTMLElement
    if (target.isContentEditable || target.closest('input, select, textarea, .sound-dialog')) return
    const media = player.current
    const step = mediaStep(event.key)
    if (step) {
      if (event.shiftKey) return
      event.preventDefault()
      if (media && (event.key === 'ArrowLeft' || event.key === 'ArrowRight')) {
        const seek = current?.kind === 'audio' ? preferences.audioSeek : preferences.seek
        media.currentTime = Math.max(0, media.currentTime + step * seek)
      } else go(index + step)
      return
    }
    switch (event.key.toLowerCase()) {
      case 'j':
        go(index + 1)
        break
      case 'k':
        go(index - 1)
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

  const slideshow = current?.kind === 'image' && (
    <>
      <SlideshowControls playing={feedSlideshow} toggle={togglePlayback} seconds={interval}
        change={(interval) => {
          sound.stop()
          onOptionsChange({ interval, feedSlideshow: true })
        }} />
      {sound.button}
    </>
  )
  return (
    <Modal className="feed-dialog" label="媒体流" onClose={onClose}>
      <div
        className={'feed' + (quiet ? ' quiet' : '')}
        data-fullscreen="feed"
        onKeyDown={keyDown}
      >
        {sound.dialog}
        <header className="feed-bar" hidden={quiet}>
          <button
            className="btn"
            aria-label="播放列表"
            title="播放列表"
            aria-expanded={playlist}
            onClick={() => setPlaylist(!playlist)}
          >
            <ListMusic />
            <PageCount first={current ? index + 1 : 0} total={visible.length}
              suffix={<bdi className="count-more">{more ? '+' : ''}</bdi>} />
          </button>
          <div className="feed-filters" role="group" aria-label="媒体类型">
            {filters.map(([kind, name, Icon]) => (
              <button key={kind} aria-pressed={enabled[kind]} onClick={() => filter(kind)}>
                <Icon />
                {name} <bdi className="count-value">{counts[kind]}</bdi>
              </button>
            ))}
            <button
              aria-pressed={deep}
              onClick={() => onOptionsChange({ recursive: !deep })}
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
                      engineHost={engineSlot}
                      videoOrder={preferences.videoOrder}
                      audioEngine={preferences.audioEngine}
                      autoSubtitles={item.kind === 'audio' ? preferences.lyrics : preferences.subtitles}
                      entry={item.entry}
                      siblings={item.siblings}
                      kind={item.kind}
                      player={player}
                      feedMuted={feedMuted}
                      onFeedMute={(muted) => onOptionsChange({ muted })}
                      quiet={quiet && !fullscreen}
                      seek={item.kind === 'audio' ? preferences.audioSeek : preferences.seek}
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
          {!fullscreen && slideshow}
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
            preferences={preferences.bars.feed}
            onBarChange={onBarChange}
            navigation={{ entries: fullscreenEntries, index, choose: go }}
            video={current?.kind === 'video'}
          >
            {slideshow}
            {current?.kind === 'video' && <div className="engine-slot" ref={setEngineSlot} />}
          </FullscreenControls>
        )}
      </div>
    </Modal>
  )
}
