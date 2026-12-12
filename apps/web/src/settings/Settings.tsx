import { useState, useSyncExternalStore, type ReactNode } from 'react'
import { automaticMemory, clearPhotoMemory, photoStats } from '../viewers/photoCache'
import {
  photoKeys,
  browsingDefaults,
  commandNames,
  commands,
  defaultKeys,
  type Browsing,
} from './browsing'
import type { Preparation } from '../browser/usePreparation'
import {
  Check,
  Clapperboard,
  FileSliders,
  FolderOpen,
  HardDrive,
  Gauge,
  Keyboard,
  Image,
  PanelsTopLeft,
  RotateCcw,
  Search,
  Settings2,
  X,
} from 'lucide-react'
import { BarPositionSelect } from './BarPositionSelect'
import { Modal } from '../locations/Modal'
import { CacheLimitOptions, CacheManager } from './CacheManager'
import type { CacheBuild } from './useThumbnailBuild'
import { defaults, type Preferences } from '../browser/Panes'
import type { DesktopState, LocationRef, ThumbnailSettings } from '../sources/types'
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
  { id: 'directory', title: '应用目录', icon: HardDrive },
  { id: 'layout', title: '布局与浏览', icon: PanelsTopLeft },
  { id: 'preview', title: '默认预览', icon: FileSliders },
  { id: 'media', title: '媒体流与字幕', icon: Clapperboard },
  { id: 'performance', title: '浏览性能', icon: Gauge },
  { id: 'shortcuts', title: '看图快捷键', icon: Keyboard },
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
  preparation,
  cacheBuild,
  currentFolder,
  preferences,
  desktop,
  hosted,
  onSave,
  onClose,
}: {
  preparation: Preparation
  cacheBuild: CacheBuild
  currentFolder?: LocationRef
  preferences: Preferences
  desktop: DesktopState | null
  hosted: boolean
  onSave: (prefs: Preferences, thumbnails?: ThumbnailSettings, directory?: string) => Promise<void>
  onClose: () => void
}) {
  const storage = desktop?.appDirectory
  const categories = sections.filter(({ id }) => id !== 'directory' || storage)
  const [directory, setDirectory] = useState(storage?.next)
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
  const browsing = viewer.browsing
  const memory = useSyncExternalStore(photoStats.subscribe, photoStats.snapshot)
  const progress = preparation.status
  function changeBrowsing(change: Partial<Browsing>) {
    updateViewer({ browsing: { ...browsing, ...change } })
  }
  function choices<K extends keyof Browsing>(
    name: string,
    key: K,
    options: [Browsing[K], string][],
    hint?: string,
  ): Row {
    return {
      name,
      hint,
      control: (
        <select
          aria-label={name}
          value={String(browsing[key])}
          onChange={(e) => changeBrowsing({ [key]: options[e.currentTarget.selectedIndex][0] })}
        >
          {options.map(([value, text]) => (
            <option key={String(value)} value={String(value)}>
              {text}
            </option>
          ))}
        </select>
      ),
    }
  }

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
  async function chooseDirectory() {
    setError('')
    try {
      const selected = await window.viewDesktop!.chooseAppDirectory()
      if (selected) setDirectory(selected)
    } catch {
      setError('无法选择应用目录，请重试。')
    }
  }
  function resetSection() {
    switch (section) {
      case 'directory':
        setDirectory(storage?.defaultPath)
        break
      case 'thumbnails':
        setThumb(policy?.defaults)
        update({ sizes: defaults.sizes })
        break
      case 'layout':
        update({ ...defaults, sizes: draft.sizes, viewer })
        break
      case 'performance':
        changeBrowsing({ ...browsingDefaults, keys: browsing.keys })
        break
      case 'shortcuts':
        changeBrowsing({ keys: defaultKeys })
        break
      case 'preview':
        updateViewer({
          checkerboard: defaults.viewer.checkerboard,
          filmstrip: defaults.viewer.filmstrip,
          toolbar: defaults.viewer.toolbar,
          openAs: {},
        })
        break
      case 'media':
        updateViewer({
          ...defaults.viewer,
          browsing,
          checkerboard: viewer.checkerboard,
          filmstrip: viewer.filmstrip,
          toolbar: viewer.toolbar,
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
      await onSave(draft, thumb, directory)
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
        name: '默认缓存容量上限',
        hint: '每个缓存文件可单独设置上限。超限时只回收该文件中较久未用的缩略图。',
        control: (
          <select
            aria-label="默认缓存容量上限"
            value={thumb.cacheLimitMB}
            onChange={(event) => setThumb({ ...thumb, cacheLimitMB: Number(event.target.value) })}
          >
            <CacheLimitOptions limits={policy.cacheLimitsMB} />
          </select>
        ),
      },
      {
        name: '缓存管理',
        hint: '按已保存的设置生成缓存，跳过有效缩略图。关闭设置后继续运行，清理缓存不影响原文件。',
        wide: true,
        control: (
          <CacheManager
            build={cacheBuild}
            currentFolder={currentFolder}
            settings={thumb}
            limits={policy.cacheLimitsMB}
            onLimitChange={(id, mb) => {
              const rootLimitsMB = { ...thumb.rootLimitsMB }
              if (mb === undefined) delete rootLimitsMB[id]
              else rootLimitsMB[id] = mb
              setThumb({
                ...thumb,
                rootLimitsMB: Object.keys(rootLimitsMB).length ? rootLimitsMB : undefined,
              })
            }}
          />
        ),
      },
    )
  }
  const groups: Record<Section, { title: string; note?: string; rows: Row[] }[]> = {
    directory: storage
      ? [
          {
            title: '本机存储',
            note: '选择存放位置后，应用会使用其中的 view2401 子文件夹。每个目录独立保存数据，切换时不会移动或删除原目录中的文件。',
            rows: [
              {
                name: '当前使用的目录',
                hint: '应用数据包括设置、收藏、浏览记录和缩略图缓存。',
                wide: true,
                control: (
                  <div className="app-directory">
                    <div className="app-directory-path">
                      <HardDrive size={17} />
                      <span>{storage.current}</span>
                      <button
                        className="text-btn"
                        disabled={saving}
                        onClick={() =>
                          void window
                            .viewDesktop!.openAppDirectory()
                            .catch(() => setError('无法打开当前应用目录。'))
                        }
                      >
                        <FolderOpen />
                        打开目录
                      </button>
                    </div>
                    {storage.warning && <small role="alert">{storage.warning}</small>}
                    {directory !== storage.current && (
                      <div className="app-directory-next" role="status">
                        <strong>下次启动时使用</strong>
                        <span>{directory}</span>
                      </div>
                    )}
                    <div className="app-directory-actions">
                      <button
                        className="btn"
                        disabled={saving}
                        onClick={() => void chooseDirectory()}
                      >
                        <FolderOpen />
                        更改目录
                      </button>
                      {directory !== storage.current && (
                        <button
                          className="text-btn"
                          disabled={saving}
                          onClick={() => setDirectory(storage.current)}
                        >
                          保留当前目录
                        </button>
                      )}
                    </div>
                  </div>
                ),
              },
            ],
          },
        ]
      : [],
    performance: [
      {
        title: '大图浏览',
        rows: [
          choices(
            '图片内存上限',
            'memoryMB',
            [
              [0, '自动（' + automaticMemory() + ' MB）'],
              [64, '64 MB'],
              [128, '128 MB'],
              [256, '256 MB'],
              [512, '512 MB'],
              [1024, '1 GB'],
            ],
            '按解码后的像素估计。当前正在显示的原图可单独超过上限。',
          ),
          choices(
            '预加载相邻图片',
            'ahead',
            [
              [0, '关闭'],
              [1, '前后各 1 张'],
              [2, '前后各 2 张'],
              [3, '前后各 3 张'],
            ],
            '优先准备翻页方向的下一张。',
          ),
          choices(
            '幻灯片间隔',
            'seconds',
            [1, 2, 3, 5, 10, 15, 30].map((n) => [n, n + ' 秒']),
            '在图片工具栏开始播放，只轮播图片。',
          ),
          {
            name: '图片内存缓存',
            hint: '约 ' + (memory.bytes / 1024 ** 2).toFixed(1) + ' MB · ' + memory.count + ' 张',
            control: (
              <button className="btn" onClick={clearPhotoMemory}>
                清空内存缓存
              </button>
            ),
          },
        ],
      },
      {
        title: '缩略图与文件夹',
        rows: [
          choices(
            '文件夹封面',
            'cover',
            [
              ['off', '关闭'],
              ['first', '首张图片'],
              ['four', '四宫格'],
            ],
            '网格和瀑布流中显示封面与图片、视频数量。',
          ),
          choices('提前加载范围', 'screens', [
            [0, '仅当前屏幕'],
            [1, '前后 1 屏'],
            [2, '前后 2 屏'],
            [3, '前后 3 屏'],
          ]),
          {
            name: '允许网络预加载',
            hint: '允许远程图片预加载和共享目录后台预生成，会额外使用网络流量。',
            control: (
              <Toggle
                label="允许网络预加载"
                value={browsing.network}
                change={(network) => changeBrowsing({ network })}
              />
            ),
          },
          ...(desktop || hosted
            ? [
                choices(
                  '缩略图预生成',
                  'warm',
                  [
                    ['off', '关闭'],
                    ['smart', '智能预生成'],
                    ['idle', '空闲时生成全部'],
                  ],
                  '浏览网格和瀑布流时，智能模式只处理附近文件。滚动或播放视频时暂停。',
                ),
                ...(desktop
                  ? [
                      choices(
                        '生成并发数',
                        'workers',
                        [
                          [0, '自动（2）'],
                          [1, '1'],
                          [2, '2'],
                          [3, '3'],
                          [4, '4'],
                        ],
                        '控制桌面端与共享服务同时生成的缩略图数量。',
                      ),
                    ]
                  : []),
                {
                  name: '包含直接子文件夹',
                  hint: '整目录预生成时，也处理下一层文件夹。',
                  control: (
                    <Toggle
                      label="包含直接子文件夹"
                      value={browsing.children}
                      change={(children) => changeBrowsing({ children })}
                    />
                  ),
                },
                {
                  name: '当前文件夹',
                  hint:
                    progress.total || progress.running
                      ? (progress.paused
                          ? '已暂停 · '
                          : progress.running
                            ? '进行中 · '
                            : '已完成 · ') +
                        progress.done +
                        ' / ' +
                        progress.total +
                        (progress.failed ? ' · ' + progress.failed + ' 项失败' : '')
                      : '按已保存的设置生成，切换目录时自动停止。',
                  control: (
                    <button
                      className="btn"
                      disabled={!preparation.available && !progress.running}
                      onClick={progress.running ? preparation.stop : preparation.start}
                    >
                      {progress.running ? '停止预生成' : '立即生成当前目录缩略图'}
                    </button>
                  ),
                },
              ]
            : []),
        ],
      },
    ],
    shortcuts: [
      {
        title: '图片预览与全屏',
        note: '按住方向键连续翻页。鼠标中键切换原始尺寸与适应窗口，侧键翻页，放大后按住左键拖动。选择已占用的按键会交换两项快捷键。',
        rows: commandNames.map((cmd) => ({
          name: commands[cmd][0],
          control: (
            <select
              aria-label={commands[cmd][0] + ' 快捷键'}
              value={browsing.keys[cmd]}
              onChange={(e) => {
                const keys = { ...browsing.keys }
                const previous = commandNames.find((name) => keys[name] === e.target.value)
                if (previous) keys[previous] = keys[cmd]
                keys[cmd] = e.target.value
                changeBrowsing({ keys })
              }}
            >
              {photoKeys.map((key) => (
                <option key={key} value={key}>
                  {key === 'Space' ? '空格' : key}
                </option>
              ))}
            </select>
          ),
        })),
      },
    ],
    thumbnails: [
      {
        title: '生成与缓存',
        rows: generation,
        note: thumb
          ? '保存后，桌面端和局域网共享会在下次读取时按新设置生成缩略图。原文件不受影响。'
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
            name: '外观',
            control: (
              <select
                aria-label="外观"
                value={draft.theme}
                onChange={(e) => update({ theme: e.target.value as Preferences['theme'] })}
              >
                <option value="system">跟随系统</option>
                <option value="light">浅色</option>
                <option value="dark">深色</option>
              </select>
            ),
          },
          {
            name: '启动时恢复工作区',
            hint: '在本机记住上次浏览的目录、文件和滚动位置。关闭后清除记录。',
            control: (
              <Toggle
                label="启动时恢复工作区"
                value={draft.restore}
                change={(restore) => update({ restore })}
              />
            ),
          },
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
        title: '图片与全屏预览',
        rows: [
          {
            name: '全屏胶卷栏',
            hint: '预览和媒体流共用。可在全屏工具栏切换位置或隐藏缩略图。',
            control: (
              <BarPositionSelect
                bar="filmstrip"
                value={viewer.filmstrip}
                change={(_, filmstrip) => updateViewer({ filmstrip })}
              />
            ),
          },
          {
            name: '全屏工具栏',
            hint: '隐藏后，单击画面或按 Tab 可临时显示，按 Esc 退出全屏。',
            control: (
              <BarPositionSelect
                bar="toolbar"
                value={viewer.toolbar}
                change={(_, toolbar) => updateViewer({ toolbar })}
              />
            ),
          },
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
        note: '在「文件信息」中可临时查看十六进制。Markdown 可在预览底部切换排版和源码。',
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
              {viewers[type].source && (
                <option value="source">{type === 'markdown' ? '源码' : '按文本查看'}</option>
              )}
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
        title: '视频播放',
        rows: [
          {
            name: '视频自动播放',
            hint: '在右侧预览、双击打开或切换到视频时自动播放。',
            control: (
              <Toggle
                label="视频自动播放"
                value={viewer.autoplayVideo}
                change={(autoplayVideo) => updateViewer({ autoplayVideo })}
              />
            ),
          },
          {
            name: '快进和快退',
            hint: '在媒体流或聚焦播放器时使用左右方向键。播放中按住画面可临时加速。',
            control: (
              <select
                aria-label="快进和快退"
                value={viewer.seek}
                onChange={(e) => updateViewer({ seek: Number(e.target.value) })}
              >
                {[5, 10, 30].map((value) => (
                  <option key={value} value={value}>
                    {value} 秒
                  </option>
                ))}
              </select>
            ),
          },
          {
            name: '悬停预览视频',
            hint: '鼠标停在缩略图上时静音播放。远程位置会读取视频数据。',
            control: (
              <Toggle
                label="悬停预览视频"
                value={viewer.hoverVideo}
                change={(hoverVideo) => updateViewer({ hoverVideo })}
              />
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

  const results = categories.flatMap(({ id, title }) => {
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
          {categories.map(({ id, title, icon: Icon }) => (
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
                {section === 'directory' ? '恢复默认目录' : '恢复本页默认值'}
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
          title="恢复偏好设置，保留应用数据目录"
        >
          <RotateCcw />
          恢复全部默认值
        </button>
        {error && <span role="alert">{error}</span>}
        {!error && !invalid && directory !== storage?.next && (
          <small role="status">保存后，下次启动时切换目录</small>
        )}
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
