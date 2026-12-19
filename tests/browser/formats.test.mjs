import assert from 'node:assert/strict'
import { test } from 'node:test'
import { randomUUID } from 'node:crypto'
import { createRequire } from 'node:module'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright'
import { zipSync, strToU8 } from 'fflate'
import { startSharing } from '../../apps/desktop/src/sharing/server.mjs'
import { fixturePath, testDirectory } from '../paths.mjs'
import { rarFixture } from '../cover-fixtures.mjs'
import { silentFlac, silentOpus } from '../audio-fixture.mjs'
import { mediaSize, storeAudio, storeMovie } from '../store-fixture.mjs'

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
  await button(checks, '十六进制').click()
  await pane.getByText(/000000 +4a 75 73 74/).waitFor()
  await button(pane, '返回预览').click()
  await pane.getByText('Just text').waitFor()
  assert.equal(await checks.count(), 0)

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
  await button(pane, '文件信息').click()
  await file(page, 'works.zip').click()
  await pane.locator('.package-list').waitFor()
  assert.equal(await checks.count(), 0)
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
  await button(page, '压缩包上一级').click()
  await page.getByLabel('搜索压缩包').fill('txt')
  assert.deepEqual(reads.splice(0), ['album.zip/?archive-index=1'])
  await list.getByText('chapter/note.txt').click()
  await page.getByText('Embedded text').waitFor()
  assert.deepEqual(reads.splice(0), ['album.zip/chapter/note.txt'])
  await button(page, '返回目录').click()
  assert.equal(await list.getByRole('button').count(), 1)
  await file(page, 'book.cbz').click()
  await page.locator('.image-frame img[alt="2.png"]').waitFor()
  await button(page, '文件信息').click()
  await page.locator('.file-details').getByText('CBZ（ZIP）').waitFor()
  await button(page, '文件信息').click()
  assert.deepEqual(reads.splice(0), ['book.cbz/?archive-index=1', 'book.cbz/chapter/2.png'])
  await button(page, '下一页').click()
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
    await display('1.png')
    await button(page, '双页阅读').click()
    await display('1.png', '2.png')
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
  assert.doesNotMatch(await info.innerText(), /换行符/)
  assert(await info.evaluate((el) => el.scrollWidth <= el.clientWidth && el.clientHeight <= el.parentElement.clientHeight * 0.51))
})

test('real Office, Photoshop and source previews stay local and untrusted links remain inert', async (t) => {
  const page = await open(t, {
    'sample.docx': await sample('docx'),
    'sample.pptx': await sample('pptx'),
    'sample.xlsx': await sample('xlsx'),
    'design.psd': await sample('psd'),
    'code.ts': 'const title: string = "<img src=https://invalid.example/>"',
  })
  for (const [name, expected] of [
    ['sample.docx', 'Introduction'],
    ['sample.pptx', 'This is a test for Magika!'],
  ]) {
    await file(page, name).click()
    await page.frameLocator('.office-frame').getByText(expected).first().waitFor()
    assert.equal(await page.locator('.office-frame').getAttribute('sandbox'), 'allow-scripts')
    await button(page, '文件信息').click()
    await page.locator('.file-details').getByText(name.endsWith('.pptx') ? '幻灯片数' : '正文段落').waitFor()
    await button(page, '文件信息').click()
    await button(page, '放大文档').click()
  }
  await file(page, 'sample.xlsx').click()
  await page.getByRole('cell', { name: 'Test3' }).waitFor()
  assert.match(await page.locator('.sheet-view').innerText(), /500/)
  await button(page, '文件信息').click()
  await page.locator('.file-details').getByText('工作表数').waitFor()
  await file(page, 'design.psd').click()
  await page.locator('.psd-view canvas[width="1080"]').waitFor()
  await page.locator('.layer-list summary').click()
  assert.equal(await page.locator('.layer-list li').count(), 3)
  await page.locator('.file-details').getByText('图层数').waitFor()
  await button(page, '文件信息').click()
  await file(page, 'code.ts').click()
  await page.locator('.source-code .hljs-keyword').first().waitFor()
  assert.match(await fontFamily(page.locator('.source-code')), /\bmonospace$/)
  assert.equal(await page.locator('.source-code img').count(), 0)
})

test('EPUB renders only book content, restores the chapter and persists typography', async (t) => {
  const book = zip({
    'META-INF/container.xml': '<container><rootfile full-path="EPUB/book.opf"/></container>',
    'EPUB/book.opf':
      '<package><title>Test Book</title><manifest><item id="a" href="a.xhtml"/><item id="b" href="b.xhtml"/></manifest><spine><itemref idref="a"/><itemref idref="b"/></spine></package>',
    'EPUB/a.xhtml':
      '<html><body>First chapter<img src="https://invalid.example/test.png"/><script>alert(1)</script></body></html>',
    'EPUB/b.xhtml': '<html><body>Second chapter</body></html>',
  })
  const page = await open(t, { 'real.epub': await sample('epub'), 'custom.epub': book })
  await file(page, 'real.epub').click()
  await page.locator('.reader article').waitFor()
  await file(page, 'custom.epub').click()
  await page.getByText('First chapter').waitFor()
  await button(page, '文件信息').click()
  await page.locator('.file-details').getByText('Test Book').waitFor()
  await page.locator('.file-details').getByText('章节数').waitFor()
  await button(page, '文件信息').click()
  assert.equal(await page.locator('.reader script,.reader img').count(), 0)
  await button(page, '下一章').click()
  await page.getByText('Second chapter').waitFor()
  await button(page, '阅读设置').click()
  const uiFont = await fontFamily(page.locator('body'))
  assert.match(uiFont, /^system-ui\b/)
  assert.equal(await fontFamily(page.getByLabel('阅读背景')), uiFont)
  const reader = page.locator('.reader-page')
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
