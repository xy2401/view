import { useEffect, useState } from 'react'
import { AppSelect } from '../AppSelect'
import { CircleAlert, Download, FolderOpen, RefreshCw, ShieldCheck } from 'lucide-react'
import { readableSize } from '../browser/Files'
import type { DiagnosticBridge, DiagnosticSnapshot } from '../sources/types'
import './diagnostics.css'

const stamps = new Intl.DateTimeFormat('zh-CN', {
  month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false,
})
const words: Record<string, string> = {
  archive: '压缩包', local: '本地', audio: '音频', video: '视频', hover: '悬停预览',
  crashed: '崩溃', killed: '进程被终止', oom: '内存不足', 'abnormal-exit': '异常退出',
  'launch-failed': '启动失败', 'integrity-failure': '完整性检查失败', Utility: '辅助进程',
}

function describe(row: DiagnosticSnapshot['events'][number]) {
  const detail = [row.kind, row.origin, row.reason].map((item) => item && (words[item] ?? item))
  if (row.code !== undefined) detail.push(String(row.code))
  if (row.count) detail.push('累计 ' + row.count + ' 次')
  if (row.line) detail.push('第 ' + row.line + ' 行' + (row.column ? '，第 ' + row.column + ' 列' : ''))
  if (row.version) detail.push((row.event === 'worker-ready' ? 'FFmpeg ' : 'v') + row.version)
  return detail.filter(Boolean).join(' · ')
}

export function Diagnostics({ api }: { api: DiagnosticBridge }) {
  const [data, setData] = useState<DiagnosticSnapshot>()
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState('')
  const [error, setError] = useState('')
  const [expanded, setExpanded] = useState(false)
  const [filter, setFilter] = useState('all')

  async function run(action: 'read' | 'export' | 'logs' | 'crashpad' | 'windows') {
    setBusy(true)
    setError('')
    setNotice('')
    try {
      if (action === 'read') setData(await api.read())
      else if (action === 'export') {
        if (await api.export()) setNotice('诊断报告已保存。')
      } else await api.open(action)
    } catch {
      setError(action === 'read' ? '读取诊断信息失败，请刷新重试。' :
        action === 'export' ? '导出失败，请检查目标目录的写入权限。' : '无法打开目录，请检查目录是否存在。')
    } finally {
      setBusy(false)
    }
  }
  useEffect(() => { void run('read') }, [api])

  const entries = data?.events.filter((row) => filter === 'all' ||
    (filter === 'errors' ? row.abnormal : row.session === data.session))
  const media = data?.media

  return (
    <section className="diagnostics" aria-label="本地诊断" aria-busy={busy}>
      <div className="diag-actions">
        <strong><ShieldCheck size={17} /> 仅保存在本机</strong>
        <button className="text-btn" disabled={busy} onClick={() => run('read')}><RefreshCw />刷新</button>
        <button className="btn" disabled={busy} onClick={() => run('logs')}><FolderOpen />打开日志目录</button>
        <button className="btn primary" disabled={!data || busy} onClick={() => run('export')}>
          <Download />导出诊断信息
        </button>
      </div>
      {error && <p role="alert">{error}</p>}
      {notice && <p role="status">{notice}</p>}
      {!data && busy && <p role="status">正在读取诊断信息…</p>}
      {data && media && (
        <>
          <small>本地日志保留 {data.days} 天。导出报告包含运行信息、最近 1,000 条事件和转储摘要，不含文件路径、文件内容或内存转储。</small>
          {!data.writable && <p role="alert">当前无法写入日志，请检查应用目录的权限和可用空间。</p>}
          {!data.crashReporter && <p role="alert">本次启动未能启用本地崩溃转储。</p>}
          <div className="diag-stats">
            <div><small>当前版本</small><strong>View {data.runtime.version} · {data.runtime.arch}</strong></div>
            <div><small>原生媒体组件</small><strong>{!media.enabled ? '不可用' : media.version ? 'FFmpeg ' + media.version : '已就绪'}</strong></div>
            <div><small>工作线程</small><strong>创建 {media.created} · 复用 {media.reused} 次</strong></div>
            <div><small>本次运行</small><strong>当前播放 {media.active} · 抽帧 {media.captured} 次</strong></div>
          </div>
          <div className="diag-heading">
            <h3>最近崩溃 <span>· {data.dumps.length} 份转储</span></h3>
            {data.dumps.some((d) => d.source === 'windows') && (
              <button className="text-btn" disabled={busy} onClick={() => run('windows')}>Windows 转储目录</button>
            )}
            <button className="text-btn" disabled={busy} onClick={() => run('crashpad')}><FolderOpen />应用转储目录</button>
          </div>
          {data.dumps.length ? (
            <>
              <div className="diag-list">
                {data.dumps.slice(0, expanded ? 20 : 4).map((item, i) => (
                  <div className="diag-row" key={i}>
                    <time dateTime={item.at} title={new Date(item.at).toLocaleString()}>{stamps.format(new Date(item.at))}</time>
                    <span>{item.source === 'windows' ? 'Windows' : 'Crashpad'}</span>
                    <code>{item.code ?? '未记录异常码'}</code>
                    <small>{readableSize(item.size)}</small>
                  </div>
                ))}
              </div>
              {data.dumps.length > 4 && (
                <button className="text-btn" aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>
                  {expanded ? '收起' : '显示全部 ' + data.dumps.length + ' 份转储'}
                </button>
              )}
              <small>最多显示最近 20 份。原始转储可能包含内存中的私人信息，请谨慎分享。</small>
            </>
          ) : <p className="diag-empty">尚未发现崩溃转储。</p>}
          <div className="diag-heading">
            <h3>运行日志 <span>· 更新于 {stamps.format(new Date(data.at))}</span></h3>
            <AppSelect aria-label="筛选日志" value={filter} onChange={(e) => setFilter(e.target.value)}>
              <option value="all">全部事件</option>
              <option value="current">本次运行</option>
              <option value="errors">仅异常</option>
            </AppSelect>
          </div>
          {entries?.length ? (
            <div className="diag-list" aria-label="最近的运行日志" role="list">
              {entries.map((row, i) => (
                <div key={i} role="listitem" className="diag-row" data-error={row.abnormal || undefined}>
                  <time dateTime={row.at} title={new Date(row.at).toLocaleString()}>{stamps.format(new Date(row.at))}</time>
                  <span>{row.abnormal && <CircleAlert size={14} aria-label="异常" />}{row.title}</span>
                  <small>{describe(row)}</small>
                </div>
              ))}
            </div>
          ) : <p className="diag-empty">最近的日志中没有符合条件的事件。</p>}
        </>
      )}
    </section>
  )
}
