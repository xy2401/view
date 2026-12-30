import assert from 'node:assert/strict'
import { test } from 'node:test'
import { randomUUID } from 'node:crypto'
import { createRequire } from 'node:module'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright'
import { zipSync, unzipSync, strToU8 } from 'fflate'
import { startSharing } from '../../apps/desktop/src/sharing/server.mjs'
import { fixturePath, testDirectory } from '../paths.mjs'
import { rarFixture } from '../cover-fixtures.mjs'
import { silentFlac, silentOpus } from '../audio-fixture.mjs'
import { mediaSize, storeAudio, storeMovie } from '../store-fixture.mjs'
import { mockMicrophone, turnBySound } from './sound-fixture.mjs'
import { openViewerSettings } from './viewer-settings.mjs'

const sharp = createRequire(new URL('../../apps/desktop/package.json', import.meta.url))('sharp')
const png = await readFile(fixturePath('sample.png'))
const zip = (items) =>
  zipSync(
    Object.fromEntries(
      Object.entries(items).map(([name, data]) => [
        name,
        typeof data === 'string' ? strToU8(data) : data,
      ]),
    ),
  )
const button = (page, name) => page.getByRole('button', { name, exact: true })
const file = (page, name) => page.locator('[data-entry-url$="/' + name + '"]')
const fontFamily = (locator) => locator.evaluate((node) => getComputedStyle(node).fontFamily)

// Off-center 300 × 500 artwork on a 400 × 600 white page.
function borderedPage() {
  return sharp({ create: { width: 300, height: 500, channels: 3, background: 'teal' } })
    .extend({ left: 40, right: 60, top: 70, bottom: 30, background: 'white' }).png().toBuffer()
}

async function open(t, files, prepare) {
  const dir = await testDirectory('formats', t)
  for (const [name, data] of Object.entries(files)) await writeFile(join(dir, name), data)
  await prepare?.(dir)
  const accessKey = randomUUID()
  const server = await startSharing({
    host: '127.0.0.1',
    webRoot: fileURLToPath(new URL('../../apps/web/dist/', import.meta.url)),
    accessKey,
    getShares: () => [{ id: 'test', name: '测试文档', path: dir }],
  })
  t.after(() => server.stop())
  const origin = 'http://127.0.0.1:' + server.port
  const browser = await chromium.launch({ executablePath: process.env.VIEW_CHROMIUM_PATH })
  t.after(() => browser.close())
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } })
  const errors = []
  page.setDefaultTimeout(6000)
  page.on('pageerror', (err) => errors.push(err.message))
  await page.route(/^https?:/, (route) => {
    if (new URL(route.request().url()).origin === origin) return route.continue()
    errors.push(route.request().url())
    return route.abort()
  })
  t.after(() => assert.deepEqual(errors, []))
  await page.goto(origin)
  await page.getByLabel('访问密钥', { exact: true }).fill(accessKey)
  await button(page, '打开共享位置').click()
  await page.locator('.location-open').click()
  return page
}

test('preview mode follows the viewer across files, settings and manual switches', async (t) => {
  const page = await open(t, {
    'first.md': '# First', 'next.markdown': '# Next', 'sample.txt': 'Plain',
    'one.pdf': await sample('pdf'), 'two.pdf': await sample('pdf'),
  })
  const pane = page.locator('.preview-content')
  await file(page, 'first.md').click()
  await button(pane, '源码').click()
  await file(page, 'sample.txt').click()
  await pane.getByText('Plain', { exact: true }).waitFor()
  await file(page, 'next.markdown').click()
  await pane.getByText('# Next', { exact: true }).waitFor()
  await button(page, '设置').click()
  await openViewerSettings(page, 'Markdown')
  assert.equal(await page.getByLabel('Markdown 默认打开方式').inputValue(), 'source')
  await openViewerSettings(page, 'PDF')
  await page.getByLabel('PDF 默认打开方式').selectOption('hex')
  await button(page, '保存设置').click()
  await file(page, 'one.pdf').click()
  await pane.getByText(/十六进制 · 最多/).waitFor()
  await button(pane, '返回预览').click()
  await file(page, 'two.pdf').click()
  await pane.locator('.pdf-page canvas').first().waitFor()
  await file(page, 'first.md').click()
  await pane.getByText('# First', { exact: true }).waitFor()
  await button(pane, '预览').click()
  await file(page, 'next.markdown').click()
  await pane.getByRole('heading', { name: 'Next' }).waitFor()
})

test('shared folders can refresh from empty space without offering desktop actions', async (t) => {
  let root
  const page = await open(t, {}, (dir) => { root = dir })
  await page.getByText('空文件夹', { exact: true }).click({ button: 'right' })
  const actions = page.getByRole('menuitem')
  assert.deepEqual(await actions.allTextContents(), ['刷新'])
  await writeFile(join(root, 'added.txt'), 'new')
  await actions.click()
  await file(page, 'added.txt').waitFor()
})

test('working previews stay clean and unsupported or broken files offer checks in place', async (t) => {
  const page = await open(t, {
    'plain.txt': 'Just text',
    'unknown.bin': Buffer.from([0, 255, 5, 103]),
    'broken.pdf': '%PDF-1.4\ninvalid',
    'works.zip': zip({ 'note.txt': 'Read me' }),
    'photo.png': png,
  })
  const pane = page.locator('.preview-content')
  const checks = pane.locator('.file-checks')
  await file(page, 'plain.txt').click()
  await pane.getByText('Just text').waitFor()
  assert.equal(await pane.locator('.preview-footer, .file-checks').count(), 0)
  await button(pane, '文件信息').click()
  assert.equal(await checks.count(), 0)
  assert(await button(pane, '下载原文件').isVisible())
  await button(pane, '文件信息').click()

  await file(page, 'unknown.bin').click()
  await pane.getByText('暂未支持此文件的预览').waitFor()
  assert(await button(checks, '识别格式').isVisible())
  assert(await button(checks, '按文本查看').isVisible())
  await button(checks, '十六进制').click()
  await pane.getByText(/000000 +00 ff 05 67/).waitFor()
  await button(pane, '返回预览').click()
  await button(checks, '识别格式').waitFor()
  await file(page, 'broken.pdf').click()
  await pane.getByRole('alert').filter({ hasText: '无法打开 PDF' }).waitFor()
  assert(await button(checks, '识别格式').isVisible())
  assert.equal(await button(pane, '源码').count(), 0)
  await button(pane, '文件信息').click()
  assert.equal(await checks.count(), 1)
  await button(checks, '十六进制').click()
  await pane.getByText(/000000 +25 50 44 46/).waitFor()
  await button(pane, '返回预览').click()
  await pane.getByRole('alert').filter({ hasText: '无法打开 PDF' }).waitFor()
  await file(page, 'works.zip').click()
  await pane.locator('.package-list').waitFor()
  await button(pane, '文件信息').click()
  assert.equal(await checks.count(), 0)
  await button(pane, '文件信息').click()
  await file(page, 'photo.png').click()
  await pane.locator('.image-frame img').waitFor()
  assert.equal(await pane.locator('.view-controls, .file-checks').count(), 0)
})

test('archive details use full archive sizes and the existing index, including mixed methods and empty files', async (t) => {
  const archive = zipSync({
    'book/text/one.txt': strToU8('a'.repeat(8192)),
    'book/raw.bin': [new Uint8Array(1024), { level: 0 }],
    'book/': new Uint8Array(),
  })
  const tiny = zipSync({ 'raw.bin': new Uint8Array(1) }, { level: 0 })
  const page = await open(t, {
    'mixed.zip': archive,
    'empty.zip': zip({}),
    'tiny.zip': tiny,
    'plain.txt': 'readable',
  })
  const reads = []
  page.on('request', (request) => {
    const url = new URL(request.url())
    if (url.pathname.includes('mixed.zip') && url.search !== '?cover=1') reads.push(url.search)
  })
  const info = page.locator('.archive-details')
  const value = (label) => info.locator('div').filter({ has: page.getByText(label, { exact: true }) }).locator('dd')
  await file(page, 'mixed.zip').click()
  await page.locator('.package-list').getByText('book').waitFor()
  assert.equal(await info.count(), 0)
  await button(page, '文件信息').click()
  assert.equal(await value('压缩格式').innerText(), 'ZIP')
  assert.equal(await value('压缩算法').innerText(), 'Deflate、存储（Store）')
  assert.equal(await value('包内内容').innerText(), '2 个文件 · 2 个文件夹')
  assert.equal(await button(info, '浏览压缩包').count(), 0)
  assert.equal(await value('文本').innerText(), '1 个 · 8.0 KB')
  assert.equal(await value('其他').innerText(), '1 个 · 1.0 KB')
  assert.equal(await value('加密状态').innerText(), '未加密')
  assert.equal(await value('解压后大小').innerText(), '9.0 KB')
  const ratio = (archive.length / 9216 * 100).toFixed(2)
  const saved = ((9216 - archive.length) / 1024).toFixed(1)
  assert.equal(await value('压缩率').innerText(), ratio + '% · 节省 ' + saved + ' KB')
  await page.getByLabel('搜索压缩包').fill('one.txt')
  await button(page, '文件信息').click()
  await button(page, '文件信息').click()
  assert.equal(await value('包内内容').innerText(), '2 个文件 · 2 个文件夹')
  assert.deepEqual(reads, ['?archive-index=1'])
  await file(page, 'tiny.zip').click()
  await info.getByText('1 B', { exact: true }).waitFor()
  assert.equal(await value('压缩率').innerText(), (tiny.length * 100).toFixed(2) + '% · 增加 ' + (tiny.length - 1) + ' B')
  await file(page, 'empty.zip').click()
  await info.getByText('0 个文件').waitFor()
  assert.equal(await value('压缩率').innerText(), '—')
  assert.equal(await value('压缩算法').innerText(), '—')
  await file(page, 'plain.txt').click()
  await page.locator('.file-details').getByText('扩展名').waitFor()
  assert.equal(await info.count(), 0)
})

