import { readFile } from 'node:fs/promises'
import { crc32 } from 'node:zlib'

// Small, deterministic camera containers around a JPEG of the Magika sample.png.
// No sensor data is needed to verify offset, bounds and orientation handling.
export function rawFixture(jpeg, { little = true, direction = 1, offset = 192, strip = false } = {}) {
  const data = Buffer.alloc(offset + jpeg.length)
  const short = (little ? data.writeUInt16LE : data.writeUInt16BE).bind(data)
  const long = (little ? data.writeUInt32LE : data.writeUInt32BE).bind(data)
  data.write(little ? 'II' : 'MM')
  short(42, 2)
  long(16, 4)
  short(2, 16)
  function tag(at, id, type, value) {
    short(id, at)
    short(type, at + 2)
    long(1, at + 4)
    if (type === 3) short(value, at + 8)
    else long(value, at + 8)
  }
  tag(18, 0x112, 3, direction)
  tag(30, 0x14a, 4, 48)
  short(2, 48)
  tag(50, strip ? 0x111 : 0x201, 4, offset)
  tag(62, strip ? 0x117 : 0x202, 4, jpeg.length)
  long(16, 74) // Deliberate cycle back to IFD0.
  data.set(jpeg, offset)
  return data
}

export function cr3Fixture(jpeg, size = 64) {
  const prefix = Buffer.alloc(16 + size)
  prefix.writeUInt32BE(16)
  prefix.write('ftypcrx ', 4)
  prefix.writeUInt32BE(size, 16)
  prefix.write('mdat', 20)
  const box = Buffer.alloc(56)
  box.writeUInt32BE(56 + jpeg.length)
  box.write('uuid', 4)
  box.set(Buffer.from('eaf42b5e1c984b88b9fbb7dc406e4d16', 'hex'), 8)
  box.writeUInt32BE(jpeg.length + 24, 32)
  box.write('PRVW', 36)
  box.writeUInt32BE(jpeg.length, 52)
  return Buffer.concat([prefix, box, jpeg])
}

// RAR 4 with stored members, including real header and payload checksums.
export function rarFixture(entries) {
  const parts = [Buffer.from('526172211a0700', 'hex')]
  function header(type, flags, length) {
    const h = Buffer.alloc(length)
    h[2] = type
    h.writeUInt16LE(flags, 3)
    h.writeUInt16LE(length, 5)
    return h
  }
  function put(h) {
    h.writeUInt16LE(crc32(h.subarray(2)) & 0xffff)
    parts.push(h)
  }
  put(header(0x73, 0, 13))
  for (const [name, bytes] of Object.entries(entries)) {
    const h = header(0x74, 0x8000, 32 + Buffer.byteLength(name))
    h.writeUInt32LE(bytes.length, 7)
    h.writeUInt32LE(bytes.length, 11)
    h[15] = 3
    h.writeUInt32LE(crc32(bytes), 16)
    h[24] = 20
    h[25] = 0x30
    h.writeUInt16LE(h.length - 32, 26)
    h.writeUInt32LE(0o100644, 28)
    h.write(name, 32)
    put(h)
    parts.push(bytes)
  }
  put(header(0x7b, 0x4000, 7))
  return Buffer.concat(parts)
}

// Large stored member followed by small pages. Leave the padding sparse and
// never extract it. Readers must seek over the gap to reach the second header.
export function paddedRar(entries) {
  const stub = rarFixture({ 'pad.bin': Buffer.alloc(0), ...entries })
  const padding = 320 * 1024 * 1024
  const start = 20
  const end = start + stub.readUInt16LE(start + 5)
  stub.writeUInt32LE(padding, start + 7)
  stub.writeUInt32LE(padding, start + 11)
  stub.writeUInt16LE(crc32(stub.subarray(start + 2, end)) & 65535, start)
  return { first: stub.subarray(0, end), last: stub.subarray(end), size: stub.length + padding }
}

export async function coverFixtures() {
  const load = (name) => readFile(new URL('native-fixtures/' + name, import.meta.url))
  const jpeg = await load('preview.jpg')
  const archive = rarFixture({ '01.jpg': Buffer.from('broken'), 'book/p-cover.jpeg': jpeg })
  return {
    'sony.ARW': rawFixture(jpeg, { strip: true }),
    'nikon.nef': rawFixture(jpeg, { little: false, direction: 6 }),
    'canon.cr3': cr3Fixture(jpeg),
    'phone.heic': await load('camera.heic'),
    'photo.heif': await load('photo.heic'),
    'comic.cbr': archive,
    'pages.rar': archive,
    'book.7z': await load('pages.7z'),
  }
}
