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
  if (data.getUint16(0) !== 0xffd8) return
  let swap = false
  for (let p = 2; p + 4 <= bytes.length; ) {
    if (bytes[p++] !== 0xff) return
    while (bytes[p] === 0xff) p++
    const marker = bytes[p++]
    if (marker === 0xda || marker === 0xd9 || p + 2 > bytes.length) return
    const length = data.getUint16(p)
    if (length < 2 || p + length > bytes.length) return
    if (marker === 0xe1 && length >= 16 && data.getUint32(p + 2) === 0x45786966)
      swap = rotated(data, p + 8, p + length)
    if (marker >= 0xc0 && marker <= 0xc3 && length >= 7) {
      const height = data.getUint16(p + 3)
      const width = data.getUint16(p + 5)
      return swap ? width / height : height / width
    }
    p += length
  }
}
