import { readableSize } from '../browser/Files'
import type { ArchiveInfo } from './packages'

const methods: Record<number, string> = {
  0: '存储（Store）',
  8: 'Deflate',
  9: 'Deflate64',
  12: 'BZIP2',
  14: 'LZMA',
  93: 'Zstandard',
  95: 'XZ',
  98: 'PPMd',
}

function validSize(bytes?: number) {
  return bytes !== undefined && Number.isSafeInteger(bytes) && bytes >= 0 ? bytes : undefined
}

function compression(size?: number, unpacked?: number) {
  if (size == null || !unpacked) return '—'
  const delta = unpacked - size
  const ratio = ((size / unpacked) * 100).toFixed(2) + '%'
  if (!delta) return ratio
  return ratio + (delta > 0 ? ' · 节省 ' : ' · 增加 ') + readableSize(Math.abs(delta))
}

export function ArchiveDetails({ info, name }: { info: ArchiveInfo; name: string }) {
  const { format, files, folders, encrypted } = info
  const comic = name.match(/\.(cbz|cbr)$/i)?.[1].toUpperCase()
  const size = validSize(info.size)
  const unpacked = validSize(info.unpackedSize)
  const algorithms = info.methods?.map((id) => methods[id] ?? '方法 ' + id).join('、')
  return (
    <>
      <div>
        <dt>压缩格式</dt>
        <dd>{comic ? comic + '（' + format + '）' : format}</dd>
      </div>
      <div>
        <dt>包内内容</dt>
        <dd>{files} 个文件{folders > 0 && ' · ' + folders + ' 个文件夹'}</dd>
      </div>
      {info.methods && (
        <>
          <div>
            <dt>压缩算法</dt>
            <dd>{algorithms || '—'}</dd>
          </div>
          <div>
            <dt>加密状态</dt>
            <dd>{!encrypted ? '未加密' : encrypted === files ? '全部加密' : encrypted + ' 个文件加密'}</dd>
          </div>
        </>
      )}
      <div>
        <dt>压缩包大小</dt>
        <dd title={size != null ? size.toLocaleString() + ' 字节' : undefined}>{readableSize(size)}</dd>
      </div>
      <div>
        <dt>解压后大小</dt>
        <dd title={unpacked != null ? unpacked.toLocaleString() + ' 字节' : undefined}>{readableSize(unpacked)}</dd>
      </div>
      <div title="压缩包大小 ÷ 解压后大小，包含目录等开销">
        <dt>压缩率</dt>
        <dd>{compression(size, unpacked)}</dd>
      </div>
    </>
  )
}
