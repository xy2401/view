import type { ReactNode } from 'react'
import type { Entry } from '../sources'
import { rate, type DetailFields } from '../sources/fileDetails'
import { readableSize } from '../browser/Files'
import { ArchiveDetails } from './ArchiveDetails'
import { DownloadButton, downloadLabel } from './DownloadButton'
import type { ArchiveInfo } from './packages'

export function FileDetails({ entry, viewer, fields, archive, duration, children }: {
  entry: Entry
  viewer: string
  fields: DetailFields
  archive?: ArchiveInfo
  duration?: number
  children: ReactNode
}) {
  const { size, modified, name } = entry
  const estimated = size && duration && !fields.总码率 && !fields.码率 && rate(size * 8 / duration)
  const details = estimated ? { ...fields, 总码率: '约 ' + estimated } : fields
  return (
    <dl className={archive ? 'file-details archive-details' : 'file-details'}>
      {Object.entries(details).map(([label, value]) => {
        if (typeof value !== 'string' && !Number.isFinite(value)) return null
        const text = String(value).trim().slice(0, 300)
        return text && (
          <div key={label}>
            <dt>{label}</dt>
            <dd title={text}>{text}</dd>
          </div>
        )
      })}
      {archive ? <ArchiveDetails info={archive} name={name} /> : (
        <div>
          <dt>大小</dt>
          <dd title={size != null ? size.toLocaleString() + ' 字节' : undefined}>{readableSize(size)}</dd>
        </div>
      )}
      <div>
        <dt>修改时间</dt>
        <dd>{modified ? new Date(modified).toLocaleString() : '—'}</dd>
      </div>
      {!archive && (
        <>
          <div>
            <dt>扩展名</dt>
            <dd>{name.match(/\.([^.]+)$/)?.[1] ?? '无'}</dd>
          </div>
          <div>
            <dt>当前查看器</dt>
            <dd>{viewer}</dd>
          </div>
        </>
      )}
      {(downloadLabel(entry) || children) && (
        <div className="original-file">
          <dt>操作</dt>
          <dd>
            <DownloadButton entry={entry} showLabel />
            {children}
          </dd>
        </div>
      )}
    </dl>
  )
}