test('zip directories, search, individual extraction and comic pages work offline', async (t) => {
  const book = zip({
    'chapter/10.png': png,
    'chapter/2.png': png,
    'chapter/note.txt': 'Embedded text',
  })
  const page = await open(t, {
    'album.zip': book,
    'book.cbz': book,
    'unsafe.zip': zip({ '../hidden.txt': 'Hidden' }),
  })
  const reads = []
  page.on('request', (request) => {
    const { pathname, search } = new URL(request.url())
    if (/\.(zip|cbz)(\/|$)/.test(pathname) && search !== '?cover=1')
      reads.push(pathname.slice('/files/test/'.length) + search)
  })
  await file(page, 'album.zip').click()
  const list = page.locator('.package-list')
  await list.getByText('chapter').click()
  const header = page.locator('.preview-heading')
  await header.locator('.package-path').filter({ hasText: 'chapter/' }).waitFor()
  await button(page, '压缩包上一级').click()
  await header.getByLabel('搜索压缩包').fill('txt')
  assert.deepEqual(reads.splice(0), ['album.zip/?archive-index=1'])
  await list.getByText('chapter/note.txt').click()
  await page.getByText('Embedded text').waitFor()
  assert(await header.getByText('chapter/note.txt').isVisible())
  assert.deepEqual(reads.splice(0), ['album.zip/chapter/note.txt'])
  await button(header, '返回目录').click()
  assert.equal(await list.getByRole('button').count(), 1)
  await file(page, 'book.cbz').click()
  await page.locator('.image-frame img[alt="2.png"]').waitFor()
  await button(page, '文件信息').click()
  await page.locator('.file-details').getByText('CBZ（ZIP）').waitFor()
  await button(page, '文件信息').click()
  assert.deepEqual(reads.splice(0), ['book.cbz/?archive-index=1', 'book.cbz/chapter/2.png'])
  const member = header.locator('.member-tools')
  await button(member, '放大').click()
  const zoom = await button(member, '放大').boundingBox()
  const next = await button(member, '下一页').boundingBox()
  assert(Math.abs(zoom.y + zoom.height / 2 - next.y - next.height / 2) < 1)
  await button(member, '下一页').click()
  await page.locator('.image-frame img[alt="10.png"]').waitFor()
  assert.deepEqual(reads.splice(0), ['book.cbz/chapter/10.png'])
  await file(page, 'album.zip').click()
  await list.getByText('chapter').waitFor()
  await file(page, 'book.cbz').click()
  await page.locator('.image-frame img[alt="10.png"]').waitFor()
  assert.deepEqual(reads.splice(0), [
    'album.zip/?archive-index=1', 'book.cbz/?archive-index=1', 'book.cbz/chapter/10.png',
  ])
  await page.locator('.package-view').focus()
  await page.keyboard.press('ArrowLeft')
  await page.locator('.image-frame img[alt="2.png"]').waitFor()
  await file(page, 'unsafe.zip').click()
  await page.getByText(/不安全的路径/).waitFor()
  assert.deepEqual(reads, ['book.cbz/chapter/2.png', 'unsafe.zip/?archive-index=1'])
})

test('sound page turns advance one comic spread and stop at the archive directory', async (t) => {
  const scans = Object.fromEntries([1, 2, 3, 4, 5, 6].map((n) => [n + '.png', png]))
  const page = await open(t, { 'album.cbz': zip(scans) })
  await page.evaluate(mockMicrophone)
  await file(page, 'album.cbz').click()
  await button(page, '双页阅读').click()
  await button(page, '下一页').click()
  await page.locator('.package-view img[alt="3.png"]').waitFor()
  await turnBySound(page)
  await page.locator('.package-view img[alt="5.png"]').waitFor()
  await page.locator('.member-tools').getByText('4–5 / 6', { exact: true }).waitFor()
  await button(page, '返回目录').click()
  await page.waitForFunction(() => window.track.readyState === 'ended')
})

test('CBZ quick preview honors comic spread settings, trims white borders and returns to the member list', async (t) => {
  const image = await borderedPage()
  const pages = Object.fromEntries([1, 2, 3, 4, 5].map((i) => [i + '.png', image]))
  const page = await open(t, { 'album.cbz': zip(pages) })
  await page.setViewportSize({ width: 2160, height: 960 })
  const panel = page.getByRole('dialog', { name: '设置', exact: true })
  const spread = panel.getByRole('switch', { name: '漫画 双页阅读' })
  const gap = panel.getByLabel('漫画 双页面间距')
  const cover = panel.getByRole('switch', { name: '漫画 封面独立显示' })
  const crop = panel.getByRole('switch', { name: '漫画 自动裁剪白边' })
  const openSettings = async () => {
    await button(page, '设置').click()
    await openViewerSettings(page, '压缩包和漫画')
  }
  // The outer canvas must contain only the visible part of each scan and the
  // requested gap, regardless of how much the preview has scaled the images.
  const expectPages = (numbers, gap = 0, aspect = 400 / 600) =>
    page.waitForFunction(({ numbers, gap, aspect }) => {
      const canvas = document.querySelector('.package-view .image-frame:not(.holding) .image-canvas')
      if (!canvas) return false
      const images = [...canvas.querySelectorAll('img')]
        .sort((a, b) => a.getBoundingClientRect().left - b.getBoundingClientRect().left)
      if (images.length !== numbers.length || !images.every((img, i) => img.alt === numbers[i] + '.png')) return false
      const { width, height } = canvas.getBoundingClientRect()
      return height > 0 && Math.abs(width - height * aspect * numbers.length - gap) < 0.1
    }, { numbers, gap, aspect })

  await file(page, 'album.cbz').click()
  await expectPages([1])
  await openSettings()
  assert.equal(await spread.getAttribute('aria-checked'), 'false')
  assert.equal(await gap.inputValue(), '0')
  assert.equal(await cover.getAttribute('aria-checked'), 'true')
  assert.equal(await crop.getAttribute('aria-checked'), 'false')
  await spread.click()
  await button(panel, '保存设置').click()
  await expectPages([1])
  await button(page, '下一页').click()
  await expectPages([2, 3])

  await openSettings()
  await gap.fill('18')
  await cover.click()
  await crop.click()
  await button(panel, '保存设置').click()
  await expectPages([1, 2], 18, 300 / 500)
  await page.locator('.member-tools').getByText('1–2 / 5', { exact: true }).waitFor()
  await button(page, '下一页').click()
  await expectPages([3, 4], 18, 300 / 500)
  await page.locator('.package-view').focus()
  await page.keyboard.press('ArrowLeft')
  await expectPages([1, 2], 18, 300 / 500)
  await button(page, '返回目录').click()
  await page.locator('.package-list').getByText('3.png', { exact: true }).click()
  await expectPages([3, 4], 18, 300 / 500)

  await openSettings()
  assert.equal(await spread.getAttribute('aria-checked'), 'true')
  assert.equal(await gap.inputValue(), '18')
  assert.equal(await cover.getAttribute('aria-checked'), 'false')
  assert.equal(await crop.getAttribute('aria-checked'), 'true')
  await button(panel, '恢复本页默认值').click()
  await button(panel, '保存设置').click()
  await expectPages([3])
})

test('switching quick previews aborts a pending archive index or page', async (t) => {
  const page = await open(t, {
    'pending.zip': zip({ 'note.txt': 'test' }),
    'comic.cbz': zip({ '1.png': png }),
    'next.txt': 'Ready',
  })
  await page.evaluate(() => {
    const original = window.fetch
    window.pendingReads = []
    window.fetch = (input, options) => {
      const url = String(input)
      if (!url.endsWith('/pending.zip/?archive-index=1') && !url.endsWith('/comic.cbz/1.png'))
        return original(input, options)
      const { signal } = options
      window.pendingReads.push(signal)
      return new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason)))
    }
  })
  await file(page, 'pending.zip').click()
  await page.waitForFunction(() => window.pendingReads.length === 1)
  await file(page, 'comic.cbz').click()
  await page.waitForFunction(() => window.pendingReads.length === 2)
  await file(page, 'next.txt').click()
  await page.getByText('Ready').waitFor()
  assert(await page.evaluate(() => window.pendingReads.every((signal) => signal.aborted)))
})

test('cover rules update folders and ZIP/CBZ on save and support clearing and resetting', async (t) => {
  const pages = {
    '01.png': png, '02.png': png, '03.png': png, '04.png': png,
    'X-cOvEr-back.png': png, '封面.png': png,
  }
  const album = { ...pages, 'P-COVER.JPEG': png }
  const page = await open(t, { 'book.zip': zip(album), 'comic.cbz': zip(pages) }, async (dir) => {
    await mkdir(join(dir, 'Album'))
    for (const [name, data] of Object.entries(album)) await writeFile(join(dir, 'Album', name), data)
  })
  const check = (first, comic = first) => page.waitForFunction(([first, comic]) => {
    const covers = [...document.querySelectorAll('.entry-card .folder-art img')]
    return covers.length === 3 && covers.every((img) => {
      const path = decodeURIComponent(new URL(img.src).pathname)
      return img.naturalWidth > 0 && path.endsWith('/' + (path.includes('/comic.cbz/') ? comic : first))
    })
  }, [first, comic])
  const input = page.getByLabel('封面匹配规则')
  const edit = async () => {
    await button(page, '设置').click()
    await button(page, '布局与浏览').click()
  }
  await button(page, '网格视图').click()
  await check('P-COVER.JPEG', 'X-cOvEr-back.png')
  await edit()
  await input.fill('封面，*cover*')
  await button(page, '保存设置').click()
  await check('封面.png')
  await page.reload()
  await page.locator('.location-open').click()
  await check('封面.png')
  await edit()
  assert.equal(await input.inputValue(), '封面，*cover*')
  await input.fill('')
  await button(page, '保存设置').click()
  await check('01.png')
  await edit()
  await button(page, '恢复默认规则').click()
  await button(page, '保存设置').click()
  await check('P-COVER.JPEG', 'X-cOvEr-back.png')
})

