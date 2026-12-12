import { useCallback, useEffect, useState } from 'react'
import { FolderOpen, RefreshCw, Trash2 } from 'lucide-react'
import { readableSize } from '../browser/Files'
import type { ThumbnailCacheInfo } from '../sources/types'

export function CacheManager() {
  const bridge = window.viewDesktop!
  const [info, setInfo] = useState<ThumbnailCacheInfo>()
  const [error, setError] = useState('')
  const [pending, setPending] = useState<{ id?: string; name: string }>()
  const [busy, setBusy] = useState(false)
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
  }, [load])
  const requests = info ? info.hits + info.misses : 0

  return (
    <div className="cache-manager" aria-busy={busy}>
      {info && (
        <>
          <div className="cache-line">
            <b aria-live="polite">
              {readableSize(info.bytes)} · {info.count.toLocaleString()} 张
            </b>
            <button
              className="text-btn"
              disabled={busy || !info.roots.length}
              onClick={() => setPending({ name: '全部目录' })}
            >
              <Trash2 size={14} />
              清空缓存
            </button>
          </div>
          <small>
            本次运行命中率 {requests ? Math.round((info.hits * 100) / requests) + '%' : '—'}
            　平均写入 {info.writes ? (info.writeMs / info.writes).toFixed(1) + ' ms' : '—'}
          </small>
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
                  <button
                    disabled={busy}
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
              <button className="btn" disabled={busy} onClick={() => void load(pending)}>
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
