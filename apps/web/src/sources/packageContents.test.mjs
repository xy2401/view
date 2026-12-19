import assert from 'node:assert/strict'
import { test } from 'node:test'
import { packageContents } from './packageContents.ts'

test('only indexed files contribute, with groups ordered by uncompressed bytes', () => {
  const items = [
    { path: 'Media.png', directory: true, size: 123 },
    { path: 'Media.png/cover.SVG', size: 10 },
    { path: 'audio/sample.MP3', size: 40 },
    { path: 'Media.png/page', size: 20 },
    { path: 'photo.jpg', size: 15 },
    { path: 'empty', size: 0 },
  ]
  const manifest = new Map([
    ['Media.png/page', 'application/xhtml+xml; charset=utf-8'],
    ['missing.gif', 'image/gif'],
  ])
  assert.deepEqual(packageContents(items, { manifest }), {
    files: 5, unpackedSize: 85,
    groups: [
      { name: '音频', count: 1, size: 40 },
      { name: '图片', count: 2, size: 25 },
      { name: '网页', count: 1, size: 20 },
      { name: '其他', count: 1, size: 0 },
    ],
  })
})

test('Office parts are counted once, including embedded documents and binary sheets', () => {
  const items = [
    'word/document.xml', 'word/fonts/font.odttf', 'word/media/drawing.emf',
    'word/embeddings/sample.xlsx', 'ppt/media/demo.mp4', 'xl/worksheets/sheet1.bin',
    'xl/charts/chart1.xml', 'xl/worksheets/_rels/sheet1.xml.rels',
  ].map((path) => ({ path, size: 1 }))
  const { files, groups, unpackedSize } = packageContents(items, { office: true })
  assert.deepEqual(groups.map((group) => group.name),
    ['正文', '字体', '图片', '嵌入对象', '视频', '工作表', '图表', 'XML'])
  assert.equal(files, items.length)
  assert.equal(unpackedSize, items.length)
})

test('missing or unsafe lengths never appear as zero or partial totals', () => {
  for (const size of [undefined, -1, NaN, Number.MAX_SAFE_INTEGER]) {
    const result = packageContents([{ path: 'a.css', size: 1 }, { path: 'b.css', size }])
    assert.equal(result.files, 2)
    assert.equal(result.unpackedSize, undefined)
    assert.deepEqual(result.groups, [{ name: '样式表', count: 2, size: undefined }])
  }
})