test('JPEG details work without EXIF and update for tagged photos, WebP and PNG', async (t) => {
  const sample = () => sharp({ create: { width: 960, height: 640, channels: 3, background: 'navy' } })
  const plain = await sample().jpeg({ chromaSubsampling: '4:2:0' }).toBuffer()
  const jfif = Buffer.from('ffe000104a46494600010201004800480000', 'hex')
  const tagged = await sample().withMetadata({ density: 300, orientation: 6 }).withExifMerge({
    IFD0: { Model: 'Studio camera', Software: 'Sample Editor' },
    IFD2: { DateTimeOriginal: '2024:04:07 15:33:37', FNumber: '28/10', FocalLengthIn35mmFilm: '35', ExposureTime: '1/125' },
  }).jpeg({ progressive: true, chromaSubsampling: '4:4:4' }).toBuffer()
  const page = await open(t, {
    'plain.jpg': Buffer.concat([plain, Buffer.alloc(180000)]),
    'density.jpg': Buffer.concat([plain.subarray(0, 2), jfif, plain.subarray(2)]),
    'tagged.jpg': tagged,
    'lossless.webp': await sample().webp({ lossless: true }).toBuffer(),
    'sample.png': png,
  })
  await file(page, 'plain.jpg').click()
  await page.locator('.inspector .image-frame img[alt="plain.jpg"]').waitFor()
  const ranges = []
  page.on('request', (request) => {
    if (request.url().endsWith('/plain.jpg') && request.headers().range) ranges.push(request.headers().range)
  })
  await button(page, '文件信息').click()
  const details = page.locator('.file-details')
  const expectFields = async (...fields) => {
    for (const value of fields) await details.getByText(value, { exact: true }).waitFor()
  }
  await expectFields('JPEG', '基线 DCT', '8 bit', '霍夫曼编码', '4:2:0', 'YCbCr')
  assert.deepEqual(ranges, [])
  await file(page, 'tagged.jpg').click()
  await expectFields('渐进式 DCT', '4:4:4', 'sRGB', '300 ppi', '顺时针 90°', 'Studio camera',
    'Sample Editor', '2024-04-07 15:33:37', '35 mm', 'f/2.8', '1/125 s')
  assert.equal(await details.getByText('4:2:0').count(), 0)
  await file(page, 'lossless.webp').click()
  await expectFields('VP8L', '无损')
  assert.equal(await details.getByText('Studio camera').count(), 0)
  await file(page, 'sample.png').click()
  await expectFields('无损（Deflate）')
  await file(page, 'density.jpg').click()
  await expectFields('1.02', '72 ppi')
  await file(page, 'plain.jpg').click()
  await expectFields('4:2:0')
  assert.equal(await details.getByText('72 ppi').count(), 0)
  assert.deepEqual(ranges, [])
})

test('Store photo details fetch the missing EXIF range only when requested', async (t) => {
  const jpeg = await sharp({ create: { width: 80, height: 40, channels: 3, background: 'navy' } })
    .withExif({ IFD0: { Model: 'Archive Camera' } }).jpeg().toBuffer()
  // Keep the camera tag beyond the signature prefix, as in a photo with a large comment.
  const photo = Buffer.concat([
    jpeg.subarray(0, 2), Buffer.from([0xff, 0xfe, 0x20, 0x02]), Buffer.alloc(8192, 32),
    jpeg.subarray(2), Buffer.alloc(200000),
  ])
  const page = await open(t, { 'photos.zip': zipSync({ 'photo.jpg': photo }, { level: 0 }) })
  const ranges = []
  page.on('request', (request) => {
    if (request.url().endsWith('/photos.zip/photo.jpg') && request.headers().range)
      ranges.push(request.headers().range)
  })
  await file(page, 'photos.zip').dblclick()
  await file(page, 'photo.jpg').click()
  await page.locator('.inspector .image-frame img[alt="photo.jpg"]').waitFor()
  assert(!ranges.includes('bytes=4096-131071'))
  await button(page, '文件信息').click()
  await page.locator('.file-details').getByText('Archive Camera', { exact: true }).waitFor()
  await page.locator('.file-details').getByText('基线 DCT', { exact: true }).waitFor()
  assert.equal(ranges.filter((range) => range === 'bytes=4096-131071').length, 1)
  await button(page, '文件信息').click()
  await button(page, '文件信息').click()
  assert.equal(ranges.filter((range) => range === 'bytes=4096-131071').length, 1)
})

test('ZIP, CBZ, RAR, CBR and solid 7z covers lead to the explorer, masonry and two-page reader', async (t) => {
  const pages = { '10.png': png, '2.png': png, '1.png': png, '3.png': png }
  const page = await open(t, {
    '1.cbz': zip(pages),
    '3.cbr': rarFixture(pages),
    '4.rar': rarFixture(Object.fromEntries(Object.entries(pages).map(([name, data]) => ['vol 1/' + name, data]))),
    '5.7z': await readFile(new URL('../native-fixtures/reading.7z', import.meta.url)),
    '2.zip': zip({ '卷 #1/': new Uint8Array(), ...Object.fromEntries(
      Object.entries(pages).map(([name, data]) => ['卷 #1/' + name, data]),
    ) }),
  })
  await button(page, '设置').click()
  await openViewerSettings(page, '压缩包和漫画')
  const coverSetting = page.getByRole('switch', { name: '漫画 封面独立显示' })
  assert.equal(await coverSetting.getAttribute('aria-checked'), 'true')
  await coverSetting.click()
  await button(page, '保存设置').click()
  await button(page, '瀑布流视图').click()
  const display = (...names) => page.waitForFunction((names) => {
    const nodes = document.querySelectorAll('.image-frame:not(.holding) img')
    return nodes.length === names.length && names.every((name, i) => nodes[i].alt === name)
  }, names)
  const requests = []
  page.on('request', (request) => {
    const url = new URL(request.url())
    if (/\.(?:cbz|zip|cbr|rar|7z)$/i.test(url.pathname) && !url.search) requests.push(url.href)
  })
  for (const name of ['1.cbz', '2.zip', '3.cbr', '4.rar', '5.7z']) {
    const volume = file(page, name)
    const cover = volume.locator('.folder-art img').first()
    await cover.waitFor()
    await page.waitForFunction((img) => img.naturalWidth > 0, await cover.elementHandle())
    assert.match(await cover.getAttribute('src'), /\/1\.png(\?|$)/)
    await volume.dblclick()
    const subdir = name === '2.zip' ? '卷 #1' : name === '4.rar' ? 'vol 1' : ''
    if (subdir) await page.locator('.entry-card').filter({ hasText: subdir }).dblclick()
    if (name === '4.rar') {
      await button(page, '定位当前目录').click()
      const tree = page.getByRole('tree', { name: '测试文档 目录树' })
      await tree.locator('[aria-current=page]').filter({ hasText: subdir }).waitFor()
      for (const title of ['3.cbr', '4.rar', '5.7z']) await button(tree, title).waitFor()
    }
    await file(page, '1.png').locator('img').first().waitFor()
    assert.deepEqual(
      await page.locator('.masonry-photo').evaluateAll((nodes) =>
        nodes.map((node) => node.dataset.entryUrl.split('/').at(-1))),
      ['1.png', '2.png', '3.png', '10.png'],
    )
    await file(page, '1.png').dblclick()
    if (name === '1.cbz') {
      await display('1.png')
      await button(page, '双页阅读').click()
    }
    await display('1.png', '2.png')
    assert.equal(await button(page, '双页阅读').getAttribute('aria-pressed'), 'true')
    await page.locator('.image-frame img[alt="2.png"]').hover()
    await page.mouse.wheel(0, 120)
    await display('3.png', '10.png')
    assert(await button(page, '下一个').isDisabled())
    await button(page, '预览全屏').click()
    await page.locator('.filmstrip').waitFor()
    await display('3.png', '10.png')
    await page.keyboard.press('ArrowLeft')
    await display('1.png', '2.png')
    if (name === '5.7z') {
      await button(page, '播放幻灯片').click()
      await display('3.png', '10.png')
      await page.mouse.move(600, 320)
      await button(page, '暂停幻灯片').click()
    }
    await button(page, '退出预览全屏').click()
    await button(page, '返回列表').click()
    if (subdir) await button(page, '返回上一级').click()
    await button(page, '返回上一级').click()
    await volume.waitFor()
    assert.equal(await volume.getAttribute('aria-pressed'), 'true')
  }
  assert.deepEqual(requests, [])
})

test('the shared catalog reads 7z, RAR and CBR entries', async (t) => {
  // Self-contained archives containing one file named note.txt.
  const seven = Buffer.from(
    'N3q8ryccAAQxdRt6EgAAAAAAAABaAAAAAAAAAHMQLbQBAA1IZWxsbyBhcmNoaXZlcwABBAYAAQkSAAcLAQABISEBAAwOAAgKATUyTOIAAAUBGQwAAAAAAAAAAAAAAAAREwBuAG8AdABlAC4AdAB4AHQAAAAZABQKAQDLiOg2DYrdARUGAQAgAAAAAAA=',
    'base64',
  )
  const rar = Buffer.from(
    'UmFyIRoHAM+QcwAADQAAAAAAAACacHQAgCgADgAAAA4AAAACNTJM4gAAAAAUMAgAIAAAAG5vdGUudHh0SGVsbG8gYXJjaGl2ZXMEsHsAAAcA',
    'base64',
  )
  const page = await open(t, { 'sample.7z': seven, 'sample.rar': rar, 'book.cbr': rar })
  for (const name of ['sample.7z', 'sample.rar', 'book.cbr']) {
    await file(page, name).click()
    await button(page, '文件信息').click()
    const info = page.locator('.archive-details')
    await info.getByText(name === 'sample.7z' ? '7z' : name === 'sample.rar' ? 'RAR' : 'CBR（RAR）').waitFor()
    await info.getByText('14 B', { exact: true }).waitFor()
    assert.equal(await info.getByText('压缩算法').count(), 0)
    await button(page, '文件信息').click()
    await page.locator('.package-list').getByText('note.txt').click()
    await page.getByText('Hello archives').waitFor()
  }
})

const sample = (ext) => readFile(fixturePath('sample.' + ext))

test('compressed media members inherit their own player settings and return to the archive', async (t) => {
  const page = await open(t, {
    'mixed.zip': zip({
      'clip.webm': await readFile(fixturePath('video.webm')),
      'track.flac': silentFlac(png),
      'code.ts': 'const title: string = "example"',
    }),
  })
  const panel = page.getByRole('dialog', { name: '设置', exact: true })
  await button(page, '设置').click()
  for (const [name, rate] of [['视频', '1.75'], ['音频', '0.75']]) {
    await openViewerSettings(page, name)
    await panel.getByRole('switch', { name: name + '自动播放' }).click()
    await panel.getByLabel(name + '播放倍速').selectOption(rate)
  }
  await button(panel, '保存设置').click()
  await file(page, 'mixed.zip').click()
  const member = (name) => page.locator('.package-list').getByText(name, { exact: true }).click()
  for (const [name, kind, rate] of [['clip.webm', 'video', 1.75], ['track.flac', 'audio', 0.75]]) {
    await member(name)
    const media = page.locator('.package-view ' + kind)
    await page.waitForFunction((el) => el.readyState > 0, await media.elementHandle())
    assert.match(await media.getAttribute('src'), /^blob:/)
    assert.deepEqual(await media.evaluate((el) => [el.paused, el.playbackRate]), [true, rate])
    await button(page, '设置').click()
    await openViewerSettings(page, kind === 'video' ? '视频' : '音频')
    await button(panel, '恢复本页默认值').click()
    await button(panel, '保存设置').click()
    assert.equal(await media.evaluate((el) => el.playbackRate), 1)
    await button(page, '返回目录').click()
  }
  await member('code.ts')
  await page.locator('.package-view').getByText(/example/).first().waitFor()
  assert.doesNotMatch(await page.evaluate(() => localStorage.getItem('view.reading.v1') ?? ''), /blob:/)
})

