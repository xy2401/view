import {
  Archive, AudioLines, BookOpen, ChevronRight, Clapperboard, FileCode2, FileQuestion,
  FileText, Image, Layers, NotebookText, Presentation, Sheet, Video, type LucideIcon,
} from 'lucide-react'
import { AppSelect } from '../AppSelect'
import { captionLanguages } from '../sources/subtitles'
import { modes } from '../viewers/PlaybackMode'
import { playbackRates, type Mode } from '../viewers/playback'
import { BarPositionSelect } from './BarPositionSelect'
import { slideshowIntervals } from './browsing'
import { readingGroups } from './ReadingSettings'
import { Range, Toggle, type Group, type Row } from './SettingControls'
import { VideoPriority } from './VideoPriority'
import {
  fullscreenViewers, setBar, setOpenMode, viewers,
  type OpenMode, type ViewerPreferences,
} from './preferences'
import { engineNames } from './videoEngines'
import { hasFullscreenBars, hasOpenMode, type ViewerId } from './viewerOptions'

export const catalog: Record<ViewerId, { title: string; formats: string; icon: LucideIcon }> = {
  image: { title: fullscreenViewers.image, formats: 'JPG、PNG、WebP、HEIF、RAW 等', icon: Image },
  video: { title: fullscreenViewers.video, formats: 'MP4、MOV、MKV、M3U8 等', icon: Video },
  audio: { title: viewers.audio.label, formats: 'MP3、FLAC、WAV、Opus 等', icon: AudioLines },
  pdf: { title: viewers.pdf.label, formats: 'PDF 文档', icon: FileText },
  epub: { title: viewers.epub.label, formats: '电子书、固定版式画册', icon: BookOpen },
  office: { title: viewers.office.label, formats: 'DOCX、PPTX', icon: Presentation },
  sheet: { title: viewers.sheet.label, formats: 'Excel · XLS、XLSX、XLSB、ODS', icon: Sheet },
  psd: { title: 'PSD', formats: 'Photoshop · PSD、PSB', icon: Layers },
  text: { title: viewers.text.label, formats: 'TXT、日志、配置文件、源代码等', icon: FileCode2 },
  markdown: { title: viewers.markdown.label, formats: 'MD、MARKDOWN', icon: NotebookText },
  archive: { title: viewers.archive.label, formats: 'ZIP、RAR、7Z、CBZ、CBR', icon: Archive },
  feed: { title: fullscreenViewers.feed, formats: '连续浏览图片、视频和音频', icon: Clapperboard },
  other: { title: viewers.other.label, formats: '未识别格式的打开方式', icon: FileQuestion },
}

export const viewerIds = Object.keys(catalog) as ViewerId[]
const files = viewerIds.filter((id) => id !== 'feed' && id !== 'other')
export const viewerCount = files.length

export function ViewerOverview({ open, customized }: {
  open: (id: ViewerId) => void
  customized: (id: ViewerId) => boolean
}) {
  function entry(id: ViewerId) {
    const { title, formats, icon: Icon } = catalog[id]
    const changed = customized(id)
    return (
      <button key={id} aria-label={title} aria-description={formats + (changed ? '，已自定义' : '，默认设置')}
        data-viewer={id} onClick={() => open(id)}>
        <Icon aria-hidden="true" />
        <span>
          <strong>{title}</strong>
          <small>{formats}</small>
        </span>
        {changed && <small className="viewer-custom">已自定义</small>}
        <ChevronRight aria-hidden="true" />
      </button>
    )
  }
  return (
    <div className="viewer-overview">
      <section>
        <h3>{viewerCount} 个文件预览器</h3>
        <div className="viewer-list">{files.map(entry)}</div>
      </section>
      <section>
        <h3>相关设置</h3>
        <div className="viewer-list">{entry('feed')}{entry('other')}</div>
      </section>
    </div>
  )
}

