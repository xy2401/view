// Inspect the bounded prefix of a remote image. An incomplete or unrecognized
// header is a cache miss, never a reason to reject the original image.
function rotated(data: DataView, start: number, end: number) {
  if (start + 8 > end) return false
  const little = data.getUint16(start) === 0x4949
  if (!little && data.getUint16(start) !== 0x4d4d) return false
  if (data.getUint16(start + 2, little) !== 42) return false
  const ifd = start + data.getUint32(start + 4, little)
  if (ifd + 2 > end) return false
  const count = data.getUint16(ifd, little)
  for (let i = 0, p = ifd + 2; i < count && p + 12 <= end; i++, p += 12) {
    if (data.getUint16(p, little) !== 0x112) continue
    const orientation = data.getUint16(p + 8, little)
    return orientation >= 5 && orientation <= 8
  }
  return false
}

export function headerRatio(bytes: Uint8Array): number | undefined {
  if (bytes.length < 12) return
  const data = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const tag = data.getUint32(0)
  if (tag === 0x89504e47 && bytes.length >= 24 && data.getUint32(12) === 0x49484452)
    return data.getUint32(20) / data.getUint32(16)
  if (tag === 0x47494638) return data.getUint16(8, true) / data.getUint16(6, true)
  if (tag === 0x52494646 && data.getUint32(8) === 0x57454250 && bytes.length >= 30) {
    const format = data.getUint32(12)
    if (format === 0x56503858)
      return (1 + (data.getUint32(26, true) >>> 8)) / (1 + (data.getUint32(24, true) & 0xffffff))
    if (format === 0x5650384c) {
      const bits = data.getUint32(21, true)
      return (1 + ((bits >>> 14) & 0x3fff)) / (1 + (bits & 0x3fff))
    }
    if (format === 0x56503820)
      return (data.getUint16(28, true) & 0x3fff) / (data.getUint16(26, true) & 0x3fff)
  }
  const frame = jpegFrame(data)
  if (frame) return frame.swap ? frame.width / frame.height : frame.height / frame.width
}

// Share the bounded marker walk with the masonry size probe. Skip APP payloads
// (including embedded thumbnails) and stop before entropy-coded image data.
function jpegFrame(data: DataView) {
  const end = data.byteLength
  if (end < 4 || data.getUint16(0) !== 0xffd8) return
  let swap = false
  let jfif = false
  let adobe: number | undefined
  for (let p = 2; p + 4 <= end; ) {
    if (data.getUint8(p++) !== 0xff) return
    while (p < end && data.getUint8(p) === 0xff) p++
    if (p + 3 > end) return
    const marker = data.getUint8(p++)
    if (marker === 0xda || marker === 0xd9) return
    const length = data.getUint16(p)
    if (length < 2 || p + length > end) return
    if (marker === 0xe0 && length >= 16 && data.getUint32(p + 2) === 0x4a464946 && data.getUint8(p + 6) === 0)
      jfif = true
    if (marker === 0xe1 && length >= 16 && data.getUint32(p + 2) === 0x45786966)
      swap = rotated(data, p + 8, p + length)
    if (marker === 0xee && length >= 14 && data.getUint32(p + 2) === 0x41646f62 && data.getUint8(p + 6) === 0x65)
      adobe = data.getUint8(p + 13)
    // T.81 Table B.1 excludes DHT, JPG and DAC from the SOF marker range.
    if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
      if (length < 11) return
      const count = data.getUint8(p + 7)
      if (!count || length !== 8 + 3 * count) return
      const height = data.getUint16(p + 3)
      const width = data.getUint16(p + 5)
      if (!width || !height) return
      return { width, height, swap, marker, count, jfif, adobe, offset: p }
    }
    p += length
  }
}

function chromaSampling(y: number, cb: number, cr: number) {
  if (cb !== cr) return
  const factors = [y >> 4, y & 15, cb >> 4, cb & 15]
  if (factors.some((v) => v < 1 || v > 4)) return
  const [yh, yv, ch, cv] = factors
  const horizontal = yh / ch
  const vertical = yv / cv
  if (![1, 2, 4].includes(horizontal) || ![1, 2].includes(vertical)) return
  return '4:' + 4 / horizontal + ':' + (vertical === 2 ? 0 : 4 / horizontal)
}

export function jpegEncoding(bytes: Uint8Array) {
  const data = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  const frame = jpegFrame(data)
  if (!frame) return
  const { marker, count, jfif, adobe, offset } = frame
  const precision = data.getUint8(offset + 2)
  const process = marker & 3
  const lossless = process === 3
  if (marker === 0xc0 && precision !== 8) return
  if (lossless ? precision < 2 || precision > 16 : precision !== 8 && precision !== 12) return
  const coding = ['基线 DCT', '扩展顺序 DCT', '渐进式 DCT', '无损预测'][process]
  let color: string | undefined
  if (count === 1) color = '灰度'
  if (count === 3 || count === 4) {
    let ids = ''
    for (let i = 0; i < count; i++) ids += String.fromCharCode(data.getUint8(offset + 8 + i * 3))
    if (count === 3) {
      if (jfif || adobe === 1) color = 'YCbCr'
      else if (adobe === 0 || ids === 'RGB') color = 'RGB'
      else if (ids === '\x01\x02\x03' && !lossless) color = 'YCbCr'
    } else if (adobe === 2) color = 'YCCK'
    else if (adobe === 0 || ids === 'CMYK') color = 'CMYK'
  }
  return {
    编码方式: (marker & 4 ? '差分' : '') + coding,
    图像压缩: lossless ? '无损' : '有损',
    熵编码: marker & 8 ? '算术编码' : '霍夫曼编码',
    通道位深: precision + ' bit',
    色彩模式: color,
    分量数: count,
    色度采样: color === 'YCbCr' || color === 'YCCK'
      ? chromaSampling(data.getUint8(offset + 9), data.getUint8(offset + 12), data.getUint8(offset + 15))
      : undefined,
  }
}

// VP8X describes container features. Only the image chunk identifies the codec.
export function webpEncoding(bytes: Uint8Array) {
  const data = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  if (bytes.length < 20 || data.getUint32(0) !== 0x52494646 || data.getUint32(8) !== 0x57454250) return
  const fileEnd = 8 + data.getUint32(4, true)
  const end = Math.min(data.byteLength, fileEnd)
  for (let offset = 12; offset + 8 <= end; ) {
    const id = data.getUint32(offset)
    const size = data.getUint32(offset + 4, true)
    const start = offset + 8
    if (start + size > fileEnd) return
    const available = Math.min(end - start, size)
    if (id === 0x56503820 && available >= 10 && (data.getUint32(start + 2) & 0xffffff) === 0x9d012a)
      return { 编码方式: 'VP8', 图像压缩: '有损', 色度采样: '4:2:0' }
    if (id === 0x5650384c && available >= 5 && data.getUint8(start) === 0x2f)
      return { 编码方式: 'VP8L', 图像压缩: '无损' }
    if (id === 0x414e494d && available >= 6) return { 动画: '是' }
    offset += 8 + size + (size & 1)
  }
}