test('Store quick preview shares the folder player, tags and index across search, wheel and back', async (t) => {
  const page = await open(t, {
    'media.zip': zipSync({
      'A #1/clip.webm': await readFile(fixturePath('video.webm')),
      'A #1/track.flac': silentFlac(png),
      'A #1/track.lrc': strToU8('[00:00.00]Test'),
      'B/other.opus': silentOpus,
    }, { level: 0 }),
  })
  const reads = []
  page.on('request', (request) => {
    if (request.url().includes('media.zip')) reads.push(new URL(request.url()))
  })
  await file(page, 'media.zip').click()
  const search = page.getByLabel('搜索压缩包')
  await search.fill('clip')
  await page.locator('.package-list').getByText('A #1/clip.webm').click()
  const video = page.locator('.inspector .media-player video')
  await video.hover()
  await page.waitForFunction((v) => v.currentTime > 0 && !v.paused, await video.elementHandle())
  assert.match(await video.getAttribute('src'), /media\.zip\/A%20%231\/clip\.webm$/)
  await page.mouse.wheel(0, 120)
  const audio = page.locator('.inspector .media-player audio')
  await page.waitForFunction((a) => a.currentTime > 0 && !a.paused, await audio.elementHandle())
  await page.getByText('演奏者 · 试音').waitFor()
  await page.locator('.album-sleeve img[alt="试音 封面"]').waitFor()
  await button(page, '歌词').click()
  await page.locator('.caption-tools select option').filter({ hasText: 'track.lrc' }).waitFor({ state: 'attached' })
  await button(page, '歌词').click()
  await button(page, '文件信息').click()
  await page.locator('.file-details').getByText('8 kHz').waitFor()
  await button(page, '文件信息').click()
  await page.keyboard.press('ArrowUp')
  await video.waitFor()
  await button(page, '返回目录').click()
  assert.equal(await search.inputValue(), 'clip')
  assert.equal(reads.filter((url) => url.search === '?archive-index=1').length, 1)
  assert(!reads.some((url) => url.pathname.endsWith('/media.zip') && !url.search))
  assert(!reads.some((url) => url.pathname.endsWith('/other.opus')))
})

test('Store HTTP ranges support large audio seeking and video metadata at the tail', async (t) => {
  const page = await open(t, {}, async (dir) => {
    await storeMovie(join(dir, 'movies.zip'))
    await storeAudio(join(dir, 'music.cbz'))
  })
  const reads = []
  page.on('request', (request) => {
    if (request.url().endsWith('/movie.mov') && request.resourceType() === 'fetch')
      reads.push(request.headers().range)
  })
  await file(page, 'movies.zip').click()
  await page.locator('.package-list').getByText('movie.mov').click()
  await button(page, '文件信息').click()
  const info = page.locator('.file-details')
  await info.getByText('H.264 (avc1)', { exact: true }).waitFor()
  await info.getByText('8 fps', { exact: true }).waitFor()
  assert(reads.some((range) => Number(range?.match(/^bytes=(\d+)/)?.[1]) > mediaSize - 65536))
  assert(reads.every((range) => /^bytes=\d+-\d+$/.test(range)))
  await button(page, '文件信息').click()
  await file(page, 'music.cbz').dblclick()
  await file(page, 'sound.wav').click()
  const audio = await page.locator('.inspector .media-player audio').elementHandle()
  await page.waitForFunction((a) => a.duration > 350 && a.currentTime > 0 && !a.paused, audio)
  await audio.evaluate((a) => { a.currentTime = 351 })
  await page.waitForFunction((a) => !a.seeking && a.currentTime > 351.1 && !a.paused, audio)
  await button(page, '文件信息').click()
  await info.getByText('48 kHz', { exact: true }).waitFor()
  await info.getByText('16 bit', { exact: true }).waitFor()
})

test('file details follow the current audio, video, picture, text and PDF without mixing fields', async (t) => {
  const page = await open(t, {
    'track.opus': silentOpus, 'photo.png': png, 'clip.webm': await readFile(fixturePath('video.webm')),
    'demo.mov': await readFile(fixturePath('media/video.mov')),
    'sample.pdf': await sample('pdf'), 'note.txt': 'one\r\ntwo\r\n',
  })
  const info = page.locator('.file-details')
  const value = (text) => info.getByText(text, { exact: true }).first().waitFor()
  await file(page, 'track.opus').click()
  await button(page, '文件信息').click()
  for (const text of ['Opus', 'Ogg', '48 kHz', '立体声（2 声道）', '声道测试', '3 / 12', '2026']) await value(text)
  await file(page, 'clip.webm').click()
  for (const text of ['VP8', '4 fps', '48 × 32', '3:2']) await value(text)
  assert.doesNotMatch(await info.innerText(), /声道测试|48 kHz/)
  await file(page, 'demo.mov').click()
  for (const text of ['H.264 (avc1)', '8 fps', 'MPEG-4/AAC', '44.1 kHz']) await value(text)
  await file(page, 'photo.png').click()
  await value('PNG')
  await value('分辨率')
  assert.doesNotMatch(await info.innerText(), /视频编码|帧率|声道/)
  await file(page, 'note.txt').click()
  await value('CRLF')
  await value('UTF-8')
  assert.doesNotMatch(await info.innerText(), /分辨率/)
  await file(page, 'sample.pdf').click()
  await value('页数')
  await value('PDF 版本')
  assert.doesNotMatch(await info.innerText(), /换行符|十六进制/)
  assert(await info.evaluate((el) => el.scrollWidth <= el.clientWidth && el.clientHeight <= el.parentElement.clientHeight * 0.51))
})

test('real Office, Photoshop and source previews stay local and untrusted links remain inert', async (t) => {
  const psd = await sample('psd')
  const page = await open(t, {
    'sample.docx': zip({ ...unzipSync(await sample('docx')), 'word/media/photo.PNG': png }),
    'sample.pptx': await sample('pptx'),
    'sample.xlsx': await sample('xlsx'),
    'design.psd': psd, 'other.psd': psd,
    'code.ts': 'const title: string = "<img src=https://invalid.example/>"',
  })
  const zoom = page.locator('.office-tools span')
  let previousZoom
  for (const [name, expected] of [
    ['sample.docx', 'Introduction'],
    ['sample.pptx', 'This is a test for Magika!'],
  ]) {
    await file(page, name).click()
    await page.frameLocator('.office-frame').getByText(expected).first().waitFor()
    assert.equal(await page.locator('.office-frame').getAttribute('sandbox'), 'allow-scripts')
    if (previousZoom) assert.equal(await zoom.innerText(), previousZoom)
    await button(page, '文件信息').click()
    const info = page.locator('.file-details')
    await info.getByText(name.endsWith('.pptx') ? '幻灯片数' : '正文段落').waitFor()
    assert.match(await info.locator('.package-summary').innerText(), /个文件 · 解压后/)
    assert.equal(await info.locator('.file-checks').count(), 0)
    assert(await button(info, '浏览压缩包').isVisible())
    if (name.endsWith('.pptx')) {
      await info.getByText('2 张 · 5.2 KB').waitFor()
      await info.getByText('版式与母版').waitFor()
    } else {
      await info.getByText('图片', { exact: true }).waitFor()
      assert.match(await info.getByText(/^1 张 ·/).innerText(), /^1 张 · [\d.]+ [KM]?B$/)
      await info.getByText('字体', { exact: true }).waitFor()
      await info.getByText('4 个 · 509.0 KB').waitFor()
    }
    await button(page, '文件信息').click()
    const beforeZoom = await zoom.innerText()
    await button(page, '放大文档').click()
    previousZoom = await zoom.innerText()
    assert.notEqual(previousZoom, beforeZoom)
  }
  await file(page, 'sample.xlsx').click()
  await page.getByRole('cell', { name: 'Test3' }).waitFor()
  assert.match(await page.locator('.sheet-view').innerText(), /500/)
  await button(page, '文件信息').click()
  await page.locator('.file-details').getByText('工作表数').waitFor()
  await page.locator('.file-details').getByText('1 张 · 2.4 KB').waitFor()
  assert.equal(await page.locator('.file-checks').count(), 0)
  await file(page, 'design.psd').click()
  await page.locator('.psd-view canvas[width="1080"]').waitFor()
  const before = await page.locator('.psd-view').boundingBox()
  await page.locator('.preview-heading .layer-list summary').click()
  assert.equal(await page.locator('.layer-list li').count(), 3)
  assert.deepEqual(await page.locator('.psd-view').boundingBox(), before)
  await page.locator('.file-details').getByText('图层数').waitFor()
  assert.equal(await page.locator('.package-summary').count(), 0)
  await button(page, '文件信息').click()
  await button(page, '原始尺寸').click()
  await file(page, 'code.ts').click()
  await page.locator('.source-code .hljs-keyword').first().waitFor()
  assert.match(await fontFamily(page.locator('.source-code')), /\bmonospace$/)
  assert.equal(await page.locator('.source-code img').count(), 0)
  await file(page, 'other.psd').click()
  await page.locator('.psd-view canvas[width="1080"][data-fit=false]').waitFor()
  await file(page, 'sample.docx').click()
  assert.equal(await zoom.innerText(), previousZoom)
})

test('large sheets leave room for the file name and keep row and column navigation accessible', async (t) => {
  const { utils, write } = createRequire(new URL('../../apps/web/package.json', import.meta.url))('xlsx')
  const book = utils.book_new()
  const rows = Array.from({ length: 150 }, (_, i) =>
    Array.from({ length: 36 }, (_, j) => 'R' + (i + 1) + 'C' + (j + 1)))
  utils.book_append_sheet(book, utils.aoa_to_sheet(rows), '这是一份工作表名称很长的测试表格')
  const data = write(book, { bookType: 'xlsx', type: 'buffer' })
  const page = await open(t, { 'first.xlsx': data, 'second.xlsx': data })
  await file(page, 'first.xlsx').dblclick()
  const header = page.locator('.preview-heading')
  const tools = header.locator('.sheet-tools')
  await page.getByRole('cell', { name: 'R1C1', exact: true }).waitFor()
  await button(header, '下一个').waitFor()
  for (const width of [1280, 1000, 860, 680, 390, 268]) {
    await page.setViewportSize({ width, height: 720 })
    const box = await header.boundingBox()
    assert(width >= 860 ? box.height === 40 : box.height <= 80)
    assert((await header.locator('h2').boundingBox()).width > 40)
    for (const row of [header, tools])
      assert(await row.evaluate((el) => el.scrollWidth <= el.clientWidth))
    const sheet = await page.locator('.sheet-view').boundingBox()
    assert.equal(sheet.y + sheet.height, 720)
  }
  const sheetName = tools.getByLabel('工作表', { exact: true })
  await sheetName.click()
  const option = sheetName.locator('option:checked')
  await option.waitFor()
  const bounds = await option.boundingBox()
  assert(bounds.width > (await sheetName.boundingBox()).width)
  assert(bounds.x >= 0 && bounds.x + bounds.width <= page.viewportSize().width)
  assert(await option.evaluate((el) => el.scrollWidth <= el.clientWidth))
  await page.keyboard.press('Escape')
  await button(tools, '下一组行').click()
  await page.getByRole('cell', { name: 'R81C1', exact: true }).waitFor()
  await button(tools, '后 32 列').click()
  await page.getByRole('cell', { name: 'R81C33', exact: true }).waitFor()
  await button(header, '下一个').click()
  await header.getByText('second.xlsx', { exact: true }).waitFor()
  await page.getByRole('cell', { name: 'R1C1', exact: true }).waitFor()
})

