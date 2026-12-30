import { useCallback, useEffect, useState } from 'react'
import { AppSelect } from '../AppSelect'
import {
  ArrowDown, ArrowUp, ChevronsUpDown, Folder, FolderOpen, FolderPlus, Images,
  RefreshCw, Search, Square, Trash2,
} from 'lucide-react'
import { Modal } from '../locations/Modal'
import './cache.css'
import { readableSize } from '../browser/Files'
import type { LocationRef, ThumbnailCacheInfo, ThumbnailSettings } from '../sources/types'
import { processed, type CacheBuild } from './useThumbnailBuild'

function capacity(mb: number) {
  return !mb ? '不限' : mb >= 1024 ? mb / 1024 + ' GB' : mb + ' MB'
}

export function CacheLimitOptions({ limits, fallback }: { limits: number[]; fallback?: number }) {
  return (
    <>
      {fallback !== undefined && <option key={fallback} value="">默认 · {capacity(fallback)}</option>}
      {limits.map((mb) => (
        <option key={mb} value={mb}>
          {capacity(mb)}
        </option>
      ))}
    </>
  )
}

type CacheRoot = ThumbnailCacheInfo['roots'][number]
type Column = 'name' | 'count' | 'bytes'
const columns: [Column, string][] = [['name', '目录名称'], ['count', '缓存数量'], ['bytes', '已用空间']]
const byName = new Intl.Collator('zh-CN', { numeric: true, sensitivity: 'base' })

