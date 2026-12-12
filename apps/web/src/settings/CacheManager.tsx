import { useCallback, useEffect, useState } from 'react'
import { FolderOpen, FolderPlus, Images, RefreshCw, Square, Trash2 } from 'lucide-react'
import { readableSize } from '../browser/Files'
import type { LocationRef, ThumbnailCacheInfo, ThumbnailSettings } from '../sources/types'
import { processed, type CacheBuild } from './useThumbnailBuild'

function capacity(mb: number) {
  return !mb ? '不限' : mb >= 1024 ? mb / 1024 + ' GB' : mb + ' MB'
}

export function CacheLimitOptions({ limits, fallback }: { limits: number[]; fallback?: number }) {
  return (
    <>
      {fallback !== undefined && <option value="">默认 · {capacity(fallback)}</option>}
      {limits.map((mb) => (
        <option key={mb} value={mb}>
          {capacity(mb)}
        </option>
      ))}
    </>
  )
}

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
  const [pending, setPending] = useState<{ id?: string; name: string }>()
  const [busy, setBusy] = useState(false)
  const progress = build.progress
  const locked = busy || build.busy || build.running
  const load = useCallback(
    async (clear?: { id?: string }) => {
      setError('')
      setBusy(true)
      try {
        setInfo(await (clear ? bridge.clearThumbnailCache(clear.id) : bridge.thumbnailCacheInfo()))
        setPending(undefined)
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

  return (
    <div className="cache-manager" aria-busy={busy}>
      {info && (
        <>
          <div className="cache-line">
            <b aria-live="polite">
              合计 {readableSize(info.bytes)} · {info.count.toLocaleString()} 张
            </b>
            <button
              className="text-btn"
              disabled={locked || !info.roots.length}
              onClick={() => setPending({ name: '全部目录' })}
            >
              <Trash2 size={14} />
              清空缓存
            </button>
          </div>
          <small>
            本次运行命中率 {requests ? Math.round((info.hits * 100) / requests) + '%' : '—'} ·
            平均写入 {info.writes ? (info.writeMs / info.writes).toFixed(1) + ' ms' : '—'}
          </small>
          {build.supported && (
            <div className="cache-actions cache-build">
              {currentFolder && (
                <button
                  className="text-btn"
                  title={'生成缓存 · ' + currentFolder.name}
                  disabled={locked || !!pending}
                  onClick={() => build.start({ url: currentFolder.url })}
                >
                  <Images size={15} />
                  生成当前文件夹缓存
                </button>
              )}
              <button
                className="text-btn"
                disabled={locked || !!pending}
                onClick={() => build.start({})}
              >
                <FolderPlus size={15} />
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
          {info.roots.length > 0 && (
            <div className="cache-albums">
              {info.roots.map((root) => (
                <div className="cache-line" key={root.id}>
                  <span title={root.name + ' · ' + root.id}>
                    {root.name} <small>{root.id.slice(0, 6)}</small>
                  </span>
                  <small>
                    {root.count.toLocaleString()} 张 · {readableSize(root.bytes)}
                  </small>
                  <select
                    aria-label={root.name + ' 的缓存上限'}
                    title={root.name + ' · 单文件缓存上限'}
                    value={settings.rootLimitsMB?.[root.id] ?? ''}
                    disabled={busy || !!pending}
                    onChange={(event) => {
                      const value = event.target.value
                      onLimitChange(root.id, value === '' ? undefined : Number(value))
                    }}
                  >
                    <CacheLimitOptions limits={limits} fallback={settings.cacheLimitMB} />
                  </select>
                  {build.supported && (
                    <button
                      disabled={locked || !!pending}
                      className="text-btn"
                      aria-label={'生成缓存 ' + root.name}
                      onClick={() => build.start({ id: root.id })}
                    >
                      生成缓存
                    </button>
                  )}
                  <button
                    disabled={locked}
                    className="text-btn"
                    aria-label={'清理 ' + root.name}
                    onClick={() => setPending(root)}
                  >
                    清理
                  </button>
                </div>
              ))}
            </div>
          )}
          {pending && (
            <div className="cache-line cache-confirm" role="group" aria-label="确认清理缓存">
              <span>清理「{pending.name}」的缩略图？原文件会保留。</span>
              <button className="text-btn" disabled={busy} onClick={() => setPending(undefined)}>
                取消清理
              </button>
              <button className="btn" disabled={locked} onClick={() => void load(pending)}>
                确认清理
              </button>
            </div>
          )}
          <small className="cache-location">{info.directory}</small>
        </>
      )}
      <div className="cache-actions">
        <button
          className="text-btn"
          onClick={() =>
            void bridge.openThumbnailCache().catch(() => setError('无法打开缓存文件夹。'))
          }
        >
          <FolderOpen size={15} />
          打开缓存文件夹
        </button>
        <button className="text-btn" disabled={busy} onClick={() => void load()}>
          <RefreshCw size={14} />
          刷新统计
        </button>
      </div>
      {error && <small role="alert">{error}</small>}
    </div>
  )
}