test('workbook package details survive sheet changes and stay absent for binary XLS', async (t) => {
  const { utils, write } = createRequire(new URL('../../apps/web/package.json', import.meta.url))('xlsx')
  const book = utils.book_new()
  for (const name of ['First', 'Second'])
    utils.book_append_sheet(book, utils.aoa_to_sheet([[name]]), name)
  const files = Object.fromEntries(['xlsx', 'xlsb', 'ods', 'xls'].map((bookType) =>
    ['book.' + bookType, write(book, { bookType, type: 'buffer' })]))
  const page = await open(t, files)
  const info = page.locator('.file-details')
  for (const name of Object.keys(files)) {
    await file(page, name).click()
    await page.getByRole('cell', { name: 'First' }).waitFor()
    if (name === 'book.xlsx') await button(page, '文件信息').click()
    const summary = info.locator('.package-summary')
    if (name === 'book.xls') {
      assert.equal(await summary.count(), 0)
      assert.equal(await button(info, '浏览压缩包').count(), 0)
      continue
    }
    const before = await summary.innerText()
    assert.match(before, /个文件 · 解压后/)
    await page.getByLabel('工作表', { exact: true }).selectOption('1')
    await page.getByRole('cell', { name: 'Second' }).waitFor()
    await info.getByText('Second', { exact: true }).waitFor()
    assert.equal(await summary.innerText(), before)
    await button(info, '浏览压缩包').click()
    await page.locator('.package-list').getByText(name.endsWith('ods') ? 'content.xml' : 'xl', { exact: true }).waitFor()
    await button(page, '返回预览').click()
    await page.getByRole('cell', { name: 'Second' }).waitFor()
    await button(page, '文件信息').click()
  }
})

test('DOCX opens its existing ZIP tree, extracts media and returns to the same Word frame', async (t) => {
  const page = await open(t, {
    'photos.docx': zip({ ...unzipSync(await sample('docx')), 'word/media/photo.png': png }),
    'slides.pptx': await sample('pptx'),
    'other.txt': 'Other file',
  })
  const reads = []
  page.on('request', (req) => {
    if (req.url().includes('photos.docx')) reads.push(req.url())
  })
  await file(page, 'photos.docx').click()
  const preview = page.locator('.preview-content')
  const frame = preview.locator('.office-frame')
  await page.frameLocator('.office-frame').getByText('Introduction').first().waitFor()
  await button(preview, '放大文档').click()
  const zoom = await preview.locator('.media-tools span').innerText()
  const handle = await frame.elementHandle()
  const before = reads.length
  await button(preview, '文件信息').click()
  await button(preview, '浏览压缩包').click()
  const list = preview.locator('.package-list')
  await list.getByText('word', { exact: true }).click()
  assert.equal(await preview.locator('.preview-heading .office-tools').count(), 0)
  assert.equal(await preview.locator('.preview-heading .package-tools').count(), 1)
  assert(await frame.isHidden())
  await list.getByText('document.xml').click()
  await preview.locator('.text-preview pre').filter({ hasText: 'w:document' }).waitFor()
  await button(preview, '返回目录').click()
  await list.getByText('media', { exact: true }).click()
  await list.getByText('photo.png').click()
  await preview.locator('.image-frame img[alt="photo.png"]').waitFor()
  const download = page.waitForEvent('download')
  await button(preview, '提取文件').click()
  const image = await download
  assert.equal(image.suggestedFilename(), 'photo.png')
  assert.deepEqual(await readFile(await image.path()), png)
  await button(preview, '返回预览').click()
  await frame.waitFor()
  assert(await handle.evaluate((iframe) => iframe.isConnected))
  assert.equal(await preview.locator('.media-tools span').innerText(), zoom)
  assert.equal(await preview.locator('.package-view').count(), 0)
  await button(preview, '文件信息').click()
  await button(preview, '浏览压缩包').click()
  await list.getByText('word', { exact: true }).waitFor()
  assert.equal(reads.length, before)
  await file(page, 'other.txt').click()
  await preview.getByText('Other file').waitFor()
  assert.equal(await button(preview, '返回预览').count(), 0)
  assert.equal(await preview.locator('.package-view, .office-frame').count(), 0)
  await file(page, 'slides.pptx').click()
  await list.getByText('ppt', { exact: true }).waitFor()
  await button(preview, '返回预览').click()
  await frame.waitFor()
  await file(page, 'photos.docx').click()
  await page.frameLocator('.office-frame').getByText('Introduction').first().waitFor()
  assert.equal(await preview.locator('.package-view').count(), 0)
})

function readingBook(sections, resources = {}, metadata = '') {
  const items = Object.keys(resources).map((name, i) => '<item id="i' + i + '" href="' + name + '"/>')
  const refs = sections.map((section, i) => {
    items.push('<item id="s' + i + '" href="' + i + '.xhtml"/>')
    return '<itemref idref="s' + i + '" properties="' + (section.properties ?? '') + '"/>'
  })
  return zip({
    'META-INF/container.xml': '<container><rootfile full-path="book.opf"/></container>',
    'book.opf': '<package><metadata>' + metadata + '</metadata><manifest>' + items.join('') +
      '</manifest><spine>' + refs.join('') + '</spine></package>',
    ...resources,
    ...Object.fromEntries(sections.map(({ body }, i) => [i + '.xhtml', '<html><body>' + body + '</body></html>'])),
  })
}

async function mockSpeech(page) {
  await page.evaluate(() => {
    const synth = new EventTarget()
    Object.defineProperty(window, 'speechSynthesis', { value: synth })
    window.SpeechSynthesisUtterance = class {
      constructor(text) { this.text = text }
    }
    synth.voices = []
    synth.spoken = []
    synth.getVoices = () => synth.voices
    synth.speak = (utterance) => synth.spoken.push(utterance)
    synth.cancel = () => {}
  })
  return (notify = true) => page.evaluate((notify) => {
    speechSynthesis.voices = [
      { voiceURI: 'online', name: '在线', lang: 'zh-CN', localService: false },
      { voiceURI: 'english', name: 'Alex', lang: 'en-US', localService: true },
      { voiceURI: 'chinese', name: '小明', lang: 'zh-CN', localService: true },
    ]
    if (notify) speechSynthesis.dispatchEvent(new Event('voiceschanged'))
  }, notify)
}

test('viewer catalog shows every file viewer, supports search and preserves the focused card on return', async (t) => {
  const page = await open(t, { 'a.txt': 'text' })
  await button(page, '设置').click()
  const panel = page.getByRole('dialog', { name: '设置', exact: true })
  const overview = button(panel, '预览器')
  assert.equal(await overview.locator('.viewer-count').innerText(), '11')
  await overview.click()
  const files = panel.locator('section').filter({ hasText: '11 个文件预览器' })
  const names = ['图片', '视频', '音频', 'PDF', 'EPUB', 'Word 和 PowerPoint', '电子表格', 'PSD',
    '文本和代码', 'Markdown', '压缩包和漫画']
  assert.deepEqual(await files.locator('strong').allInnerTexts(), names)
  assert.deepEqual(await panel.locator('section').filter({ hasText: '相关设置' }).locator('strong').allInnerTexts(),
    ['媒体流', '其他文件'])
  await page.setViewportSize({ width: 380, height: 650 })
  for (const name of [...names, '媒体流', '其他文件']) {
    const card = button(panel, name)
    await card.click()
    await panel.getByRole('heading', { name, exact: true }).waitFor()
    assert(await panel.locator('.pref-row').count() > 0)
    assert(await panel.evaluate((el) => el.scrollWidth <= el.clientWidth))
    await button(panel, '恢复本页默认值').click()
    assert.equal(await button(panel, '保存设置').count(), 0)
    await button(panel, '返回预览器列表').click()
    assert(await card.evaluate((el) => el === document.activeElement))
  }
  await page.keyboard.press('Control+f')
  await page.keyboard.type('DOCX')
  await button(panel, '查看Word 和 PowerPoint设置').first().click()
  await panel.getByLabel('Office 文档缩放').waitFor()
  await panel.getByLabel('查找设置').fill('EPUB 字号')
  await button(panel, '查看EPUB设置').click()
  await panel.getByLabel('EPUB 行距').waitFor()
})

