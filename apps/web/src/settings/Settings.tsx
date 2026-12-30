import { useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react'
import { Range, Toggle, type Group, type Row } from './SettingControls'
import { AppSelect, selectWithKeys } from '../AppSelect'
import { maxCoverRulesLength } from '../../../desktop/src/sharing/cover-rules.mjs'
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
  Activity,
  ArrowLeft,
  Check,
  FileSliders,
  FolderOpen,
  HardDrive,
  Gauge,
  Keyboard,
  Image,
  Info,
  PanelsTopLeft,
  RotateCcw,
  Search,
  X,
} from 'lucide-react'
import { About } from './About'
import { appIcons } from './appIcons'
import { Diagnostics } from './Diagnostics'
import { Modal } from '../locations/Modal'
import { CacheLimitOptions, CacheManager } from './CacheManager'
import type { CacheBuild } from './useThumbnailBuild'
import { defaults, type Preferences } from '../browser/Panes'
import type { DesktopState, LocationRef, ThumbnailSettings } from '../sources/types'
import type { ViewerPreferences } from './preferences'
import { applyViewerSettings } from '../viewers/viewerSettings'
import { catalog, viewerCount, viewerIds, viewerGroups, ViewerOverview } from './ViewerSettings'
import { optionDefaults, readViewerOptions, resetViewer, type ViewerId } from './viewerOptions'
import './settings.css'

