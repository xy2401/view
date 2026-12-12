import assert from 'node:assert/strict'
import test from 'node:test'
import { headerRatio } from './imageHeader.ts'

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