test('EPUB settings apply in place and reset separately from PDF and file progress', async (t) => {
  const book = readingBook([{ body: '<p>第一章</p>' }, { body: '<p>第二章</p>' }])
  const page = await open(t, { 'a.epub': book, 'b.epub': book })
  const load = await mockSpeech(page)
  await page.evaluate(() => {
    localStorage.setItem('view.reader.v1', JSON.stringify({ size: 20, theme: 'paper' }))
    localStorage.setItem('view.reading.v1', JSON.stringify([{ id: 'other-file', value: 36 }]))
  })
  const settings = page.getByRole('dialog', { name: '设置', exact: true })
  const openSettings = () => button(page, '设置').click()
  const save = () => button(settings, '保存设置').click()
  const chapter = page.getByLabel('章节目录')
  const layout = page.getByLabel('页面布局', { exact: true })
  const reader = page.locator('.reader-page')
  const size = settings.getByLabel('EPUB 字号')
  const fit = settings.getByLabel('PDF 缩放方式')
  const voice = settings.getByLabel('EPUB 朗读语音')
  await file(page, 'a.epub').click()
  await chapter.selectOption('1')
  await reader.getByText('第二章').waitFor()
  await openSettings()
  await openViewerSettings(page, 'EPUB')
  assert.equal(await size.inputValue(), '20')
  const closedVoice = voice.locator('selectedcontent')
  assert.equal(await closedVoice.textContent(), '正在加载…')
  await load()
  await voice.locator('option[value=english]').waitFor({ state: 'attached' })
  assert.equal(await closedVoice.textContent(), '自动选择')
  await size.fill('23')
  await settings.getByLabel('EPUB 页面布局').selectOption('single')
  await voice.selectOption('english')
  assert.match(await closedVoice.textContent(), /Alex/)
  await openViewerSettings(page, 'PDF')
  await fit.selectOption('page')
  await save()
  assert.equal(await layout.inputValue(), 'single')
  assert.equal(await reader.evaluate((el) => el.style.fontSize), '23px')
  assert.equal(await chapter.inputValue(), '1')
  await file(page, 'b.epub').click()
  await reader.getByText('第一章').waitFor()
  assert.equal(await layout.inputValue(), 'single')
  await button(page, '阅读设置').click()
  assert.equal(await page.getByLabel('朗读语音', { exact: true }).inputValue(), 'english')
  await openSettings()
  await button(settings, '预览器').click()
  for (const name of ['PDF', 'EPUB']) assert.match(await button(settings, name).innerText(), /已自定义/)
  await button(settings, 'EPUB').click()
  await button(settings, '恢复本页默认值').click()
  assert.equal(await size.inputValue(), '18')
  assert.equal(await voice.inputValue(), '')
  assert.equal(await closedVoice.textContent(), '自动选择')
  await button(settings, '取消').click()
  assert.equal(await layout.inputValue(), 'single')
  await openSettings()
  await openViewerSettings(page, 'EPUB')
  assert.equal(await size.inputValue(), '23')
  await button(settings, '恢复本页默认值').click()
  await save()
  assert.equal(await layout.inputValue(), 'scroll')
  assert.equal(await reader.evaluate((el) => el.style.fontSize), '18px')
  await file(page, 'a.epub').click()
  await reader.getByText('第二章').waitFor()
  assert.equal(await chapter.inputValue(), '1')
  await openSettings()
  await button(settings, '预览器').click()
  assert.doesNotMatch(await button(settings, 'EPUB').innerText(), /已自定义/)
  await button(settings, 'PDF').click()
  assert.equal(await fit.inputValue(), 'page')
  await button(settings, '恢复全部默认值').click()
  await button(page.getByRole('dialog', { name: '恢复全部默认值' }), '恢复默认值').click()
  await save()
  await openSettings()
  await openViewerSettings(page, 'PDF')
  assert.equal(await fit.inputValue(), 'auto')
  assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem('view.reading.v1'))
    .find((r) => r.id === 'other-file').value), 36)
})

test('EPUB waits for local voices on the first click and remembers the chosen voice across books', async (t) => {
  const page = await open(t, {
    'a.epub': readingBook([{ body: '<p>第一句。第二句。</p>' }]),
    'b.epub': readingBook([{ body: '<p>另一本书。</p>' }]),
  })
  const loadVoices = await mockSpeech(page)
  const voice = page.getByLabel('朗读语音', { exact: true })
  await file(page, 'a.epub').click()
  await button(page, '朗读本章').click()
  assert.equal(await page.locator('.reader [role=alert]').count(), 0)
  await loadVoices()
  await page.waitForFunction(() => speechSynthesis.spoken.length === 1)
  assert.equal(await page.evaluate(() => speechSynthesis.spoken[0].voice.voiceURI), 'chinese')
  await button(page, '阅读设置').click()
  assert.equal(await voice.inputValue(), '')
  const choices = await voice.locator('option').evaluateAll((options) => options.map((o) => o.value))
  assert.deepEqual(choices.sort(), ['', 'chinese', 'english'])
  await voice.selectOption('english')
  await page.evaluate(() => speechSynthesis.spoken[0].onend())
  assert.deepEqual(await page.evaluate(() => speechSynthesis.spoken.map((u) => [u.text, u.voice.voiceURI])),
    [['第一句。', 'chinese'], ['第二句。', 'english']])
  await button(page, '停止朗读').click()
  await file(page, 'b.epub').click()
  await page.locator('.reader-page').getByText('另一本书。').waitFor()
  await button(page, '阅读设置').click()
  assert.equal(await voice.inputValue(), 'english')
  await button(page, '朗读本章').click()
  await page.waitForFunction(() => speechSynthesis.spoken.length === 3)
  assert.equal(await page.evaluate(() => speechSynthesis.spoken[2].voice.voiceURI), 'english')
})

test('EPUB times out without local voices and retries even without a voiceschanged event', async (t) => {
  const page = await open(t, { 'a.epub': readingBook([{ body: '<p>正文</p>' }]) })
  const loadVoices = await mockSpeech(page)
  await file(page, 'a.epub').click()
  await page.locator('.reader-page').getByText('正文').waitFor()
  await page.clock.install()
  await button(page, '阅读设置').click()
  const voiceLabel = page.getByLabel('朗读语音', { exact: true }).locator('selectedcontent')
  assert.equal(await voiceLabel.textContent(), '正在加载…')
  await button(page, '朗读本章').click()
  await page.clock.runFor(5000)
  const alert = page.locator('.reader [role=alert]')
  assert.match(await alert.innerText(), /未找到本机朗读语音/)
  assert.equal(await voiceLabel.textContent(), '暂无本机语音')
  await button(page, '朗读本章').click()
  await loadVoices(false)
  await page.clock.runFor(500)
  await page.waitForFunction(() => speechSynthesis.spoken.length === 1)
  assert.equal(await alert.count(), 0)
  assert.equal(await voiceLabel.textContent(), '自动选择')
})

test('EPUB discards pending speech when changing chapters before voices arrive', async (t) => {
  const book = readingBook([{ body: '<p>第一章</p>' }, { body: '<p>第二章</p>' }])
  const page = await open(t, { 'a.epub': book })
  const loadVoices = await mockSpeech(page)
  await file(page, 'a.epub').click()
  await button(page, '朗读本章').click()
  await button(page, '下一章').click()
  await page.locator('.reader-page').getByText('第二章').waitFor()
  await loadVoices()
  await button(page, '朗读本章').click()
  await page.waitForFunction(() => speechSynthesis.spoken.length > 0)
  assert.deepEqual(await page.evaluate(() => speechSynthesis.spoken.map((u) => u.text)), ['第二章'])
})

test('EPUB keeps file and page controls above the text in wide and narrow previews', async (t) => {
  const book = readingBook([{ body: '<p>正文</p>'.repeat(300) }, { body: '<p>第二章</p>' }])
  const page = await open(t, { 'a.epub': book, 'b.epub': book })
  await file(page, 'a.epub').click()
  const header = page.locator('.preview-heading')
  const tools = page.locator('.reader-tools')
  const layout = tools.getByLabel('页面布局', { exact: true })
  const pagination = tools.locator('.reader-pagination')
  await layout.waitFor()
  assert.equal(await page.locator('.preview-footer, .reader-pagination').count(), 0)
  await button(header, '下一个').click()
  await header.getByText('b.epub', { exact: true }).waitFor()
  await button(header, '上一个').click()
  await header.getByText('a.epub', { exact: true }).waitFor()
  await layout.selectOption('double')
  await pagination.waitFor()
  await button(page, '放大预览').click()
  await header.getByText('文件 1 / 2', { exact: true }).waitFor()
  await pagination.filter({ hasText: '本章第 1–2' }).waitFor()
  for (const width of [1280, 541, 401, 390, 268]) {
    await page.setViewportSize({ width, height: 800 })
    assert.equal(await page.locator('.preview-footer').count(), 0)
    for (const row of [header, tools]) {
      assert(await row.evaluate((el) => el.scrollWidth <= el.clientWidth && el.clientHeight < 50))
    }
    const reader = await page.locator('.reader-page').boundingBox()
    const frame = await page.locator('.preview-content').boundingBox()
    assert(Math.abs(reader.y + reader.height - frame.y - frame.height) < 1)
  }
  await button(tools, '下一页').click()
  await pagination.filter({ hasText: '本章第 2 /' }).waitFor()
  await tools.getByLabel('章节目录').selectOption('1')
  await page.locator('.reader-page').getByText('第二章').waitFor()
  await layout.selectOption('scroll')
  assert.equal(await page.locator('.reader-pagination, .preview-footer').count(), 0)
})

test('EPUB navigation arrows stay put for one-, two- and three-digit counters', async (t) => {
  const sections = Array.from({ length: 101 }, (_, i) => ({
    body: '<p>正文</p>'.repeat(i === 9 ? 250 : i === 99 ? 2500 : 1),
  }))
  const page = await open(t, { 'numbers.epub': readingBook(sections) })
  await file(page, 'numbers.epub').dblclick()
  await page.getByLabel('页面布局', { exact: true }).selectOption('single')
  const caption = page.locator('.reader-pagination')
  const positions = () => page.locator('.reader-chapters button, .reader-pagination button')
    .evaluateAll((buttons) => buttons.map((el) => el.getBoundingClientRect().left))
  await caption.filter({ hasText: '本章第 1 / 1 页' }).waitFor()
  const initial = await positions()
  // Turn back from the following chapter to land on the last page directly.
  for (const [chapter, lastPage] of [[10, /本章第 (\d{2}) \/ \1 页/], [100, /本章第 (\d{3}) \/ \1 页/]]) {
    await page.getByLabel('章节目录').selectOption(String(chapter))
    await button(page, '上一页').click()
    await caption.filter({ hasText: lastPage }).waitFor()
    assert.deepEqual(await positions(), initial)
  }
})

test('sound page turns advance paged EPUB text and stop in scroll mode', async (t) => {
  const story = readingBook([{ body: '<p>' + '山间的小路蜿蜒向前。'.repeat(800) + '</p>' }])
  const page = await open(t, { 'story.epub': story })
  await page.evaluate(mockMicrophone)
  await file(page, 'story.epub').dblclick()
  const layout = page.getByLabel('页面布局', { exact: true })
  await layout.selectOption('single')
  const caption = page.locator('.reader-pagination')
  await caption.filter({ hasText: '本章第 1 /' }).waitFor()
  await turnBySound(page)
  await caption.filter({ hasText: '本章第 2 /' }).waitFor()
  await layout.selectOption('scroll')
  await page.waitForFunction(() => window.track.readyState === 'ended')
  assert.equal(await button(page, '语音翻页').count(), 0)
})

