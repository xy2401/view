import assert from 'node:assert/strict'
import test from 'node:test'
import { findContentBounds } from './contentBounds.ts'

function sheet(width = 120, height = 180) {
  const data = new Uint8ClampedArray(width * height * 4).fill(255)
  function mark(x, y, w, h, color = [0, 0, 0]) {
    for (let row = y; row < y + h; row++) {
      for (let col = x; col < x + w; col++) data.set(color, (row * width + col) * 4)
    }
  }
  return { mark, scan: () => findContentBounds(data, width, height) }
}

test('blank, nearly white and page-number-only pages keep their original size', () => {
  const { mark, scan } = sheet()
  assert.equal(scan(), null)
  mark(10, 5, 100, 170, [253, 253, 253])
  mark(119, 1, 1, 1)
  mark(0, 2, 1, 1)
  mark(40, 137, 1, 1)
  assert.equal(scan(), null)
  mark(56, 160, 8, 10)
  assert.equal(scan(), null)
})

test('keeps faint text, colored strokes, thin folios and diagonals but ignores stray dots', () => {
  const { mark, scan } = sheet()
  mark(25, 40, 70, 80)
  mark(40, 14, 35, 1, [247, 247, 247])
  mark(100, 60, 1, 30, [255, 255, 0])
  mark(60, 152, 1, 8)
  for (let i = 0; i < 6; i++) mark(12 + i, 55 + i, 1, 1)
  mark(1, 1, 1, 1)
  mark(119, 179, 1, 1)
  assert.deepEqual(scan(), { left: 11 / 120, top: 13 / 180, right: 102 / 120, bottom: 161 / 180 })
})

test('clamps safety padding to the page and preserves full-bleed art', () => {
  const { mark, scan } = sheet(900, 600)
  mark(0, 120, 780, 480, [245, 250, 250])
  assert.deepEqual(scan(), { left: 0, top: 117 / 600, right: 783 / 900, bottom: 1 })
  mark(899, 0, 1, 20)
  assert.equal(scan(), null)
})

test('solid illustration edges can meet across a spread without an artificial white border', () => {
  const { mark, scan } = sheet()
  mark(12, 36, 96, 108, [140, 200, 170])
  assert.deepEqual(scan(), { left: 0.1, top: 0.2, right: 0.9, bottom: 0.8 })
  // A partial-pixel boundary is blended with the paper in the thumbnail.
  mark(11, 36, 1, 108, [230, 243, 237])
  mark(108, 36, 1, 108, [198, 228, 213])
  assert.deepEqual(scan(), { left: 0.1, top: 0.2, right: 0.9, bottom: 0.8 })
})