const sections = [
  { group: '常规', id: 'layout', title: '布局与浏览', icon: PanelsTopLeft },
  { group: '常规', id: 'preview', title: '预览器', icon: FileSliders },
  { group: '性能与存储', id: 'thumbnails', title: '缩略图与缓存', icon: Image },
  { group: '性能与存储', id: 'performance', title: '浏览性能', icon: Gauge },
  { group: '性能与存储', id: 'directory', title: '应用目录', icon: HardDrive },
  { group: '其他', id: 'shortcuts', title: '快捷键', icon: Keyboard },
  { group: '其他', id: 'diagnostics', title: '诊断与日志', icon: Activity },
  { group: '其他', id: 'about', title: '关于与许可', icon: Info },
] as const
const sectionGroups = [...new Set(sections.map(({ group }) => group))]
type Section = (typeof sections)[number]['id']
// A reverted change should hide the save bar, even if a map was rebuilt in a different order.
function sameSettings(a: unknown, b: unknown): boolean {
  if (a === b) return true
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object') return false
  const left = a as Record<string, unknown>, right = b as Record<string, unknown>
  return [...new Set([...Object.keys(left), ...Object.keys(right)])]
    .every((key) => sameSettings(left[key], right[key]))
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
  const canGenerate = !!(desktop?.thumbnailSettings && desktop.thumbnailPolicy)
  const diagnostics = desktop && window.viewDesktop?.diagnostics
  const categories = sections.filter(({ id }) =>
    (id !== 'diagnostics' || diagnostics) && (id !== 'directory' || storage) && (id !== 'thumbnails' || canGenerate),
  )
  const [directory, setDirectory] = useState(storage?.next)
  const [section, setSection] = useState<Section>(canGenerate ? 'thumbnails' : 'layout')
  const [selectedViewer, setSelectedViewer] = useState<ViewerId>()
  const [initialOptions] = useState(readViewerOptions)
  const [options, setOptions] = useState(initialOptions)
  const [search, setSearch] = useState('')
  const [draft, setDraft] = useState(preferences)
  const [thumb, setThumb] = useState(desktop?.thumbnailSettings)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [confirm, setConfirm] = useState<'leave' | 'reset'>()
  const searchInput = useRef<HTMLInputElement>(null)
  const dirty = directory !== storage?.next || !sameSettings(draft, preferences) || !sameSettings(options, initialOptions) ||
    !sameSettings(thumb, desktop?.thumbnailSettings)
  function leave() {
    if (saving) return
    if (dirty) setConfirm('leave')
    else onClose()
  }
  function navigate(id: Section, viewerId?: ViewerId) {
    setSearch('')
    setSelectedViewer(viewerId)
    setSection(id)
  }
  const policy = desktop?.thumbnailPolicy
  const query = search.trim().toLowerCase()
  const content = useRef<HTMLDivElement>(null)
  const backToList = useRef<HTMLButtonElement>(null)
  const lastViewer = useRef<ViewerId>(undefined)
  useLayoutEffect(() => {
    content.current?.scrollTo(0, 0)
    // Drilling into a viewer removes the focused card. Keep shortcuts and Tab
    // working, and return to the same card even in a long, single-column list.
    if (section === 'preview' && !query && document.activeElement !== searchInput.current) {
      if (selectedViewer) backToList.current?.focus()
      else if (lastViewer.current) {
        content.current?.querySelector<HTMLButtonElement>('[data-viewer="' + lastViewer.current + '"]')?.focus()
      }
    }
    lastViewer.current = selectedViewer
  }, [query, section, selectedViewer])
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
        <AppSelect
          aria-label={name}
          value={String(browsing[key])}
          onChange={(e) => changeBrowsing({ [key]: options[e.currentTarget.selectedIndex][0] })}
        >
          {options.map(([value, text]) => (
            <option key={String(value)} value={String(value)}>
              {text}
            </option>
          ))}
        </AppSelect>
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
    setConfirm(undefined)
    setDraft(defaults)
    setOptions(optionDefaults)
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
        break
      case 'layout':
        update({ ...defaults, viewer })
        changeBrowsing({ cover: browsingDefaults.cover, coverRules: browsingDefaults.coverRules })
        break
      case 'performance':
        changeBrowsing({
          ...browsingDefaults, keys: browsing.keys, seconds: browsing.seconds,
          cover: browsing.cover, coverRules: browsing.coverRules,
        })
        break
      case 'shortcuts':
        changeBrowsing({ keys: defaultKeys })
        break
      case 'preview':
        if (selectedViewer) {
          update({ viewer: resetViewer(selectedViewer, viewer) })
          setOptions((previous) => ({ ...previous, [selectedViewer]: optionDefaults[selectedViewer] }))
        }
        break
    }
    setError('')
  }
  async function save() {
    if (invalid || saving) return
    setConfirm(undefined)
    setSaving(true)
    setError('')
    try {
      await onSave(draft, thumb, directory)
      for (const id of viewerIds) {
        if (initialOptions[id] !== options[id]) applyViewerSettings(id, initialOptions[id], options[id])
      }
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
            hint: '默认使用 AVIF，WebP 生成速度更快。',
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
            hint: invalid
              ? '请输入 ' + policy.minSize + ' 到 ' + policy.maxSize + ' 之间的整数。'
              : '按最长边等比缩放，不放大小图。',
            control: (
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
            ),
          },
          {
            name: '压缩质量',
            hint: '数值越高，保留的细节越多，占用的空间也越大。',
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
      : []

  const cache: Group[] = []
  if (thumb && policy?.cacheLimitsMB && window.viewDesktop?.thumbnailCacheInfo) {
    generation.push({
      name: '默认缓存容量上限',
      hint: '每个缓存文件独立计算，超限后优先清理该文件中较久未用的缩略图。',
      control: (
        <AppSelect
          aria-label="默认缓存容量上限"
          value={thumb.cacheLimitMB}
          onChange={(event) => setThumb({ ...thumb, cacheLimitMB: Number(event.target.value) })}
        >
          <CacheLimitOptions limits={policy.cacheLimitsMB} />
        </AppSelect>
      ),
    })
    cache.push({
      title: '缓存管理',
      layout: 'manager',
      rows: [
        {
          name: '缓存管理',
          keywords: '缓存目录 生成缓存 清理 清空缓存 文件夹 命中率 缓存上限 统计',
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
      ],
    })
  }
  const groups: Record<Exclude<Section, 'preview' | 'about' | 'diagnostics'>, Group[]> = {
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
        title: '缩略图加载与预生成',
        rows: [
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
            <AppSelect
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
            </AppSelect>
          ),
        })),
      },
    ],
    thumbnails: [
      {
        title: '缩略图生成',
        rows: generation,
        note: '保存后，本机和局域网共享将在下次读取时按新设置生成缩略图。',
      },
      ...cache,
    ],
    layout: [
      {
        title: '文件浏览',
        rows: [
          {
            name: '外观',
            control: (
              <AppSelect
                aria-label="外观"
                value={draft.theme}
                onChange={(e) => update({ theme: e.target.value as Preferences['theme'] })}
              >
                <option value="system">跟随系统</option>
                <option value="light">浅色</option>
                <option value="dark">深色</option>
              </AppSelect>
            ),
          },
          {
            name: '应用图标',
            keywords: 'logo icon 图标 文件预览 媒体瀑布流',
            control: (
              <div className="app-icon-options" role="radiogroup" aria-label="应用图标">
                {(['A', 'D'] as const).map((id) => (
                  <label key={id}>
                    <input
                      type="radio"
                      name="app-icon"
                      value={id}
                      checked={draft.appIcon === id}
                      onChange={() => update({ appIcon: id })}
                    />
                    <img src={appIcons[id].src} alt="" width="34" height="34" />
                    {appIcons[id].name}
                  </label>
                ))}
              </div>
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
              <AppSelect
                aria-label="文件视图"
                value={draft.layout}
                onChange={(e) => update({ layout: e.target.value as Preferences['layout'] })}
              >
                <option value="list">列表</option>
                <option value="grid">缩略图网格</option>
                <option value="masonry">瀑布流</option>
              </AppSelect>
            ),
          },
        ],
      },
      {
        title: '文件区显示大小',
        layout: 'pair',
        note: thumb ? undefined : hosted
          ? '缩略图由共享电脑生成。在共享电脑的 View 设置中调整格式、分辨率和质量后，刷新此页即可。'
          : 'HTTP 和 WebDAV 位置直接读取服务器图片。缩略图生成与缓存管理在桌面版中设置。',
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
      {
        title: '文件夹与压缩包封面',
        rows: [
          choices(
            '文件夹封面',
            'cover',
            [
              ['off', '关闭'],
              ['first', '单张封面'],
              ['four', '四宫格'],
            ],
            '显示封面和文件数量。音乐专辑优先显示单张封面，文档目录可显示书籍封面和首页。',
          ),
          {
            name: '封面匹配规则',
            wide: true,
            hint: '文件夹和 ZIP、CBZ、RAR、CBR、7Z 共用。按从左到右的顺序匹配，逗号分隔，忽略大小写，可省略扩展名。*cover* 匹配含 cover 的文件名。手动指定的封面优先。',
            control: (
              <div className="cover-rules">
                <input
                  aria-label="封面匹配规则"
                  placeholder="留空按原顺序选取"
                  spellCheck={false}
                  maxLength={maxCoverRulesLength}
                  value={browsing.coverRules}
                  onChange={(e) => changeBrowsing({ coverRules: e.target.value })}
                />
                <button
                  className="text-btn"
                  disabled={browsing.coverRules === browsingDefaults.coverRules}
                  onClick={() => changeBrowsing({ coverRules: browsingDefaults.coverRules })}
                >
                  恢复默认规则
                </button>
              </div>
            ),
          },
        ],
      },
    ],
  }

  const showDiagnostics = diagnostics && (query
    ? '诊断与日志 本地日志 崩溃 转储 异常 闪退 导出 crashpad logs diagnostics'.includes(query)
    : section === 'diagnostics')
  const showAbout = query
    ? '关于与许可 about license 版本 许可证 开源 第三方组件 类库 依赖 内置资源'.includes(query)
    : section === 'about'
  const terms = query.split(/\s+/)
  const results = categories.flatMap(({ id, title }) => {
    if (id === 'about' || id === 'diagnostics' || (!query && section !== id)) return []
    const candidates = id === 'preview'
      ? (query ? viewerIds : selectedViewer ? [selectedViewer] : []).flatMap((key) => {
          const { title, formats } = catalog[key]
          return viewerGroups(key, viewer, updateViewer, options[key], (patch) =>
            setOptions((current) => ({ ...current, [key]: { ...current[key], ...patch } })),
          ).map((group) => ({ ...group, category: title, formats, viewer: key }))
        })
      : groups[id].map((group) => ({ ...group, category: title, formats: '', viewer: undefined }))
    return candidates.flatMap((group) => {
      const rows = !query ? group.rows : group.rows.filter((row) => {
        const text = [title, group.category, group.formats, group.title, row.name, row.hint, row.keywords, group.note]
          .join(' ').toLowerCase()
        return terms.every((term) => text.includes(term))
      })
      return rows.length ? [{ ...group, rows }] : []
    })
  })

  const overview = !query && section === 'preview' && !selectedViewer
  const detail = !query && section === 'preview' && selectedViewer ? catalog[selectedViewer] : null
  function customized(id: ViewerId) {
    return !sameSettings(options[id], optionDefaults[id]) || !sameSettings(viewer, resetViewer(id, viewer))
  }

  const current = categories.find(({ id }) => id === section)!
  const wide = showAbout || results.some(({ layout }) => layout === 'manager') || section === 'shortcuts'
  return (
    <Modal label="设置" className="settings-page" onClose={leave}>
      <div
        className="settings-shell"
        onKeyDown={(event) => {
          if (event.nativeEvent.isComposing || (event.target as Element).closest('dialog') !== event.currentTarget.parentElement) return
          if (event.target instanceof HTMLOptionElement) return
          selectWithKeys(event)
          if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'f') {
            event.preventDefault()
            searchInput.current?.select()
          } else if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's') {
            event.preventDefault()
            if (dirty) void save()
          } else if (event.altKey && event.key === 'ArrowLeft') {
            event.preventDefault()
            leave()
          }
        }}
      >
        <aside className="settings-rail">
          <header className="settings-heading">
            <button
              className="icon-btn"
              aria-label="返回浏览"
              title="返回浏览（Esc）"
              disabled={saving}
              onClick={leave}
            >
              <ArrowLeft />
            </button>
            <h1>设置</h1>
          </header>
          <label className="settings-search">
            <Search size={16} />
            <input
              ref={searchInput}
              type="search"
              aria-label="查找设置"
              placeholder="查找设置"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
          </label>
          <nav aria-label="设置类别">
            {sectionGroups.map((group) => (
              <div key={group}>
                <h2>{group}</h2>
                {categories.filter((item) => item.group === group).map(({ id, title, icon: Icon }) => (
                  <button
                    key={id}
                    aria-label={title}
                    aria-current={!query && section === id ? 'page' : undefined}
                    onClick={() => navigate(id)}
                  >
                    <Icon />
                    {title}
                    {id === 'preview' && <span className="viewer-count">{viewerCount}</span>}
                  </button>
                ))}
              </div>
            ))}
          </nav>
          <button
            className="reset-all"
            disabled={saving}
            aria-label="恢复全部默认值"
            title="恢复全部默认值"
            onClick={() => setConfirm('reset')}
          >
            <RotateCcw />
            <span>恢复全部默认值</span>
          </button>
        </aside>
        <div className={'settings-main' + (wide ? ' wide' : '')}>
          <div className="settings-section-title settings-width">
            {detail ? (
              <div className="viewer-breadcrumb">
                <button ref={backToList} className="icon-btn" aria-label="返回预览器列表" title="返回预览器列表"
                  onClick={() => navigate('preview')}><ArrowLeft /></button>
                <h2>{detail.title}</h2>
              </div>
            ) : <h2>{query ? '搜索结果' : current.title}</h2>}
            <AppSelect
              className="settings-jump"
              hidden={!!detail}
              aria-label="设置分类"
              value={query ? '' : section}
              onChange={(event) => navigate(event.target.value as Section)}
            >
              {query && <option value="" disabled>搜索结果</option>}
              {sectionGroups.map((group) => (
                <optgroup key={group} label={group}>
                  {categories.filter((item) => item.group === group).map(({ id, title }) => (
                    <option key={id} value={id}>{title}</option>
                  ))}
                </optgroup>
              ))}
            </AppSelect>
            {query ? (
              <button className="text-btn" onClick={() => { setSearch(''); searchInput.current?.focus() }}><X />清除搜索</button>
            ) : !overview && !showAbout && !showDiagnostics && (
              <button className="text-btn" disabled={saving} onClick={resetSection}
                title={detail ? '仅恢复「' + detail.title + '」的默认设置，保留文件进度' : undefined}>
                <RotateCcw />
                {section === 'directory' ? '恢复默认目录' : '恢复本页默认值'}
              </button>
            )}
          </div>
          <div className="settings-content" ref={content}>
            <div className="settings-width">
              {overview && <ViewerOverview open={(id) => navigate('preview', id)} customized={customized} />}
              {detail && <div className="viewer-description">
                <detail.icon aria-hidden="true" />
                <span>{detail.formats}</span>
                <small>{selectedViewer && customized(selectedViewer) ? '已自定义' : '默认设置'}</small>
              </div>}
              {!overview && !results.length && !showAbout && !showDiagnostics && <p>没有找到相关设置，请换个关键词。</p>}
              {results.map((group, index) => (
                <section key={group.category + '/' + group.title}>
                  <h3>{query && <span>{group.category} / </span>}{group.title}
                    {query && group.viewer && results[index - 1]?.viewer !== group.viewer && (
                      <button className="text-btn viewer-link" onClick={() => navigate('preview', group.viewer)}>
                        查看{group.category}设置
                      </button>
                    )}
                  </h3>
                  {group.layout === 'manager' ? group.rows[0].control : (
                    <div className={'pref-group' + (group.layout === 'pair' ? ' pref-pair' : '')}>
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
                  )}
                  {group.note && <small className="pref-note">{group.note}</small>}
                </section>
              ))}
              {showDiagnostics && <Diagnostics api={diagnostics} />}
              {showAbout && <About desktop={desktop} hosted={hosted} icon={draft.appIcon} />}
            </div>
          </div>
          {(dirty || error || saving) && (
            <footer className="settings-footer">
              <div className="settings-width">
                {error || invalid ? (
                  <span role="alert">{error || '请检查缩略图分辨率'}</span>
                ) : (
                  <span role="status">
                    {directory !== storage?.next ? '保存后，下次启动时切换目录' : '有未保存的更改'}
                  </span>
                )}
                <button className="btn" disabled={saving} onClick={onClose}>取消</button>
                <button className="btn primary" disabled={saving || invalid} onClick={() => void save()}>
                  <Check />
                  {saving ? '正在保存…' : '保存设置'}
                </button>
              </div>
            </footer>
          )}
        </div>
      </div>
      {confirm && (
        <Modal
          label={confirm === 'reset' ? '恢复全部默认值' : '有未保存的更改'}
          onClose={() => setConfirm(undefined)}
        >
          {confirm === 'reset' ? (
            <>
              <h2>恢复全部默认值？</h2>
              <p className="settings-confirm">保存后将重置所有分类和预览器的设置，包括缓存上限。阅读和播放进度、应用目录、收藏、共享和已有缓存会保留。</p>
              <div className="form-actions">
                <button className="btn" onClick={() => setConfirm(undefined)}>取消</button>
                <button className="btn primary" onClick={reset}>恢复默认值</button>
              </div>
            </>
          ) : (
            <>
              <h2>保存更改后再返回？</h2>
              <p className="settings-confirm">你修改的设置尚未保存。</p>
              <div className="form-actions">
                <button className="btn" onClick={() => setConfirm(undefined)}>继续编辑</button>
                <button className="btn" onClick={onClose}>放弃更改</button>
                <button className="btn primary" disabled={invalid} onClick={() => void save()}>保存并返回</button>
              </div>
            </>
          )}
        </Modal>
      )}
    </Modal>
  )
}