export function CacheManager({
  build,
  currentFolder,
  settings,
  limits,
  onLimitChange,
}: {
  build: CacheBuild
  currentFolder?: LocationRef
  settings: ThumbnailSettings
  limits: number[]
  onLimitChange: (id: string, mb?: number) => void
}) {
  const bridge = window.viewDesktop!
  const [info, setInfo] = useState<ThumbnailCacheInfo>()
  const [error, setError] = useState('')
  const [pending, setPending] = useState<{ id?: string; name: string; count: number; bytes: number }>()
  const [filter, setFilter] = useState('')
  const [sort, setSort] = useState<{ key: Column; desc: boolean }>({ key: 'bytes', desc: true })
  const [busy, setBusy] = useState(false)
  const progress = build.progress
  const locked = busy || build.busy || build.running
  const load = useCallback(
    async (clear?: { id?: string }) => {
      setError('')
      setBusy(true)
      try {
        setInfo(await (clear ? bridge.clearThumbnailCache(clear.id) : bridge.thumbnailCacheInfo()))
        if (clear) setPending(undefined)
      } catch (error) {
        setError(error instanceof Error ? error.message : '操作失败，请重试。')
      } finally {
        setBusy(false)
      }
    },
    [bridge],
  )
  useEffect(() => {
    void load()
  }, [load, progress?.state])
  const requests = info ? info.hits + info.misses : 0

  const query = filter.trim().toLowerCase()
  const roots = info?.roots ?? []
  const nameCounts = new Map<string, number>()
  for (const { name } of roots) nameCounts.set(name, (nameCounts.get(name) ?? 0) + 1)
  function label(root: CacheRoot) {
    return nameCounts.get(root.name) === 1 ? root.name : root.name + ' · ' + root.id.slice(0, 8)
  }
  const visible = roots.filter(({ name, id }) =>
    !query || name.toLowerCase().includes(query) || id.toLowerCase().includes(query),
  ).sort((a, b) => {
    const order = sort.key === 'name' ? byName.compare(a.name, b.name) : a[sort.key] - b[sort.key]
    return (sort.desc ? -order : order) || byName.compare(a.name, b.name)
  })

  return (
    <div className="cache-manager" aria-busy={busy}>
      {info && (
        <dl className="cache-stats" aria-label="缓存统计" aria-live="polite">
          <div><dt>已用空间</dt><dd>{readableSize(info.bytes)}</dd></div>
          <div><dt>缩略图总数</dt><dd>{info.count.toLocaleString()} 张</dd></div>
          <div><dt>本次运行命中率</dt><dd>{requests ? Math.round((info.hits * 100) / requests) + '%' : '—'}</dd></div>
          <div><dt>平均写入时间</dt><dd>{info.writes ? (info.writeMs / info.writes).toFixed(1) + ' ms' : '—'}</dd></div>
        </dl>
      )}
      <div className="cache-tools">
        {build.supported && (
          <div className="cache-build">
            {currentFolder && (
              <button
                className="btn primary"
                title={'生成缓存 · ' + currentFolder.name}
                disabled={locked}
                onClick={() => build.start({ url: currentFolder.url })}
              >
                <Images />
                生成当前文件夹缓存
              </button>
            )}
            <button className="btn" disabled={locked} onClick={() => build.start({})}>
              <FolderPlus />
              选择文件夹生成
            </button>
            <label>
              <input
                type="checkbox"
                checked={build.running ? progress?.recursive : build.recursive}
                onChange={(event) => build.setRecursive(event.target.checked)}
                disabled={locked}
              />
              包含所有子文件夹
            </label>
          </div>
        )}
        <div className="cache-actions">
          <label className="settings-search">
            <Search size={15} />
            <input
              type="search"
              aria-label="筛选缓存目录"
              placeholder={'筛选目录' + (roots.length ? '（' + roots.length + '）' : '')}
              value={filter}
              onChange={(event) => setFilter(event.target.value)}
            />
          </label>
          <button className="text-btn" disabled={busy} onClick={() => void load()}>
            <RefreshCw />刷新统计
          </button>
          <button
            className="text-btn clear-cache"
            disabled={!info || locked || !roots.length}
            onClick={() => info && setPending({ name: '全部目录', count: info.count, bytes: info.bytes })}
          >
            <Trash2 />清空缓存
          </button>
        </div>
      </div>
      {progress && (
        <div className="cache-progress">
          <div className="cache-line">
            <span title={progress.name}>
              {build.running ? '正在生成' : progress.state === 'stopped' ? '已停止' : '已完成'}{' '}
              · {progress.name}
            </span>
            {build.running && (
              <button className="text-btn" disabled={build.busy} onClick={build.stop}>
                <Square size={13} />
                停止生成
              </button>
            )}
          </div>
          {build.running && (
            <progress
              aria-label="缓存生成进度"
              value={progress.scanning ? undefined : processed(progress)}
              max={Math.max(1, progress.total)}
            />
          )}
          <small>
            {build.running && '按已保存的设置生成，关闭设置后继续运行。'}
            {progress.folders.toLocaleString()} 个文件夹 · 新生成{' '}
            {progress.generated.toLocaleString()} 张 · 已跳过{' '}
            {progress.skipped.toLocaleString()} 张
            {progress.failed > 0 && ' · ' + progress.failed.toLocaleString() + ' 张失败'}
            {progress.unreadable > 0 &&
              ' · ' + progress.unreadable.toLocaleString() + ' 个文件夹无法读取'}
          </small>
        </div>
      )}
      {build.error && <small role="alert">{build.error}</small>}
      {error && !pending && <small role="alert">{error}</small>}
      {info && (
        <>
          <table className="cache-albums" aria-label="目录缓存">
            <thead>
              <tr>
                {columns.map(([key, title]) => {
                  const active = sort.key === key
                  const Icon = !active ? ChevronsUpDown : sort.desc ? ArrowDown : ArrowUp
                  return (
                    <th key={key} scope="col" aria-sort={active ? (sort.desc ? 'descending' : 'ascending') : undefined}>
                      <button onClick={() => setSort({ key, desc: active ? !sort.desc : key !== 'name' })}>
                        {title}<Icon />
                      </button>
                    </th>
                  )
                })}
                <th scope="col">容量上限</th>
                <th scope="col">操作</th>
              </tr>
            </thead>
            <tbody>
              {visible.map((root) => {
                const name = label(root)
                const limit = settings.rootLimitsMB?.[root.id] ?? settings.cacheLimitMB
                const used = limit ? root.bytes / (limit * 1024 ** 2) : 0
                return (
                  <tr key={root.id}>
                    <th scope="row">
                      <div title={root.name + ' · ' + root.id}><Folder /><span>{name}</span></div>
                    </th>
                    <td>{root.count.toLocaleString()} 张</td>
                    <td>
                      <div className="cache-usage">
                        {readableSize(root.bytes)}
                        {!!limit && (
                          <span title={'占上限的 ' + (used * 100).toFixed(1) + '%'}>
                            <i style={{ width: Math.min(100, used * 100) + '%' }} />
                          </span>
                        )}
                      </div>
                    </td>
                    <td>
                      <AppSelect
                        aria-label={name + ' 的缓存上限'}
                        value={settings.rootLimitsMB?.[root.id] ?? ''}
                        disabled={busy}
                        onChange={(event) => {
                          const value = event.target.value
                          onLimitChange(root.id, value === '' ? undefined : Number(value))
                        }}
                      >
                        <CacheLimitOptions limits={limits} fallback={settings.cacheLimitMB} />
                      </AppSelect>
                    </td>
                    <td>
                      {build.supported && (
                        <button
                          disabled={locked}
                          className="text-btn"
                          aria-label={'生成缓存 ' + name}
                          onClick={() => build.start({ id: root.id })}
                        >
                          生成缓存
                        </button>
                      )}
                      <button
                        disabled={locked}
                        className="text-btn clear-cache"
                        aria-label={'清理 ' + name}
                        onClick={() => setPending({ ...root, name })}
                      >
                        清理
                      </button>
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
          {!visible.length && (
            <div className="cache-empty">
              {roots.length ? '没有匹配的缓存目录' : '暂无缓存，浏览或生成缩略图后会显示在这里。'}
            </div>
          )}
        </>
      )}
      <div className="cache-location">
        <button
          className="text-btn"
          onClick={() => void bridge.openThumbnailCache().catch(() => setError('无法打开缓存文件夹。'))}
        >
          <FolderOpen />打开缓存文件夹
        </button>
        <small>{info?.directory}</small>
      </div>
      {pending && (
        <Modal label="确认清理缓存" onClose={() => { if (!busy) setPending(undefined) }}>
          <h2>{pending.id ? '清理此目录的缓存？' : '清空全部缓存？'}</h2>
          <p className="settings-confirm">
            将立即清理「{pending.name}」的 {pending.count.toLocaleString()} 张缩略图，共 {readableSize(pending.bytes)}。原文件会保留。
          </p>
          {error && <p className="error" role="alert">{error}</p>}
          <div className="form-actions">
            <button className="btn" disabled={busy} onClick={() => setPending(undefined)}>取消清理</button>
            <button className="btn confirm-clear" disabled={locked} onClick={() => void load(pending)}>
              {busy ? '正在清理…' : '确认清理'}
            </button>
          </div>
        </Modal>
      )}
    </div>
  )
}
