import { useState, type ReactNode } from 'react'
import {
  Check,
  Clapperboard,
  FileSliders,
  Image,
  PanelsTopLeft,
  RotateCcw,
  Search,
  Settings2,
  X,
} from 'lucide-react'
import { Modal } from '../locations/Modal'
import { CacheManager } from './CacheManager'
import { defaults, type Preferences } from '../browser/Panes'
import type { DesktopState, ThumbnailSettings } from '../sources/types'
import {
  fileTypes,
  slideshowIntervals,
  viewers,
  type OpenMode,
  type ViewerPreferences,
} from './preferences'
import './settings.css'

const sections = [
  { id: 'thumbnails', title: '缩略图', icon: Image },
  { id: 'layout', title: '布局与浏览', icon: PanelsTopLeft },
  { id: 'preview', title: '默认预览', icon: FileSliders },
  { id: 'media', title: '媒体流与字幕', icon: Clapperboard },
] as const
type Section = (typeof sections)[number]['id']
type Row = { name: string; hint?: string; control?: ReactNode; wide?: boolean }

function Toggle({
  label,
  value,
  change,
}: {
  label: string
  value: boolean
  change: (v: boolean) => void
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-label={label}
      aria-checked={value}
      className="pref-switch"
      onClick={() => change(!value)}
    >
      <span />
    </button>
  )
}

function Range({
  label,
  value,
  min,
  max,
  step = 1,
  unit = '',
  change,
}: {
  label: string
  value: number
  min: number
  max: number
  step?: number
  unit?: string
  change: (v: number) => void
}) {
  return (
    <div className="pref-range">
      <input
        type="range"
        aria-label={label}
        min={min}
        max={max}
        step={step}
        value={Math.round(value)}
        aria-valuetext={Math.round(value) + unit}
        onChange={(e) => change(e.target.valueAsNumber)}
      />
      <output>
        {Math.round(value)}
        {unit}
      </output>
    </div>
  )
}

