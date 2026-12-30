import { useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from 'react'
import { ChevronLeft, ChevronRight, ChevronsLeft, ChevronsRight, Minus, Plus, Square, Volume2, Settings2 } from 'lucide-react'
import { AppSelect } from '../AppSelect'
import type { ViewerProps } from './registry'
import { PreviewError } from './PreviewError'
import { openBook, type Book } from './book'
import { progressId, readBookProgress, saveProgress } from './progress'
import { readEpubPreferences } from './readerPreferences'
import { useAppliedViewerSettings } from './useViewerSetting'
import { saveViewerSettings } from './viewerSettings'
import { LayoutSelect, useReaderNavigation } from './ReadingControls'
import { textPages, type PageInfo, type TextPosition } from './textPages'
import { loadSection, picturePages } from './picturePages'
import { useReadAloud } from './useReadAloud'
import { useSoundTurn } from './useSoundTurn'
import { VoiceSelect } from './VoiceSelect'
import { PageCount } from './PageCount'

export default function EpubView({ entry, file, onDetails, onPackageInfo, browsingPackage }: ViewerProps) {
  const [book, setBook] = useState<Book>()
  const id = progressId(entry, 'epub')
  const [saved] = useState(() => readBookProgress(id))
  const [position, move] = useState<TextPosition & { index: number; fragment?: string; end?: boolean }>({
    index: 0, fraction: 0,
  })
  const [style, updateStyle] = useState(readEpubPreferences)
  useAppliedViewerSettings('epub', () => updateStyle(readEpubPreferences()))
  function setStyle(next: typeof style) {
    updateStyle(next)
    saveViewerSettings('epub', next)
  }
  const [pictures, setPictures] = useState(false)
  const [pages, setPages] = useState<PageInfo>()
  const view = useRef<ReturnType<typeof textPages> | ReturnType<typeof picturePages> | null>(null)
  const progress = useRef({ ...saved })
  const paged = pictures || style.flow === 'paged'
  const mode = paged ? style.layout : 'scroll'
  const refresh = useEffectEvent((force = false) => {
    if (!browsingPackage) view.current?.layout(mode, style, force)
  })
  const [settings, setSettings] = useState(false)
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(true)
  const speech = useReadAloud(style.voiceURI, settings && !pictures)
  const canRead = !pictures && speech.supported
  const area = useRef<HTMLDivElement>(null)
  const { index } = position
  const count = book?.chapters.length || 0
  function jump(index: number, fragment = '', end = false) {
    if (index >= 0 && index < count) move({ index, fraction: 0, fragment, end })
  }
  function turn(direction: number) {
    if (loading || view.current?.turn(direction)) return
    const target = pictures && pages
      ? direction > 0 ? pages.last : pages.first - 2
      : index + direction
    jump(target, '', direction < 0 && paged)
  }
  useReaderNavigation(area, !!book && !browsingPackage, paged, turn)
  const nextDisabled = loading || ((!pages || pages.last === pages.total) && (pictures || index === count - 1))
  const sound = useSoundTurn('epub', !!book && paged && !browsingPackage && !error, () => {
    if (pages && !nextDisabled) turn(1)
  }, speech.stop)
  // Measure once the reading toolbar and the loading indicator have settled.
  useLayoutEffect(() => {
    refresh()
  }, [mode, style, browsingPackage, settings, loading])
  function changeMode(next: typeof mode) {
    setStyle(next === 'scroll' ? { ...style, flow: 'scroll' } : { ...style, flow: 'paged', layout: next })
  }
  useEffect(() => {
    const controller = new AbortController()
    let current: Book | undefined
    void openBook(entry, file, controller.signal)
      .then((data) => {
        if (controller.signal.aborted) return data.close()
        current = data
        setBook(data)
        onDetails?.({
          书名: data.title, 作者: data.author, 章节数: data.chapters.length,
          语言: data.language, 出版社: data.publisher, 清单资源数: !entry.bookRoot && data.files.length,
        })
        onPackageInfo?.(data.contents)
        if (saved.value < data.chapters.length)
          move({ index: Math.floor(saved.value), fraction: saved.value % 1, location: saved.location })
      })
      .catch((err) => {
        if (!controller.signal.aborted) setError(err.message)
      })
    return () => {
      controller.abort()
      current?.close()
    }
  }, [entry.url, file, saved, onDetails, onPackageInfo])
  useEffect(() => {
    if (browsingPackage) speech.stop()
  }, [browsingPackage])
  useEffect(() => {
    if (!book) return
    const controller = new AbortController()
    const node = area.current!
    const item = book.chapters[index]
    let release: (() => void) | undefined
    let timer: number | undefined
    setError('')
    setLoading(true)
    setPages(undefined)
    function record({ fraction, location }: TextPosition) {
      progress.current = { value: index + fraction, location }
      clearTimeout(timer)
      timer = window.setTimeout(flush, 200)
    }
    function flush() {
      if (timer === undefined) return
      clearTimeout(timer)
      timer = undefined
      saveProgress(id, progress.current.value, { location: progress.current.location })
    }
    const observer = new ResizeObserver(() => refresh())
    function fontsChanged() {
      refresh(true)
    }
    void loadSection(book, index, controller.signal)
      .then((result) => {
        if (controller.signal.aborted) return result.release()
        release = result.release
        const picture = item.fixed && result.picture
        setPictures(!!picture)
        if (picture) {
          view.current = picturePages(node, book, index, picture, setPages, refresh)
          record({ fraction: 0 })
        } else {
          view.current = textPages(node, result.content, position, (at, info) => {
            setPages(info)
            record(at)
          })
        }
        setLoading(false)
        observer.observe(node)
        document.fonts.addEventListener('loadingdone', fontsChanged)
      })
      .catch((err) => {
        if (!controller.signal.aborted) {
          setLoading(false)
          setPictures(false)
          setError(err.message)
        }
      })
    window.addEventListener('pagehide', flush)
    return () => {
      flush()
      speech.stop()
      observer.disconnect()
      document.fonts.removeEventListener('loadingdone', fontsChanged)
      window.removeEventListener('pagehide', flush)
      controller.abort()
      view.current?.dispose()
      view.current = null
      release?.()
    }
  }, [book, position, id, index])
  function follow(target: HTMLElement) {
    const link = target.closest<HTMLElement>('[data-chapter]')
    if (link && book)
      jump(
        book.chapters.findIndex((c) => c.path === link.dataset.chapter),
        link.dataset.fragment,
      )
  }
  if (error && !book) return <PreviewError>{error}</PreviewError>
  return (
    <div
      className="reader"
      data-paper={style.theme}
      data-serif={style.serif}
      onKeyDown={(e) => {
        if ((e.target as HTMLElement).closest('select, input')) return
        if (e.key === 'Enter') follow(e.target as HTMLElement)
      }}
    >
      {book && (
        <div className="media-tools reader-tools">
          <AppSelect
            aria-label="章节目录"
            title={book.title}
            value={index}
            onChange={(e) => jump(Number(e.target.value))}
          >
            {book.chapters.map((c, i) => (
              <option key={i} value={i}>
                {i + 1} · {c.title}
              </option>
            ))}
          </AppSelect>
          <div className="reader-chapters">
            <button aria-label="上一章" title="上一章" disabled={!index} onClick={() => jump(index - 1)}>
              <ChevronsLeft />
            </button>
            <PageCount className="chapter-count" first={index + 1} total={count} />
            <button
              aria-label="下一章" title="下一章"
              disabled={index + 1 === count}
              onClick={() => jump(index + 1)}
            >
              <ChevronsRight />
            </button>
          </div>
          {paged && (
            <div className="reader-pagination">
              <button
                aria-label="上一页" title="上一页"
                disabled={loading || ((!pages || pages.first === 1) && (pictures || index === 0))}
                onClick={() => turn(-1)}
              >
                <ChevronLeft />
              </button>
              <span aria-live="polite">
                <span className="reader-unit">{pictures ? '第 ' : '本章第 '}</span>
                <PageCount
                  first={pages?.first}
                  last={pages?.last}
                  total={pages?.total}
                  reserveRange={style.layout !== 'single'}
                />
                <span className="reader-unit"> 页</span>
              </span>
              <button
                aria-label="下一页" title="下一页"
                disabled={nextDisabled}
                onClick={() => turn(1)}
              >
                <ChevronRight />
              </button>
            </div>
          )}
          {sound.button}
          <LayoutSelect value={mode} change={changeMode} reflow={!pictures} paired={!!pages && pages.last > pages.first} />
          <button
            aria-label="阅读设置"
            title="阅读设置"
            aria-expanded={settings}
            onClick={() => setSettings(!settings)}
          >
            <Settings2 />
          </button>
          {canRead && (
            <button
              disabled={loading}
              aria-label={speech.speaking ? '停止朗读' : '朗读本章'}
              title={speech.speaking ? '停止朗读' : '朗读本章'}
              onClick={() => {
                if (speech.speaking) return speech.stop()
                sound.stop()
                speech.start(area.current!.innerText)
              }}
            >
              {speech.speaking ? <Square /> : <Volume2 />}
            </button>
          )}
        </div>
      )}
      {settings && (
        <div className="media-tools reader-settings">
          <AppSelect
            aria-label="阅读背景"
            value={style.theme}
            onChange={(e) => setStyle({ ...style, theme: e.target.value })}
          >
            <option value="auto">跟随应用</option>
            <option value="paper">白纸</option>
            <option value="sepia">暖纸</option>
            <option value="night">夜间</option>
          </AppSelect>
          <button onClick={() => setStyle({ ...style, serif: !style.serif })}>
            {style.serif ? '衬线' : '无衬线'}
          </button>
          <button
            aria-label="减小字号"
            disabled={style.size <= 13}
            onClick={() => setStyle({ ...style, size: style.size - 1 })}
          >
            <Minus />
          </button>
          <span className="count-value">{style.size}</span>
          <button
            aria-label="增大字号"
            disabled={style.size >= 32}
            onClick={() => setStyle({ ...style, size: style.size + 1 })}
          >
            <Plus />
          </button>
          <AppSelect
            aria-label="行距"
            value={style.spacing}
            onChange={(e) => setStyle({ ...style, spacing: Number(e.target.value) })}
          >
            {[1.5, 1.8, 2.1].map((n) => (
              <option key={n} value={n}>
                {n} 倍行距
              </option>
            ))}
          </AppSelect>
          {canRead && (
            <label className="reader-voice">
              朗读语音
              <VoiceSelect label="朗读语音" value={style.voiceURI} voices={speech.voices}
                supported={speech.supported} change={(voiceURI) => setStyle({ ...style, voiceURI })} />
            </label>
          )}
        </div>
      )}
      {error || speech.unavailable ? (
        <p role="alert" className="error">
          {error || '未找到本机朗读语音，请检查系统语音设置。'}
        </p>
      ) : loading || speech.waiting ? (
        <small role="status">{loading ? '正在读取电子书…' : '正在加载本机朗读语音…'}</small>
      ) : null}
      <div
        className="reader-page"
        ref={area}
        tabIndex={0}
        aria-label={book?.title}
        style={{
          fontSize: style.size,
          lineHeight: style.spacing,
        }}
        onClick={(e) => follow(e.target as HTMLElement)}
      />
      {sound.dialog}
    </div>
  )
}
