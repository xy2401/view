import { useEffect, useState } from 'react'
import { AppSelect } from '../AppSelect'
import { ChevronRight, ExternalLink, Search } from 'lucide-react'
import type catalog from 'virtual:view-licenses'
import type { Library, LicenseInfo } from 'virtual:view-licenses'
import type { DesktopState } from '../sources/types'
import { appIcons, type AppIcon } from './appIcons'
import './about.css'

const kinds = { direct: '直接依赖', indirect: '间接依赖', resource: '内置资源' }
const platforms: Record<string, string> = { win32: 'Windows', darwin: 'macOS', linux: 'Linux' }

function LicenseFiles({ files }: LicenseInfo) {
  return files.map(({ name, text }) => (
    <div className="license-file" key={name}>
      <small>{name}</small>
      <pre tabIndex={0}>{text}</pre>
    </div>
  ))
}

function LibraryRow({ item }: { item: Library }) {
  const [open, setOpen] = useState(false)
  const target = item.targets.length === 2 ? '前端和桌面端共用' : item.targets[0] === 'web' ? '前端' : '桌面端'
  return (
    <details className="library-row" onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary>
        <ChevronRight size={15} />
        <span className="library-name">
          <strong>{item.name}</strong> <small>{item.version}</small>
        </span>
        <small className="library-purpose">{item.purpose ?? kinds[item.kind]}</small>
        <span className="library-license">{item.license || '未声明'}</span>
      </summary>
      {open && (
        <div className="library-notices">
          <small>
            {kinds[item.kind]} · {target}
            {!!item.requiredBy?.length && ' · 由 ' + item.requiredBy.join('、') + ' 引入'}
          </small>
          {item.files.length ? (
            <LicenseFiles {...item} />
          ) : (
            <p>{item.license ? '安装包仅声明了许可类型，未附带许可正文。' : '安装包未提供许可信息。'}</p>
          )}
        </div>
      )}
    </details>
  )
}

export function About({ desktop, hosted, icon }: { desktop: DesktopState | null; hosted: boolean; icon: AppIcon }) {
  const [data, setData] = useState<typeof catalog>()
  const [failed, setFailed] = useState(false)
  const [noticeError, setNoticeError] = useState(false)
  const [search, setSearch] = useState('')
  const [kind, setKind] = useState('')
  useEffect(() => {
    import('virtual:view-licenses')
      .then((module) => setData(module.default))
      .catch(() => setFailed(true))
  }, [])

  if (failed) return <p role="alert">无法加载许可清单，请重新打开设置。</p>
  if (!data) return <p role="status">正在读取许可清单…</p>

  const runtime = desktop?.runtime
  const mode = desktop ? '桌面端' : hosted ? '局域网共享' : '网页版'
  const query = search.trim().toLowerCase()
  const components = data.components.filter((item) =>
    (!kind || item.kind === kind) &&
    [item.name, item.version, item.purpose, item.license, kinds[item.kind]]
      .join(' ').toLowerCase().includes(query),
  )

  return (
    <section className="about-view" aria-label="关于 View">
      <div className="about-identity">
        <img className="about-mark" src={appIcons[icon].src} alt="" width="46" height="46" />
        <div>
          <div className="about-version">
            <strong>View</strong>
            <span>v{runtime?.version ?? data.version}</span>
            <small>
              {mode}
              {runtime && ' · ' + (platforms[runtime.platform] ?? runtime.platform) + ' ' + runtime.arch}
            </small>
          </div>
          <small>
            {runtime
              ? 'Electron ' + runtime.electron + ' · Chromium ' + runtime.chromium + ' · Node.js ' + runtime.node
              : '只读文件浏览与预览'}
          </small>
        </div>
      </div>
      <div className="project-license">
        <strong>项目许可（License）</strong>
        {data.project.files.length ? (
          <details>
            <summary>{data.project.license || '查看许可正文'}</summary>
            <LicenseFiles {...data.project} />
          </details>
        ) : (
          <span>{data.project.license || 'View 尚未声明项目许可证。'}</span>
        )}
        {runtime?.hasChromiumNotices && (
          <button className="text-btn" onClick={() => {
            setNoticeError(false)
            void window.viewDesktop!.openChromiumNotices().catch(() => setNoticeError(true))
          }}>
            Chromium 许可 <ExternalLink />
          </button>
        )}
        {runtime?.hasMediaNotices && (
          <button className="text-btn" onClick={() => {
            setNoticeError(false)
            void window.viewDesktop!.openMediaNotices!().catch(() => setNoticeError(true))
          }}>
            libmpv 与 FFmpeg 许可 <ExternalLink />
          </button>
        )}
        {noticeError && <span role="alert">无法打开许可文件。</span>}
      </div>
      <div className="library-tools">
        <h3>第三方组件 <span>{components.length}</span></h3>
        <label className="settings-search">
          <Search size={15} />
          <input
            type="search"
            aria-label="搜索第三方组件"
            placeholder="搜索名称、用途或许可证"
            value={search}
            onChange={(event) => setSearch(event.target.value)}
          />
        </label>
        <AppSelect aria-label="组件类别" value={kind} onChange={(event) => setKind(event.target.value)}>
          <option value="">全部类别</option>
          {Object.entries(kinds).map(([key, name]) => <option key={key} value={key}>{name}</option>)}
        </AppSelect>
      </div>
      {components.length ? (
        <div className="pref-group">
          {components.map((item) => (
            <LibraryRow key={item.name + '@' + item.version} item={item} />
          ))}
        </div>
      ) : (
        <p role="status">没有匹配的组件，请调整关键词或类别。</p>
      )}
    </section>
  )
}
