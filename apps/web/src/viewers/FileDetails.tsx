import type { ReactNode } from 'react'
import { FolderOpen } from 'lucide-react'
import type { Entry } from '../sources'
import { rate, type DetailFields } from '../sources/fileDetails'
import { readableSize } from '../browser/Files'
import { ArchiveDetails } from './ArchiveDetails'
import { DownloadButton, downloadLabel } from './DownloadButton'
import type { PackageInfo } from './packages'

function PackageDetails({ info, unpackedBook, onBrowse }: {
  info: PackageInfo
  unpackedBook: boolean
  onBrowse?: () => void
}) {
  const { files, groups, unpackedSize } = info
  const archive = 'format' in info
  return (
    <>
      <div className="package-summary">
        <dt>{unpackedBook ? '清单资源' : '包内内容'}</dt>
        <dd>
          <span title={!archive && unpackedSize != null ? unpackedSize.toLocaleString() + ' 字节' : undefined}>
            {files} 个文件
            {archive && info.folders > 0 && ' · ' + info.folders + ' 个文件夹'}
            {!archive && unpackedSize != null && ' · 解压后 ' + readableSize(unpackedSize)}
          </span>
          {onBrowse && (
            <button className="text-btn" title="以 ZIP 方式浏览包内文件" onClick={onBrowse}>
              <FolderOpen />
              浏览压缩包
            </button>
          )}
        </dd>
      </div>
      {groups.map(({ name, count, size }) => (
        <div key={name}>
          <dt>{name}</dt>
          <dd title={size != null ? '解压后 ' + size.toLocaleString() + ' 字节' : undefined}>
            {count} {['图片', '幻灯片', '工作表'].includes(name) ? '张' : '个'}
            {size != null && ' · ' + readableSize(size)}
          </dd>
        </div>
      ))}
    </>
  )
}

export function FileDetails({ entry, viewer, fields, packageInfo, onBrowsePackage, duration, children }: {
  entry: Entry
  viewer: string
  fields: DetailFields
  packageInfo?: PackageInfo
  onBrowsePackage?: () => void
  duration?: number
  children: ReactNode
}) {
  const { size, modified, name } = entry
  const archive = packageInfo && 'format' in packageInfo ? packageInfo : undefined
  const estimated = size && duration && !fields.总码率 && !fields.码率 && rate(size * 8 / duration)
  const details = estimated ? { ...fields, 总码率: '约 ' + estimated } : fields
  return (
    <dl className={archive ? 'file-details archive-details' : 'file-details'}>
      {Object.entries(details).map(([label, value]) => {
        if (typeof value !== 'string' && !Number.isFinite(value)) return null
        const text = String(value).trim().slice(0, 300)
        return text && (
          <div key={label} className={label === '书名' || label === '标题' ? 'file-title' : undefined}>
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
      {packageInfo && (
        <PackageDetails info={packageInfo} unpackedBook={!!entry.bookRoot} onBrowse={onBrowsePackage} />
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
