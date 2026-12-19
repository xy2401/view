import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { ChevronLeft, ChevronRight, ChevronsLeft, ChevronsRight, Minus, Plus, Square, Volume2, Settings2 } from 'lucide-react'
import type { ViewerProps } from './registry'
import { PreviewError } from './PreviewError'
import { openBook, type Book } from './book'
import { progressId, readBookProgress, saveProgress } from './progress'
import { LayoutSelect, useReaderNavigation } from './ReadingControls'
import { textPages, type PageInfo, type TextPosition } from './textPages'
import { loadSection, picturePages } from './picturePages'

const key = 'view.reader.v1'
function preferences() {
  let value
  try {
    value = JSON.parse(localStorage.getItem(key) || '{}')
  } catch {
    /* optional */
  }
  return {
    size: Number.isInteger(value?.size) ? Math.max(13, Math.min(32, value.size)) : 18,
    theme: ['paper', 'sepia', 'night'].includes(value?.theme) ? String(value.theme) : 'auto',
    serif: value?.serif !== false,
    spacing: value?.spacing === 1.5 || value?.spacing === 2.1 ? Number(value.spacing) : 1.8,
  }
}

export default function EpubView({ entry, file, onDetails, onPackageInfo, browsingPackage }: ViewerProps) {
  const [book, setBook] = useState<Book>()
  const id = progressId(entry, 'epub')
  const [saved] = useState(() => readBookProgress(id))
  const [position, move] = useState<TextPosition & { index: number; fragment?: string; end?: boolean }>({
    index: 0, fraction: 0,
  })
  const [layout, setLayout] = useState(saved.layout ?? 'auto')
  const [flow, setFlow] = useState(saved.flow ?? 'scroll')
  const [pictures, setPictures] = useState(false)
  const [pages, setPages] = useState<PageInfo>()
  const view = useRef<ReturnType<typeof textPages> | ReturnType<typeof picturePages> | null>(null)
  const progress = useRef({ ...saved })
  const paged = pictures || flow === 'paged'
  const mode = paged ? layout : 'scroll'
  const currentMode = useRef<typeof mode>(mode)
  const [style, setStyle] = useState(preferences)
  const [settings, setSettings] = useState(false)
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(true)
  const [speaking, setSpeaking] = useState(false)
  const reading = useRef(false)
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
  function save() {
    const { value, ...options } = progress.current
    saveProgress(id, value, options)
  }
  useReaderNavigation(area, !!book && !browsingPackage, paged, turn)
  // Measure once the reading toolbar and the loading indicator have settled.
  useLayoutEffect(() => {
    currentMode.current = mode
    if (!browsingPackage) view.current?.layout(mode)
  }, [mode, style, browsingPackage, settings, loading])
  function changeMode(next: typeof mode) {
    if (!pictures) {
      const flow = next === 'scroll' ? 'scroll' : 'paged'
      progress.current.flow = flow
      setFlow(flow)
    }
    if (next !== 'scroll') {
      progress.current.layout = next
      setLayout(next)
    }
    save()
  }
  useEffect(() => {
    try {
      localStorage.setItem(key, JSON.stringify(style))
    } catch {
      /* optional */
    }
  }, [style])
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
  function stop() {
    if (reading.current) {
      reading.current = false
      speechSynthesis.cancel()
      setSpeaking(false)
    }
  }
  useEffect(() => {
    if (browsingPackage) stop()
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
      progress.current = { ...progress.current, value: index + fraction, location }
      clearTimeout(timer)
      timer = window.setTimeout(flush, 200)
    }
    function flush() {
      if (timer === undefined) return
      clearTimeout(timer)
      timer = undefined
      save()
    }
    function refresh() {
      view.current?.layout(currentMode.current)
    }
    const observer = new ResizeObserver(refresh)
    function fontsChanged() {
      view.current?.layout(currentMode.current, true)
    }
    void loadSection(book, index, controller.signal)
      .then((result) => {
        if (controller.signal.aborted) return result.release()
        release = result.release
        const picture = item.fixed && result.picture
        setPictures(!!picture)
        if (picture) {
          view.current = picturePages(node, book, index, picture, setPages)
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
      stop()
      observer.disconnect()
      document.fonts.removeEventListener('loadingdone', fontsChanged)
      window.removeEventListener('pagehide', flush)
      controller.abort()
      view.current?.dispose()
      view.current = null
      release?.()
    }
  }, [book, position, id, index])
  function readAloud() {
    if (reading.current) return stop()
    const lines =
      area
        .current!.innerText.match(/[^。！？\n.!?]{1,180}[。！？.!?]?/gu)
        ?.filter((s) => s.trim()) ?? []
    const local = speechSynthesis.getVoices().filter((voice) => voice.localService)
    if (!local.length) {
      setError('未找到本机朗读语音，请检查系统语音设置。')
      return
    }
    const voice =
      local.find((voice) =>
        voice.lang.startsWith(/[\u4e00-\u9fff]/.test(lines.slice(0, 6).join('')) ? 'zh' : 'en'),
      ) ?? local[0]
    setError('')
    reading.current = true
    setSpeaking(true)
    let line = 0
    function speak() {
      if (!reading.current || line >= lines.length) return stop()
      const speech = new SpeechSynthesisUtterance(lines[line++])
      speech.voice = voice
      speech.onend = speak
      speech.onerror = stop
      speechSynthesis.speak(speech)
    }
    speak()
  }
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
          <select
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
          </select>
          <div className="reader-chapters">
            <button aria-label="上一章" title="上一章" disabled={!index} onClick={() => jump(index - 1)}>
              <ChevronsLeft />
            </button>
            <span className="chapter-count">{index + 1} / {count}</span>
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
                {pages ? (
                  <>
                    <span>{pictures ? '第 ' : '本章第 '}</span>
                    {pages.first}{pages.last !== pages.first && '–' + pages.last} / {pages.total}
                    <span> 页</span>
                  </>
                ) : '—'}
              </span>
              <button
                aria-label="下一页" title="下一页"
                disabled={loading || ((!pages || pages.last === pages.total) && (pictures || index === count - 1))}
                onClick={() => turn(1)}
              >
                <ChevronRight />
              </button>
            </div>
          )}
          <LayoutSelect value={mode} change={changeMode} reflow={!pictures} paired={!!pages && pages.last > pages.first} />
          <button
            aria-label="阅读设置"
            title="阅读设置"
            aria-expanded={settings}
            onClick={() => setSettings(!settings)}
          >
            <Settings2 />
          </button>
          {!pictures && 'speechSynthesis' in window && (
            <button
              disabled={loading}
              aria-label={speaking ? '停止朗读' : '朗读本章'}
              title={speaking ? '停止朗读' : '朗读本章'}
              onClick={readAloud}
            >
              {speaking ? <Square /> : <Volume2 />}
            </button>
          )}
        </div>
      )}
      {settings && (
        <div className="media-tools">
          <select
            aria-label="阅读背景"
            value={style.theme}
            onChange={(e) => setStyle({ ...style, theme: e.target.value })}
          >
            <option value="auto">跟随应用</option>
            <option value="paper">白纸</option>
            <option value="sepia">暖纸</option>
            <option value="night">夜间</option>
          </select>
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
          {style.size}
          <button
            aria-label="增大字号"
            disabled={style.size >= 32}
            onClick={() => setStyle({ ...style, size: style.size + 1 })}
          >
            <Plus />
          </button>
          <select
            aria-label="行距"
            value={style.spacing}
            onChange={(e) => setStyle({ ...style, spacing: Number(e.target.value) })}
          >
            {[1.5, 1.8, 2.1].map((n) => (
              <option key={n} value={n}>
                {n} 倍行距
              </option>
            ))}
          </select>
        </div>
      )}
      {error ? (
        <p role="alert" className="error">
          {error}
        </p>
      ) : (
        loading && <small role="status">正在读取电子书…</small>
      )}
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
    </div>
  )
}