test('EPUB shares layout and typography but keeps reading positions separate', async (t) => {
  const paragraph = Array.from({ length: 1300 }, (_, i) => '第' + i + '句，沿着河岸一直走到石桥。').join('')
  const book = readingBook([{ body: '<p>' + paragraph + '</p>' }, { body: 'End' }])
  const page = await open(t, { 'story.epub': book, 'manual.epub': book })
  await file(page, 'story.epub').dblclick()
  const layout = page.getByLabel('页面布局', { exact: true })
  const reader = page.locator('.reader-page')
  const caption = page.locator('.reader-pagination span')
  const expectPage = (first) => caption.filter({ hasText: '本章第 ' + first }).waitFor()
  await layout.selectOption('double')
  await expectPage('1–2')
  // Expanding initially focuses the close button, not the article.
  await button(page, '关闭预览栏').focus()
  await page.keyboard.press('ArrowRight')
  await expectPage('3–4')
  await reader.focus()
  await page.keyboard.press('PageDown')
  await expectPage('5–6')
  // The entire paragraph is present in the DOM. Check the actual character
  // rectangles against the clipped reader, including after a fresh mount.
  function visibleOffset(offset) {
    const article = document.querySelector('.reader-page article')
    const text = article?.querySelector('p')?.firstChild
    if (!text) return false
    const rect = article.parentElement.getBoundingClientRect()
    const window = document.querySelector('.reader-page').getBoundingClientRect()
    const range = document.createRange()
    const bounds = (i) => {
      range.setStart(text, i)
      range.setEnd(text, i + 1)
      return range.getBoundingClientRect()
    }
    if (offset == null) {
      let low = 0
      let high = text.length
      while (low < high) {
        const middle = (low + high) >> 1
        if (bounds(middle).right < rect.left) low = middle + 1
        else high = middle
      }
      return low
    }
    const box = bounds(offset)
    return box.left >= rect.left - 1 && box.right <= rect.right + 1 &&
      box.top >= window.top && box.bottom <= window.bottom
  }
  const offset = await page.evaluate(visibleOffset)
  assert(offset > 500)
  await button(page, '阅读设置').click()
  for (let i = 0; i < 6; i++) await button(page, '增大字号').click()
  await page.waitForFunction(visibleOffset, offset)
  await layout.selectOption('single')
  await page.waitForFunction(visibleOffset, offset)
  await layout.selectOption('scroll')
  await page.waitForFunction(visibleOffset, offset)
  await layout.selectOption('double')
  await page.keyboard.press('Escape')
  await page.waitForFunction(visibleOffset, offset)
  await file(page, 'manual.epub').click()
  await page.locator('.reader article').waitFor()
  assert.equal(await layout.inputValue(), 'double')
  await caption.filter({ hasText: /本章第 1[– ]/ }).waitFor()
  assert.equal(await reader.evaluate((node) => getComputedStyle(node).fontSize), '24px')
  await layout.selectOption('single')
  await file(page, 'story.epub').click()
  await page.waitForFunction(visibleOffset, offset)
  assert.equal(await layout.inputValue(), 'single')
  await button(page, '预览全屏').click()
  await page.waitForFunction(visibleOffset, offset)
  await button(page, '退出预览全屏').click()
  await file(page, 'manual.epub').click()
  await page.locator('.reader article').waitFor()
  assert.equal(await layout.inputValue(), 'single')
  await layout.selectOption('scroll')
  await file(page, 'story.epub').click()
  await page.waitForFunction(visibleOffset, offset)
  assert.equal(await layout.inputValue(), 'scroll')
  assert(await page.evaluate(() => JSON.parse(localStorage.getItem('view.reading.v1'))
    .every((item) => !('layout' in item) && !('flow' in item))))
})

test('EPUB pages cover every character once, and old scroll progress and fragment links still work', async (t) => {
  const paragraph = '一二三四五六七八九十'.repeat(1055)
  const book = readingBook([
    { body: '<a href="1.xhtml#end">前往末段</a>' },
    { body: '<p id="start">' + paragraph + '</p><h2 id="end">真正的末段</h2><a href="#start">开头</a>' },
  ])
  const page = await open(t, { 'legacy.epub': book, 'other.txt': 'Other' })
  await file(page, 'legacy.epub').click()
  const layout = page.getByLabel('页面布局', { exact: true })
  await layout.selectOption('single')
  await layout.selectOption('scroll')
  await file(page, 'other.txt').click()
  await page.getByText('Other', { exact: true }).waitFor()
  await page.evaluate(() => {
    const [{ id }] = JSON.parse(localStorage.getItem('view.reading.v1'))
    localStorage.setItem('view.reading.v1', JSON.stringify([{ id, value: 1.5 }]))
  })
  await file(page, 'legacy.epub').dblclick()
  const reader = page.locator('.reader-page')
  await page.waitForFunction(() => {
    const el = document.querySelector('.reader-page')
    return el && Math.abs(el.scrollTop / (el.scrollHeight - el.clientHeight) - 0.5) < 0.02
  })
  assert.equal(await layout.inputValue(), 'scroll')
  await layout.selectOption('double')
  await button(page, '上一章').click()
  await page.getByRole('link', { name: '前往末段' }).click()
  const heading = reader.locator('h2')
  await heading.waitFor()
  await page.waitForFunction(() => {
    const box = document.querySelector('.reader-page h2').getBoundingClientRect()
    return box.left >= 0 && box.right <= innerWidth && box.bottom <= innerHeight
  })
  for (const mode of ['single', 'double']) {
    await layout.selectOption(mode)
    await button(page, '上一章').click()
    await page.getByRole('link', { name: '前往末段' }).waitFor()
    await button(page, '下一章').click()
    await heading.waitFor()
    await page.locator('.reader-pagination').filter({ hasText: '本章第 1' }).waitFor()
    const ranges = await reader.evaluate(async (el) => {
      const text = el.querySelector('p').firstChild
      const viewport = el.querySelector('.reader-viewport')
      const range = document.createRange()
      const frame = () => new Promise((resolve) => requestAnimationFrame(resolve))
      await frame()
      await frame()
      const boundary = (x) => {
        let start = 0, end = text.length
        while (start < end) {
          const mid = (start + end) >> 1
          range.setStart(text, mid)
          range.setEnd(text, mid + 1)
          if (range.getBoundingClientRect().left < x - 1) start = mid + 1
          else end = mid
        }
        return start
      }
      const result = []
      const next = document.querySelector('.reader-pagination button[aria-label="下一页"]')
      for (let i = 0; i < 80; i++) {
        const box = viewport.getBoundingClientRect()
        result.push([boundary(box.left), boundary(box.right)])
        if (next.disabled) break
        next.click()
        await frame()
      }
      return result
    })
    assert(ranges.length > 2 && ranges.length < 80)
    assert.equal(ranges[0][0], 0)
    for (let i = 1; i < ranges.length; i++) assert.equal(ranges[i][0], ranges[i - 1][1])
    assert.equal(ranges.at(-1)[1], paragraph.length)
    await page.getByRole('link', { name: '开头' }).click()
    await page.locator('.reader-pagination').filter({ hasText: /本章第 1[– ]/ }).waitFor()
  }
})

test('EPUB turns an odd chapter in both directions without repeating the penultimate page', async (t) => {
  const tall = await sharp({ create: { width: 100, height: 1600, channels: 3, background: 'teal' } }).png().toBuffer()
  const body = Array.from({ length: 5 }, (_, i) => '<img alt="Sheet' + (i + 1) + '" src="tall.png"/>').join('')
  const page = await open(t, { 'odd.epub': readingBook([
    { body }, { body: '<p>Next chapter</p><a href="0.xhtml">Back</a>' },
  ], { 'tall.png': tall }) })
  await file(page, 'odd.epub').dblclick()
  await page.getByLabel('页面布局', { exact: true }).selectOption('double')
  async function visible(...sheets) {
    await page.waitForFunction((expected) => {
      const frame = document.querySelector('.reader-viewport')?.getBoundingClientRect()
      if (!frame) return false
      const images = [...document.querySelectorAll('.reader-page img')].filter((img) => {
        const rect = img.getBoundingClientRect()
        return rect.left >= frame.left - 1 && rect.right <= frame.right + 1 &&
          rect.top >= frame.top - 1 && rect.bottom <= frame.bottom + 1
      })
      return images.length === expected.length && images.every((img, i) => img.alt === 'Sheet' + expected[i])
    }, sheets)
  }
  const next = button(page, '下一页')
  const previous = button(page, '上一页')
  await visible(1, 2)
  const start = (await previous.boundingBox()).x
  await next.click()
  await visible(3, 4)
  await next.click()
  await visible(5)
  assert.equal((await previous.boundingBox()).x, start)
  await next.click()
  await page.getByText('Next chapter').waitFor()
  assert(await next.isDisabled())
  await previous.click()
  await visible(5)
  await previous.click()
  await visible(3, 4)
  await button(page, '下一章').click()
  await page.getByRole('link', { name: 'Back' }).click()
  await visible(1, 2)
})

test('EPUB text columns use the saved gap immediately and across books without losing the current spread', async (t) => {
  const book = readingBook([{ body: '<p>' + '沿着河岸一直走到石桥。'.repeat(1500) + '</p>' }])
  const page = await open(t, { 'first.epub': book, 'next.epub': book })
  await page.setViewportSize({ width: 2048, height: 760 })
  const expectColumns = (gap, range) => page.waitForFunction(({ gap, range }) => {
    const article = document.querySelector('.reader-viewport article')
    const pages = document.querySelector('.reader-pagination [data-range]')
    return article && pages?.textContent === range && getComputedStyle(article).columnCount === '2' &&
      getComputedStyle(article).columnGap === gap + 'px'
  }, { gap, range })
  await file(page, 'first.epub').click()
  await page.getByLabel('页面布局', { exact: true }).selectOption('double')
  await expectColumns(0, '1–2')
  await button(page, '下一页').click()
  await expectColumns(0, '3–4')
  await button(page, '设置').click()
  await openViewerSettings(page, 'EPUB')
  await page.getByLabel('EPUB 双页面间距').fill('32')
  await button(page, '保存设置').click()
  await expectColumns(32, '3–4')
  await file(page, 'next.epub').click()
  await expectColumns(32, '1–2')
  await file(page, 'first.epub').click()
  await expectColumns(32, '3–4')
})

