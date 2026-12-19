// Used only by standalone browsers and Node servers without the desktop media
// service. Supply a seekable file, never a copy of the archive in WASM memory.
const maxEntries = 10000
const maxListing = 16 * 1024 * 1024
const maxMember = 64 * 1024 * 1024

function parseListing(text) {
  const items = []
  for (const block of text.replace(/[\r\n]+$/, '').split(/\r?\n\r?\n/)) {
    if (!block) continue
    if (items.length >= maxEntries) throw new Error('压缩包内条目超过 10,000 个')
    const fields = new Map()
    for (const line of block.split(/\r?\n/)) {
      const pos = line.indexOf(' = ')
      if (pos <= 0) throw new Error('压缩包目录无效')
      const key = line.slice(0, pos)
      if (fields.has(key)) throw new Error('压缩包目录无效')
      fields.set(key, line.slice(pos + 3))
    }
    const filename = fields.get('Path')
    const uncompressedSize = Number(fields.get('Size'))
    const attrs = fields.get('Attributes') ?? ''
    if (!filename || filename.length > 4096 || /[\0-\x1f]/.test(filename) ||
        !Number.isSafeInteger(uncompressedSize) || uncompressedSize < 0)
      throw new Error('压缩包目录无效')
    if (fields.get('Symbolic Link') || fields.get('Hard Link') || fields.get('Copy Link') ||
        fields.get('Alternate Stream') === '+' || /(?:^| )l[rwx-]{9}/.test(attrs)) continue
    items.push({
      filename, uncompressedSize, ordinal: items.length,
      directory: fields.get('Folder') === '+' || attrs.startsWith('D'),
      encrypted: fields.get('Encrypted') === '+',
    })
  }
  return items
}

function signature(read) {
  const header = new Uint8Array(8)
  read(header, 0, header.length, 0)
  const magic = String.fromCharCode(...header)
  if (magic.startsWith('7z\xbc\xaf\x27\x1c')) return ['7z', '-t7z']
  if (magic.startsWith('Rar!\x1a\x07\x01')) return ['RAR 5', '-tRar5']
  if (magic.startsWith('Rar!\x1a\x07\x00')) return ['RAR', '-tRar']
  throw new Error('压缩包格式无效')
}

export async function sevenZip(create, size, read, item) {
  if (!Number.isSafeInteger(size) || size < 8) throw new Error('压缩包大小无效')
  const [format, type] = signature(read)
  if (item && (item.directory || item.encrypted || item.uncompressedSize > maxMember ||
      item.filename.startsWith('@'))) throw new Error('无法读取压缩包内文件')
  const { FS, callMain } = await create({ stdin: () => null, printErr() {} })
  const input = '/input'
  FS.writeFile(input, new Uint8Array(0))
  const node = FS.lookupPath(input).node
  node.usedBytes = size
  // Override just this node. Keep MEMFS seek/stat and read at most 64 KiB at
  // a time, including when the decoder asks for a much larger input buffer.
  node.stream_ops = {
    ...node.stream_ops,
    read(_, buffer, offset, length, position) {
      if (position >= size) return 0
      const count = Math.min(length, size - position, 65536)
      if (read(buffer, offset, count, position) !== count) throw new Error('压缩包内容不完整')
      return count
    },
  }
  // -so writes only the requested member, with no paths created on disk.
  const out = FS.getStream(1)
  const limit = item ? item.uncompressedSize : maxListing
  const data = item ? new Uint8Array(limit) : undefined
  const decoder = new TextDecoder('utf-8', { fatal: true })
  let listing = '', written = 0
  out.stream_ops = {
    ...out.stream_ops,
    write(_, bytes, start, length) {
      if (written + length > limit) throw new Error('压缩包目录或文件大小超过上限')
      const chunk = bytes.subarray(start, start + length)
      if (data) data.set(chunk, written)
      else listing += decoder.decode(chunk, { stream: true })
      written += length
      return length
    },
  }
  const args = item ? ['e', '-so', '-y', '-spd', '-ssc', '-bb0'] : ['l', '-slt', '-ba']
  args.push(type, '-bd', '-p-', '-sccUTF-8', '--', input)
  if (item) args.push(item.filename)
  if (callMain(args) || (data && written !== limit)) throw new Error('压缩包已损坏或暂不支持')
  return data ?? { format, items: parseListing(listing + decoder.decode()) }
}
