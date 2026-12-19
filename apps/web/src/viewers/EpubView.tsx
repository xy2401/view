import { useEffect, useRef, useState } from 'react'
import { ChevronLeft, ChevronRight, Minus, Plus, Square, Volume2, Settings2 } from 'lucide-react'
import type { ViewerProps } from './registry'
import { PreviewError } from './PreviewError'
import { openBook, type Book } from './book'
import { readProgress, progressId, saveProgress } from './progress'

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

export default function EpubView({ entry, file, onDetails }: ViewerProps) {
  const [book, setBook] = useState<Book>()
  const id = progressId(entry, 'epub')
  const [saved] = useState(() => readProgress(id))
  const [position, move] = useState({ index: 0, offset: 0, anchor: '' })
  const [style, setStyle] = useState(preferences)
  const [settings, setSettings] = useState(false)
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(true)
  const [speaking, setSpeaking] = useState(false)
  const reading = useRef(false)
  const area = useRef<HTMLDivElement>(null)
  const { index } = position
  const count = book?.chapters.length || 0
  function jump(index: number, anchor = '') {
    if (index >= 0 && index < count) move({ index, offset: 0, anchor })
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
          语言: data.language, 出版社: data.publisher, 资源数: data.files.length,
        })
        if (saved >= 0 && saved < data.chapters.length)
          move({ index: Math.floor(saved), offset: saved % 1, anchor: '' })
      })
      .catch((err) => {
        if (!controller.signal.aborted) setError(err.message)
      })
    return () => {
      controller.abort()
      current?.close()
    }
  }, [entry.url, file, saved, onDetails])
  function stop() {
    if (reading.current) {
      reading.current = false
      speechSynthesis.cancel()
      setSpeaking(false)
    }
  }
  useEffect(() => {
    if (!book) return
    const controller = new AbortController()
    const node = area.current!
    let release: (() => void) | undefined
    let shown = false
    let timer: number
    setError('')
    setLoading(true)
    function save() {
      if (!shown) return
      const fraction = node.scrollTop / Math.max(1, node.scrollHeight - node.clientHeight)
      saveProgress(id, index + Math.min(0.999, Math.max(0, fraction)))
    }
    function scroll() {
      clearTimeout(timer)
      timer = window.setTimeout(save, 250)
    }
    void book
      .chapter(book.chapters[index].path, controller.signal)
      .then(async (result) => {
        if (controller.signal.aborted) return result.release()
        release = result.release
        node.replaceChildren(result.content)
        await Promise.all(
          [...node.querySelectorAll('img')].map((img) => img.decode().catch(() => {})),
        )
        if (controller.signal.aborted) return
        setLoading(false)
        node.scrollTop = (node.scrollHeight - node.clientHeight) * position.offset
        if (position.anchor)
          [...node.querySelectorAll<HTMLElement>('[data-anchor]')]
            .find((el) => el.dataset.anchor === position.anchor)
            ?.scrollIntoView({ block: 'start' })
        shown = true
        save()
      })
      .catch((err) => {
        if (!controller.signal.aborted) {
          setError(err.message)
          setLoading(false)
        }
      })
    window.addEventListener('pagehide', save)
    node.addEventListener('scroll', scroll)
    return () => {
      save()
      stop()
      clearTimeout(timer)
      window.removeEventListener('pagehide', save)
      node.removeEventListener('scroll', scroll)
      controller.abort()
      node.replaceChildren()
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
        if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return
        e.stopPropagation()
        e.preventDefault()
        jump(index + (e.key === 'ArrowLeft' ? -1 : 1))
      }}
    >
      {book && (
        <div className="media-tools">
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
          <button aria-label="上一章" disabled={!index} onClick={() => jump(index - 1)}>
            <ChevronLeft />
          </button>
          {index + 1} / {count}
          <button
            aria-label="下一章"
            disabled={index + 1 === count}
            onClick={() => jump(index + 1)}
          >
            <ChevronRight />
          </button>
          <button
            aria-label="阅读设置"
            title="阅读设置"
            aria-expanded={settings}
            onClick={() => setSettings(!settings)}
          >
            <Settings2 />
          </button>
          {'speechSynthesis' in window && (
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
