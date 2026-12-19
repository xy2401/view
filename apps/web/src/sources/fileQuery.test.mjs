import assert from 'node:assert/strict'
import { test } from 'node:test'
import { compareEntries, initialQuery, restoreOrder } from './fileQuery.ts'

test('default sort keeps folders first, groups media suffixes and respects numeric names', () => {
  const rows = ['p10.JPG', 'b.mp4', 'a.webm', 'p2.jpg', 'q.png', 'z.tiff', 'a.txt', 'README'].map(
    (name) => ({ name, directory: false }),
  )
  rows.push({ name: 'z.2', directory: true }, { name: 'a.3', directory: true })
  const names = (order) => [...rows].sort(compareEntries(order)).map((entry) => entry.name)
  const files = ['p2.jpg', 'p10.JPG', 'q.png', 'z.tiff', 'b.mp4', 'a.webm', 'README', 'a.txt']
  assert.deepEqual(names(initialQuery), ['a.3', 'z.2', ...files])
  assert.deepEqual(names({ ...initialQuery, descending: true }), ['z.2', 'a.3', ...files.reverse()])
})

test('MPEG-TS sorts with videos even when TypeScript uses the same suffix', () => {
  const rows = ['code.ts', 'a.txt', 'b.mp4', 'c.webm', 'a.png', 'video.ts'].map((name) => ({
    name, directory: false, transportStream: name === 'video.ts',
  }))
  assert.deepEqual(rows.sort(compareEntries(initialQuery)).map((row) => row.name),
    ['a.png', 'b.mp4', 'video.ts', 'c.webm', 'code.ts', 'a.txt'])
})

test('old automatic name order follows the new default, explicit choices survive reload', () => {
  const name = { sort: 'name', descending: false }
  const size = { sort: 'size', descending: true }
  assert.deepEqual(restoreOrder({}), { sort: 'type', descending: false })
  assert.deepEqual(restoreOrder(name), { sort: 'type', descending: false })
  assert.deepEqual(restoreOrder({ order: name }), name)
  assert.deepEqual(restoreOrder(size), size)
  assert.deepEqual(restoreOrder({ ...name, descending: true }), { sort: 'name', descending: true })
})
