import assert from 'node:assert/strict'
import test from 'node:test'
import { headerRatio, jpegEncoding, webpEncoding } from './imageHeader.ts'

test('remote headers recognize PNG, GIF and the three WebP layouts without decoding pixels', () => {
  const headers = [
    '89504e470d0a1a0a 0000000d 49484452 000003c0 0000021c',
    '474946383961 c003 1c02 800000',
    '52494646 00000000 57454250 56503858 0a000000 00000000 bf0300 1b0200',
    '52494646 00000000 57454250 56503820 00000000 0000009d012a c003 1c02',
  ]
  for (const hex of headers)
    assert.equal(headerRatio(Buffer.from(hex.replaceAll(' ', ''), 'hex')), 540 / 960)
  const lossless = Buffer.from(
    '5249464600000000574542505650384c000000002f000000000000000000',
    'hex',
  )
  lossless.writeUInt32LE(959 | (539 << 14), 21)
  assert.equal(headerRatio(lossless), 540 / 960)
})

test('JPEG rotation is read from EXIF and truncated segments are ignored', () => {
  const bytes = Buffer.from(
    'ffd8ffe1002245786966000049492a0008000000010012010300010000000600000000000000' +
      'ffc0000b080190032001011100',
    'hex',
  )
  for (let end = 0; end < bytes.length; end++)
    assert.equal(headerRatio(bytes.subarray(0, end)), undefined)
  assert.equal(headerRatio(bytes), 2)
  bytes[30] = 1
  assert.equal(headerRatio(bytes), 0.5)
  bytes.fill(255, 16, 20)
  assert.equal(headerRatio(bytes), 0.5)
})

test('JPEG encoding comes from the main frame and respects component sampling ratios', () => {
  const header = (marker, sampling) => Buffer.from(
    '00ffd8fffe0006ffc0ffff' + 'ff' + marker + '00110814b81f100301' + sampling + '00021101031101',
    'hex',
  ).subarray(1)
  const base = header('c0', '22')
  assert.equal(headerRatio(base), 5304 / 7952)
  assert.deepEqual(jpegEncoding(base), {
    编码方式: '基线 DCT', 图像压缩: '有损', 熵编码: '霍夫曼编码', 通道位深: '8 bit',
    色彩模式: 'YCbCr', 分量数: 3, 色度采样: '4:2:0',
  })
  assert.equal(jpegEncoding(header('c2', '11')).编码方式, '渐进式 DCT')
  assert.equal(jpegEncoding(header('c2', '11')).色度采样, '4:4:4')
  assert.equal(jpegEncoding(header('c1', '21')).色度采样, '4:2:2')
  assert.equal(jpegEncoding(header('ca', '12')).熵编码, '算术编码')
  assert.equal(jpegEncoding(header('c0', '00')).色度采样, undefined)
  for (let n = 0; n < base.length; n++) assert.equal(jpegEncoding(base.subarray(0, n)), undefined)
  base[base.length - 10] = 4
  assert.equal(jpegEncoding(base), undefined)
  assert.equal(jpegEncoding(Buffer.from('ffd8ffffffff', 'hex')), undefined)
})

test('JPEG grayscale, RGB and Adobe YCCK do not get confused with ordinary YCbCr', () => {
  const parse = (hex) => jpegEncoding(Buffer.from('ffd8' + hex, 'hex'))
  const gray = parse('ffc3000b0c0190032001011100')
  assert.equal(gray.图像压缩, '无损')
  assert.equal(gray.通道位深, '12 bit')
  assert.equal(gray.色彩模式, '灰度')
  assert.equal(gray.色度采样, undefined)
  const rgb = parse('ffc00011080190032003521100471101421101')
  assert.equal(rgb.色彩模式, 'RGB')
  assert.equal(rgb.色度采样, undefined)
  const four = 'ffc00014080190032004012200021101031101042200'
  assert.equal(parse(four).色彩模式, undefined)
  assert.equal(parse('ffee000e41646f626500640000000002' + four).色彩模式, 'YCCK')
  assert.equal(parse('ffee000e41646f626500640000000000' + four).色彩模式, 'CMYK')
})

test('WebP skips padded metadata and distinguishes lossy, lossless and animation containers', () => {
  const header = Buffer.from('524946463200000057454250565038580a0000000000000000000000000049434350010000000000', 'hex')
  const codec = (name, data) => webpEncoding(Buffer.concat([header, Buffer.from(name), Buffer.from(data, 'hex')]))
  assert.equal(codec('VP8 ', '0a0000000000009d012ac0031c02').图像压缩, '有损')
  assert.equal(codec('VP8L', '0a0000002f00000000').图像压缩, '无损')
  assert.equal(codec('ANIM', '06000000000000000000').动画, '是')
  assert.equal(codec('VP8L', '0a0000002f00'), undefined)
  assert.equal(codec('VP8 ', '0a00000000000000000000000000'), undefined)
  assert.equal(webpEncoding(header), undefined)
})