export function Settings({
  preferences,
  desktop,
  hosted,
  onSave,
  onClose,
}: {
  preferences: Preferences
  desktop: DesktopState | null
  hosted: boolean
  onSave: (prefs: Preferences, thumbnails?: ThumbnailSettings) => Promise<void>
  onClose: () => void
}) {
  const [section, setSection] = useState<Section>('thumbnails')
  const [search, setSearch] = useState('')
  const [draft, setDraft] = useState(preferences)
  const [thumb, setThumb] = useState(desktop?.thumbnailSettings)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const policy = desktop?.thumbnailPolicy
  const query = search.trim().toLowerCase()
  const invalid = !!(
    thumb &&
    policy &&
    (!Number.isInteger(thumb.size) || thumb.size < policy.minSize || thumb.size > policy.maxSize)
  )
  const viewer = draft.viewer

  function update(change: Partial<Preferences>) {
    setDraft((p) => ({ ...p, ...change }))
  }
  function updateViewer(change: Partial<ViewerPreferences>) {
    setDraft((p) => ({ ...p, viewer: { ...p.viewer, ...change } }))
  }
  function reset() {
    setDraft(defaults)
    setThumb(policy?.defaults)
    setError('')
  }
  function resetSection() {
    switch (section) {
      case 'thumbnails':
        setThumb(policy?.defaults)
        update({ sizes: defaults.sizes })
        break
      case 'layout':
        update({ ...defaults, sizes: draft.sizes, viewer })
        break
      case 'preview':
        updateViewer({ checkerboard: defaults.viewer.checkerboard, openAs: {} })
        break
      case 'media':
        updateViewer({
          ...defaults.viewer,
          checkerboard: viewer.checkerboard,
          openAs: viewer.openAs,
        })
        break
    }
    setError('')
  }
  async function save() {
    if (invalid || saving) return
    setSaving(true)
    setError('')
    try {
      await onSave(draft, thumb)
      onClose()
    } catch (err) {
      setError(err instanceof Error ? err.message : '保存失败，请重试。')
      setSaving(false)
    }
  }

  const generation: Row[] =
    thumb && policy
      ? [
          {
            name: '缩略图格式',
            hint: '默认使用 AVIF。需要更快生成缩略图时可以选择 WebP。',
            control: (
              <div className="view-controls pref-format" role="group" aria-label="缩略图格式">
                {(['avif', 'webp'] as const).map((format) => (
                  <button
                    key={format}
                    aria-pressed={thumb.format === format}
                    onClick={() => setThumb({ ...thumb, format })}
                  >
                    {format === 'avif' ? 'AVIF' : 'WebP'}
                  </button>
                ))}
              </div>
            ),
          },
          {
            name: '缩略图分辨率',
            hint: '按原比例生成，最长边为设定的像素数。小图保持原尺寸。',
            wide: true,
            control: (
              <>
                <div className="pref-resolution">
                  <div className="view-controls" role="group" aria-label="常用分辨率">
                    {[160, 320, 512, 768, 1024, 2048].map((size) => (
                      <button
                        key={size}
                        aria-pressed={thumb.size === size}
                        onClick={() => setThumb({ ...thumb, size })}
                      >
                        {size}
                      </button>
                    ))}
                  </div>
                  <label>
                    自定义
                    <input
                      type="number"
                      aria-label="缩略图最长边"
                      min={policy.minSize}
                      max={policy.maxSize}
                      step={1}
                      value={Number.isNaN(thumb.size) ? '' : thumb.size}
                      aria-invalid={invalid}
                      onChange={(e) => setThumb({ ...thumb, size: e.target.valueAsNumber })}
                    />
                    px
                  </label>
                </div>
                <small className="pref-example">
                  {invalid
                    ? '请输入 ' + policy.minSize + ' 到 ' + policy.maxSize + ' 之间的整数。'
                    : '例如，4000 × 3000 的照片将生成 ' +
                      thumb.size +
                      ' × ' +
                      Math.round(thumb.size * 0.75) +
                      ' 像素的缩略图。'}
                </small>
              </>
            ),
          },
          {
            name: '压缩质量',
            hint: '数值越高，细节保留越多，缓存和局域网传输量通常也越大。',
            control: (
              <Range
                label="压缩质量"
                min={policy.minQuality}
                max={policy.maxQuality}
                value={thumb.quality}
                change={(quality) => setThumb({ ...thumb, quality })}
              />
            ),
          },
        ]
      : [
          {
            name: '缩略图格式、分辨率与压缩质量',
            hint: hosted
              ? '缩略图由共享电脑生成。可在那台电脑的 View 设置中选择 AVIF 或 WebP、调整分辨率和质量，刷新此页后生效。'
              : 'HTTP 和 WebDAV 位置直接读取服务器图片。可以在这里调整显示大小。本地缩略图的格式、分辨率和质量在桌面版中设置。',
          },
        ]

  if (thumb && policy?.cacheLimitsMB && window.viewDesktop?.thumbnailCacheInfo) {
    generation.push(
      {
        name: '缓存容量上限',
        hint: '所有目录共用，超出后优先回收较久未使用的缩略图。',
        control: (
          <select
            aria-label="缓存容量上限"
            value={thumb.cacheLimitMB ?? policy.defaultCacheLimitMB}
            onChange={(event) => setThumb({ ...thumb, cacheLimitMB: Number(event.target.value) })}
          >
            {policy.cacheLimitsMB.map((mb) => (
              <option key={mb} value={mb}>
                {!mb ? '不限' : mb >= 1024 ? mb / 1024 + ' GB' : mb + ' MB'}
              </option>
            ))}
          </select>
        ),
      },
      {
        name: '缓存占用与清理',
        hint: '清理确认后立即生效。下次浏览时会重新生成所需缩略图。',
        wide: true,
        control: <CacheManager />,
      },
    )
  }
  const groups: Record<Section, { title: string; note?: string; rows: Row[] }[]> = {
    thumbnails: [
      {
        title: '生成与缓存',
        rows: generation,
        note: thumb
          ? '保存后，桌面端和局域网共享会在下次读取时按新设置生成缩略图，逐张替换旧缓存。原文件不受影响。'
          : undefined,
      },
      {
        title: '文件区显示大小',
        rows: [
          {
            name: '网格缩放',
            hint: '与网格工具栏的滑块同步。',
            control: (
              <Range
                label="网格缩放"
                min={50}
                max={300}
                step={5}
                unit="%"
                value={draft.sizes.grid}
                change={(grid) => update({ sizes: { ...draft.sizes, grid } })}
              />
            ),
          },
          {
            name: '瀑布流目标列宽',
            hint: '根据文件区宽度自动换算列数，实际宽度随图片比例调整。',
            control: (
              <Range
                label="瀑布流目标列宽"
                min={60}
                max={Math.max(1200, Math.ceil(preferences.sizes.masonry))}
                unit=" px"
                value={draft.sizes.masonry}
                change={(masonry) => update({ sizes: { ...draft.sizes, masonry } })}
              />
            ),
          },
        ],
      },
    ],
    layout: [
      {
        title: '文件浏览',
        rows: [
          {
            name: '文件视图',
            hint: '和文件区的视图按钮同步，记住上次选择。',
            control: (
              <select
                aria-label="文件视图"
                value={draft.layout}
                onChange={(e) => update({ layout: e.target.value as Preferences['layout'] })}
              >
                <option value="list">列表</option>
                <option value="grid">缩略图网格</option>
                <option value="masonry">瀑布流</option>
              </select>
            ),
          },
        ],
      },
      {
        title: '宽屏三栏布局',
        note: '窄屏会自动收起数据源栏。手机上点文件即可进入预览。',
        rows: [
          {
            name: '显示数据源栏',
            control: (
              <Toggle
                label="显示数据源栏"
                value={draft.sources}
                change={(sources) => update({ sources })}
              />
            ),
          },
          {
            name: '左栏宽度',
            control: (
              <Range
                label="左栏宽度"
                min={12}
                max={32}
                unit="%"
                value={draft.left}
                change={(left) => update({ left })}
              />
            ),
          },
          {
            name: '显示预览栏',
            control: (
              <Toggle
                label="显示预览栏"
                value={draft.preview}
                change={(preview) => update({ preview })}
              />
            ),
          },
          {
            name: '右栏宽度',
            control: (
              <Range
                label="右栏宽度"
                min={24}
                max={65}
                unit="%"
                value={draft.right}
                change={(right) => update({ right })}
              />
            ),
          },
        ],
      },
    ],
    preview: [
      {
        title: '图片背景',
        rows: [
          {
            name: '透明背景棋盘格',
            hint: '方便辨认透明区域，与图片工具栏同步。',
            control: (
              <Toggle
                label="透明背景棋盘格"
                value={viewer.checkerboard}
                change={(checkerboard) => updateViewer({ checkerboard })}
              />
            ),
          },
        ],
      },
      {
        title: '按文件类型选择默认打开方式',
        note: '打开文件后仍可在预览底部临时切换。',
        rows: fileTypes.map((type) => ({
          name: viewers[type].label,
          control: (
            <select
              aria-label={viewers[type].label + ' 默认打开方式'}
              value={viewer.openAs[type] ?? 'preview'}
              onChange={(e) =>
                updateViewer({ openAs: { ...viewer.openAs, [type]: e.target.value as OpenMode } })
              }
            >
              <option value="preview">{viewers[type].preview}</option>
              {viewers[type].source && <option value="source">源码</option>}
              <option value="hex">十六进制</option>
            </select>
          ),
        })),
      },
    ],
    media: [
      {
        title: '进入媒体流时',
        rows: [
          {
            name: '包含子目录',
            hint: '递归查找图片、视频和音频。',
            control: (
              <Toggle
                label="包含子目录"
                value={viewer.recursive}
                change={(recursive) => updateViewer({ recursive })}
              />
            ),
          },
          {
            name: '默认静音',
            hint: '部分浏览器会限制有声自动播放。',
            control: (
              <Toggle
                label="默认静音"
                value={viewer.muted}
                change={(muted) => updateViewer({ muted })}
              />
            ),
          },
          {
            name: '图片幻灯片',
            control: (
              <select
                aria-label="图片幻灯片"
                value={viewer.interval}
                onChange={(e) => updateViewer({ interval: Number(e.target.value) })}
              >
                {slideshowIntervals.map((s) => (
                  <option key={s} value={s}>
                    {s ? s + ' 秒 / 张' : '关闭'}
                  </option>
                ))}
              </select>
            ),
          },
        ],
      },
      {
        title: '视频字幕和音频歌词',
        rows: [
          {
            name: '自动匹配字幕',
            hint: '在预览和媒体流中自动加载同目录的匹配字幕。关闭后仍可手动选择。',
            control: (
              <Toggle
                label="自动匹配字幕"
                value={viewer.subtitles}
                change={(subtitles) => updateViewer({ subtitles })}
              />
            ),
          },
        ],
      },
    ],
  }

  const results = sections.flatMap(({ id, title }) => {
    if (!query && section !== id) return []
    return groups[id].flatMap((group) => {
      const rows = group.rows.filter(
        (row) =>
          !query ||
          [title, group.title, row.name, row.hint, group.note]
            .join(' ')
            .toLowerCase()
            .includes(query),
      )
      return rows.length ? [{ ...group, rows }] : []
    })
  })

  return (
    <Modal
      label="设置"
      className="settings-dialog"
      onClose={() => {
        if (!saving) onClose()
      }}
    >
      <header className="settings-heading">
        <Settings2 size={20} />
        <h1>设置</h1>
        <button
          className="icon-btn"
          aria-label="关闭设置"
          title="关闭设置（Esc）"
          disabled={saving}
          onClick={onClose}
        >
          <X />
        </button>
      </header>
      <div className="settings-body">
        <nav aria-label="设置类别">
          <label className="settings-search">
            <Search size={15} />
            <input
              type="search"
              aria-label="查找设置"
              placeholder="查找设置"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
          </label>
          {sections.map(({ id, title, icon: Icon }) => (
            <button
              key={id}
              aria-current={!query && section === id ? 'page' : undefined}
              onClick={() => {
                setSearch('')
                setSection(id)
              }}
            >
              <Icon />
              {title}
            </button>
          ))}
        </nav>
        <div className="settings-content" key={query || section}>
          <div className="settings-section-title">
            <h2>{query ? '搜索结果' : sections.find((item) => item.id === section)?.title}</h2>
            {!query && (
              <button className="text-btn" onClick={resetSection}>
                恢复本页默认值
              </button>
            )}
          </div>
          {!results.length && <p>没有找到相关设置，请换个关键词。</p>}
          {results.map((group) => (
            <section key={group.title}>
              <h3>{group.title}</h3>
              <div className="pref-group">
                {group.rows.map((row) => (
                  <div className={'pref-row' + (row.wide ? ' wide' : '')} key={row.name}>
                    <div>
                      <strong>{row.name}</strong>
                      {row.hint && <small>{row.hint}</small>}
                    </div>
                    {row.control}
                  </div>
                ))}
              </div>
              {group.note && <small className="pref-note">{group.note}</small>}
            </section>
          ))}
        </div>
      </div>
      <footer className="settings-footer">
        <button
          className="text-btn"
          disabled={saving}
          onClick={reset}
          title="恢复全部设置，保存后生效"
        >
          <RotateCcw />
          恢复全部默认值
        </button>
        {error && <span role="alert">{error}</span>}
        {invalid && <span role="alert">请检查缩略图分辨率</span>}
        <button className="btn" disabled={saving} onClick={onClose}>
          取消
        </button>
        <button className="btn primary" disabled={saving || invalid} onClick={() => void save()}>
          <Check />
          {saving ? '正在保存…' : '保存设置'}
        </button>
      </footer>
    </Modal>
  )
}