type Choice = readonly [string | number, string]
const intervalChoices = slideshowIntervals.map((s): Choice => [s, s + ' 秒'])
function select(name: string, value: unknown, list: readonly Choice[], change: (value: string) => void,
  hint?: string, label = name): Row {
  return {
    name, hint, keywords: list.map(([, text]) => text).join(' '),
    control: <AppSelect aria-label={label} value={String(value)} onChange={(e) => change(e.target.value)}>
      {list.map(([v, title]) => <option key={v} value={v}>{title}</option>)}
    </AppSelect>,
  }
}
function toggle(name: string, value: boolean, change: (v: boolean) => void, hint?: string): Row {
  return { name, hint, control: <Toggle label={name} value={value} change={change} /> }
}

export function viewerGroups(
  id: ViewerId,
  prefs: ViewerPreferences,
  update: (patch: Partial<ViewerPreferences>) => void,
  values: Record<string, unknown>,
  change: (patch: Record<string, unknown>) => void,
): Group[] {
  const result: Group[] = []
  if (hasOpenMode(id)) {
    const spec = viewers[id]
    const choices: Choice[] = [['preview', spec.preview]]
    if (spec.source) choices.push(['source', id === 'markdown' ? '源码' : '按文本查看'])
    if (spec.package) choices.push(['package', '浏览压缩包（可用时）'])
    choices.push(['hex', '十六进制'])
    result.push({
      title: '打开方式',
      rows: [select('默认打开方式', prefs.openAs[id] ?? 'preview', choices,
        (mode) => update({ openAs: setOpenMode(prefs.openAs, id, mode as OpenMode) }),
        undefined, spec.label + ' 默认打开方式')],
    })
  }

  if (id === 'image' || id === 'archive' || id === 'pdf' || id === 'epub' || id === 'psd' || id === 'office' || id === 'feed') {
    result.push(...readingGroups(id, values, change))
  }
  if (id === 'image') {
    result.push({ title: '浏览', rows: [
      toggle('透明背景棋盘格', prefs.checkerboard, (checkerboard) => update({ checkerboard }), '方便辨认透明区域，与图片工具栏同步。'),
      select('幻灯片间隔', prefs.browsing.seconds, intervalChoices,
        (value) => update({ browsing: { ...prefs.browsing, seconds: Number(value) } }), '与图片工具栏同步，媒体流单独记忆。'),
    ] })
  }

  if (id === 'video' || id === 'audio' || id === 'feed') {
    const title = catalog[id].title
    const mode = select('播放模式', values.mode, (Object.keys(modes) as Mode[])
      .filter((v) => id !== 'feed' || v !== 'stop').map((v) => [v, modes[v][0]]),
      (mode) => change({ mode }), undefined, title + '播放模式')
    if (id === 'feed') {
      result.unshift({ title: '连续播放', rows: [
        mode,
        toggle('包含子目录', prefs.recursive, (recursive) => update({ recursive }), '递归查找图片、视频和音频。'),
        toggle('默认静音', prefs.muted, (muted) => update({ muted }), '部分浏览器会限制有声自动播放。'),
        toggle('自动播放图片', prefs.feedSlideshow, (feedSlideshow) => update({ feedSlideshow })),
        select('图片幻灯片间隔', prefs.interval, intervalChoices,
          (s) => update({ interval: Number(s) }), '与媒体流工具栏同步，图片预览单独记忆。'),
      ], note: '音量和倍速分别沿用音频、视频预览器的设置。' })
    } else {
      const video = id === 'video'
      const captions = video ? '字幕' : '歌词'
      const rate = Number(values.rate)
      const rates = [...new Set([...playbackRates, rate])].sort((a, b) => a - b)
      const rows: Row[] = [
        toggle(title + '自动播放', video ? prefs.autoplayVideo : prefs.autoplayAudio,
          (v) => update(video ? { autoplayVideo: v } : { autoplayAudio: v }),
          '在右侧预览、双击打开或切换到' + title + '时自动播放。'),
        mode,
        select('播放倍速', rate, rates.map((r) => [r, r + '×']), (r) => change({ rate: Number(r) }),
          undefined, title + '播放倍速'),
        { name: '音量', control: <Range label={title + '音量'} value={Number(values.volume) * 100}
          min={0} max={100} unit="%" change={(v) => change({ volume: v / 100 })} /> },
        toggle(title + '静音', !!values.muted, (muted) => change({ muted })),
        select(title + '快进和快退', video ? prefs.seek : prefs.audioSeek, [5, 10, 30].map((s) => [s, s + ' 秒']),
          (v) => update(video ? { seek: Number(v) } : { audioSeek: Number(v) }), '在媒体流或聚焦播放器时使用左右方向键。'),
      ]
      if (video) rows.push(toggle('悬停预览视频', prefs.hoverVideo, (hoverVideo) => update({ hoverVideo }),
        '鼠标停在缩略图上时静音播放。远程位置会读取视频数据。'))
      result.push({ title: '播放', rows })
      if (window.viewDesktop?.nativeMedia) {
        result.push({ title: '本地播放引擎', rows: video ? [
          select('视频播放引擎', values.engine, [['auto', '自动 · 按设置顺序'], ...Object.entries(engineNames)],
            (engine) => change({ engine }), '仅用于本地视频，不可用时自动尝试其他引擎。'),
          {
            name: '视频播放优先级', wide: true, keywords: 'mpv FFmpeg Chromium 硬件解码 软件解码 硬解 软解 排序 ZIP CBZ Store',
            hint: '从左到右依次尝试。拖动或点击箭头调整顺序后，播放引擎恢复自动。',
            control: <VideoPriority order={prefs.videoOrder} onChange={(videoOrder) => {
              update({ videoOrder })
              change({ engine: 'auto' })
            }} />,
          },
        ] : [
          select('音频播放引擎', prefs.audioEngine, [['mpv', '内置 mpv'], ['browser', '浏览器']],
            (v) => update({ audioEngine: v === 'browser' ? 'browser' : 'mpv' }),
            '仅用于本地音频。内置播放器无法播放时自动尝试浏览器。'),
        ] })
      }
      result.push({ title: captions, rows: [
        toggle('自动匹配' + captions, video ? prefs.subtitles : prefs.lyrics, (v) => {
          update(video ? { subtitles: v } : { lyrics: v })
          change({ captionsOff: false })
        }, '自动加载同目录的匹配' + captions + '，关闭后仍可手动选择。'),
        select(captions + '偏好', values.captionsOff ? 'off' : values.captionLanguage ?? '',
          [['', '默认匹配'], ['off', '关闭' + captions], ...captionLanguages.map(({code, label}): Choice => [code, label])],
          (v) => change(v === 'off' ? { captionsOff: true } : { captionsOff: false, captionLanguage: v || null }),
          '自动匹配时优先使用所选语言。'),
      ] })
    }
  }

  if ('soundThreshold' in values) {
    result.push({ title: '语音翻页', rows: [{
      name: '触发阈值', hint: '调低更灵敏。点阅读工具栏的麦克风图标可试音并开启翻页。',
      control: <Range label={catalog[id].title + ' 语音翻页触发阈值'} value={Number(values.soundThreshold)}
        min={10} max={90} unit="%" change={(soundThreshold) => change({ soundThreshold })} />,
    }] })
  }
  if (hasFullscreenBars(id)) {
    const rows: Row[] = []
    for (const bar of ['filmstrip', 'toolbar'] as const) {
      if (id === 'pdf' && bar === 'filmstrip') continue
      rows.push({
        name: bar === 'toolbar' ? '全屏工具栏' : '全屏胶卷栏',
        hint: bar === 'toolbar' ? '隐藏后，单击画面或按 Tab 可临时显示，按 Esc 退出全屏。' : undefined,
        control: <BarPositionSelect bar={bar} value={prefs.bars[id][bar]}
          change={(key, position) => update({ bars: setBar(prefs.bars, id, key, position) })} />,
      })
    }
    result.push({ title: '全屏', rows })
  }
  return result
}