test('EPUB spreads re-pair and crop in place, then reset independently of pictures, comics and PDF', async (t) => {
  const image = await borderedPage()
  const sections = Array.from({ length: 5 }, (_, i) => ({ body: '<img src="page.png" alt="图' + (i + 1) + '"/>' }))
  const book = (n) => readingBook(sections.slice(0, n), { 'page.png': image },
    '<meta property="rendition:layout">pre-paginated</meta>')
  const page = await open(t, { 'art.epub': book(5), 'pair.epub': book(2) })
  await page.setViewportSize({ width: 2160, height: 760 })
  const settings = page.getByRole('dialog', { name: '设置', exact: true })
  const cover = settings.getByRole('switch', { name: 'EPUB 封面独立显示' })
  const crop = settings.getByRole('switch', { name: 'EPUB 自动裁剪白边' })
  const gap = (name) => settings.getByLabel(name + ' 双页面间距')
  const others = [['图片', '图片', '6'], ['压缩包和漫画', '漫画', '12'], ['PDF', 'PDF', '18']]
  // Measure the visible boxes, not the natural sizes of the clipped images.
  const spread = (pages, gap = 0, aspect = 2 / 3) => page.waitForFunction(({ pages, gap, aspect }) => {
    const images = [...document.querySelectorAll('.picture-spread img')]
    if (images.length !== pages.length || !images.every((img, i) => img.alt === '图' + pages[i])) return false
    const boxes = [...document.querySelectorAll('.picture-spread > *')].map((el) => el.getBoundingClientRect())
    return boxes.length === pages.length && boxes.every((r) => Math.abs(r.width / r.height - aspect) < 0.015) &&
      (boxes.length === 1 || Math.abs(boxes[1].left - boxes[0].right - gap) < 0.1)
  }, { pages, gap, aspect })
  await file(page, 'art.epub').click()
  await page.getByLabel('页面布局', { exact: true }).selectOption('double')
  await spread([1])
  await button(page, '下一页').click()
  await spread([2, 3])
  await button(page, '设置').click()
  for (const [viewer, label, value] of others) {
    await openViewerSettings(page, viewer)
    assert.equal(await gap(label).inputValue(), '0')
    await gap(label).fill(value)
  }
  await openViewerSettings(page, 'EPUB')
  assert.equal(await gap('EPUB').inputValue(), '0')
  assert.equal(await cover.getAttribute('aria-checked'), 'true')
  assert.equal(await crop.getAttribute('aria-checked'), 'false')
  await gap('EPUB').fill('24')
  await cover.click()
  await crop.click()
  await button(settings, '保存设置').click()
  await spread([1, 2], 24, 0.6)
  assert.equal(await page.getByLabel('章节目录').inputValue(), '1')
  await button(page, '下一页').click()
  await spread([3, 4], 24, 0.6)
  await button(page, '下一页').click()
  await page.locator('.picture-spread img[alt="图5"]').waitFor()
  await page.locator('.reader-pagination button[aria-label="下一页"]:disabled').waitFor()
  assert.equal(await page.locator('.picture-spread img').count(), 1)
  await button(page, '上一页').click()
  await spread([3, 4], 24, 0.6)
  await button(page, '设置').click()
  await openViewerSettings(page, 'EPUB')
  assert.equal(await gap('EPUB').inputValue(), '24')
  assert.equal(await cover.getAttribute('aria-checked'), 'false')
  assert.equal(await crop.getAttribute('aria-checked'), 'true')
  await button(settings, '恢复本页默认值').click()
  await button(settings, '保存设置').click()
  await spread([4, 5])
  assert.equal(await page.getByLabel('章节目录').inputValue(), '3')
  await button(page, '设置').click()
  for (const [viewer, label, value] of others) {
    await openViewerSettings(page, viewer)
    assert.equal(await gap(label).inputValue(), value)
  }
  await button(settings, '返回浏览').click()
  // A two-page volume still opens as a pair with the standalone cover default.
  await file(page, 'pair.epub').click()
  await spread([1, 2])
  await file(page, 'art.epub').click()
  await spread([4, 5])
})

test('EPUB pairs fixed picture pages, honors reflow overrides and leaves complex pages readable', async (t) => {
  const img = await sharp({ create: { width: 400, height: 600, channels: 3, background: 'orange' } }).png().toBuffer()
  const pages = Array.from({ length: 3 }, (_, i) => ({ body: '<img src="page.png" alt="图' + i + '"/>' }))
  // Author-specified sides override the default standalone cover.
  pages[0].properties = 'page-spread-left'
  pages[1].properties = 'page-spread-right'
  const book = readingBook([
    ...pages,
    { body: '<img src="page.png"/><span style="position:absolute">文字层</span>' },
    { body: '<img src="page.png"/>', properties: 'rendition:layout-reflowable' },
  ], { 'page.png': img }, '<meta property="rendition:layout">pre-paginated</meta>')
  const page = await open(t, { 'art.epub': book })
  await file(page, 'art.epub').dblclick()
  const pictures = page.locator('.picture-spread img')
  await pictures.first().waitFor()
  const layout = page.getByLabel('页面布局', { exact: true })
  await layout.selectOption('double')
  await pictures.nth(1).waitFor()
  const box = await pictures.first().boundingBox()
  assert(Math.abs(box.width / box.height - 2 / 3) < 0.01)
  await page.getByLabel('章节目录').selectOption('1')
  await layout.selectOption('single')
  await page.locator('.picture-spread img[alt="图1"]:only-child').waitFor()
  await layout.selectOption('double')
  await pictures.nth(1).waitFor()
  await page.setViewportSize({ width: 390, height: 780 })
  await page.locator('.picture-spread img[alt="图1"]:only-child').waitFor()
  assert.equal(await layout.inputValue(), 'double')
  await page.setViewportSize({ width: 1280, height: 800 })
  await pictures.nth(1).waitFor()
  await button(page, '下一页').click()
  await page.locator('.picture-spread img[alt="图2"]:only-child').waitFor()
  await button(page, '下一章').click()
  await page.getByText('文字层').waitFor()
  assert.equal(await pictures.count(), 0)
  await button(page, '下一章').click()
  await page.locator('.reader article img').waitFor()
  assert.equal(await pictures.count(), 0)
})

test('EPUB renders only book content, restores the chapter and persists typography', async (t) => {
  const items = {
    'META-INF/container.xml': '<container><rootfile full-path="EPUB/book.opf"/></container>',
    'EPUB/book.opf':
      '<package><title>Test Book</title><manifest><item id="a" href="a.xhtml"/><item id="b" href="b.xhtml"/><item id="cover" href="images/cover" media-type="image/png"/></manifest><spine><itemref idref="a"/><itemref idref="b"/></spine></package>',
    'EPUB/a.xhtml':
      '<html><body>First chapter<img src="https://invalid.example/test.png"/><script>alert(1)</script></body></html>',
    'EPUB/b.xhtml': '<html><body><p>Second chapter</p>' + '<br/>'.repeat(50) + '</body></html>',
    'EPUB/nav.htm': 'Navigation',
    'EPUB/images/': new Uint8Array(),
    'EPUB/images/cover': new Uint8Array(2048),
    'EPUB/images/extra.JPG': new Uint8Array(1024),
    'EPUB/styles.css': '',
  }
  const book = zip(items)
  const page = await open(t, { 'real.epub': await sample('epub'), 'custom.epub': book })
  await file(page, 'real.epub').click()
  await page.locator('.reader article').waitFor()
  await file(page, 'custom.epub').click()
  await page.getByText('First chapter').waitFor()
  await button(page, '文件信息').click()
  const info = page.locator('.file-details')
  const value = (label) => info.locator('div').filter({ has: page.getByText(label, { exact: true }) }).locator('dd')
  await info.getByText('Test Book').waitFor()
  assert.equal(await value('章节数').innerText(), '2')
  assert.equal(await value('清单资源数').innerText(), '3')
  const total = Object.values(items).reduce((n, item) => n + Buffer.byteLength(item), 0)
  assert.equal(await value('包内内容').locator('span').innerText(), '8 个文件 · 解压后 ' + (total / 1024).toFixed(1) + ' KB')
  assert.equal(await value('图片').innerText(), '2 张 · 3.0 KB')
  assert.match(await value('图片').getAttribute('title'), /3,?072 字节/)
  const htmlSize = items['EPUB/a.xhtml'].length + items['EPUB/b.xhtml'].length + items['EPUB/nav.htm'].length
  assert.equal(await value('网页').innerText(), '3 个 · ' + htmlSize + ' B')
  assert.equal(await value('样式表').innerText(), '1 个 · 0 B')
  assert.equal(await value('当前查看器').innerText(), 'EPUB')
  assert.equal(await info.locator('.file-checks').count(), 0)
  await button(page, '文件信息').click()
  assert.equal(await page.locator('.reader script,.reader img').count(), 0)
  await button(page, '下一章').click()
  await page.getByText('Second chapter').waitFor()
  const reader = page.locator('.reader-page')
  await reader.evaluate((el) => el.scrollTop = 225)
  await button(page, '文件信息').click()
  await button(info, '浏览压缩包').click()
  const search = page.getByLabel('搜索压缩包')
  await search.fill('a.xhtml')
  await page.locator('.package-list').getByText('EPUB/a.xhtml').click()
  assert(await page.locator('.reader').isHidden())
  const source = page.locator('.package-view .text-preview')
  await source.locator('.source-code .hljs-tag').first().waitFor()
  assert.equal(await source.locator('script,img').count(), 0)
  assert.match(await source.innerText(), /<script>alert\(1\)<\/script>/)
  await button(page, '返回目录').click()
  assert.equal(await search.inputValue(), 'a.xhtml')
  await button(page, '文件信息').click()
  assert.equal(await value('压缩格式').innerText(), 'ZIP')
  assert.equal(await value('加密状态').innerText(), '未加密')
  assert.equal(await value('图片').innerText(), '2 张 · 3.0 KB')
  assert.equal(await value('书名').count(), 0)
  assert.equal(await button(info, '浏览压缩包').count(), 0)
  await button(page, '返回预览').click()
  await page.getByText('Second chapter').waitFor()
  assert.equal(await page.getByLabel('章节目录').inputValue(), '1')
  assert.equal(await reader.evaluate((el) => el.scrollTop), 225)
  assert.equal(await page.locator('.package-view').count(), 0)
  await button(page, '文件信息').click()
  assert.equal(await value('当前查看器').innerText(), 'EPUB')
  assert.equal(await value('书名').innerText(), 'Test Book')
  await button(page, '文件信息').click()
  await button(page, '阅读设置').click()
  const uiFont = await fontFamily(page.locator('body'))
  assert.match(uiFont, /^system-ui\b/)
  assert.equal(await fontFamily(page.getByLabel('阅读背景')), uiFont)
  assert.match(await fontFamily(reader), /,\s*serif$/)
  await button(page, '衬线').click()
  assert.equal(await fontFamily(reader), uiFont)
  await page.getByLabel('阅读背景').selectOption('night')
  await button(page, '增大字号').click()
  await file(page, 'real.epub').click()
  await page.locator('.reader article').waitFor()
  await file(page, 'custom.epub').click()
  await page.getByText('Second chapter').waitFor()
  assert.equal(await page.locator('.reader').getAttribute('data-paper'), 'night')
  assert.equal(await fontFamily(reader), uiFont)
  assert.equal(
    await page.locator('.reader-page').evaluate((node) => getComputedStyle(node).fontSize),
    '19px',
  )
})
