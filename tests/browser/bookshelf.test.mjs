import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readFile } from 'node:fs/promises'
import { playlistFixture } from './playlist-fixture.mjs'
import { strToU8, unzipSync, zipSync } from 'fflate'
import { chromium } from 'playwright'
import { serveStatic, listen } from './static-server.mjs'
import { fixturePath } from '../paths.mjs'
import { silentFlac } from '../audio-fixture.mjs'
import { coverFixtures, rawFixture, cr3Fixture, rarFixture, paddedRar } from '../cover-fixtures.mjs'

const button = (page, name) => page.getByRole('button', { name, exact: true })
const file = (page, name) => page.locator('[data-entry-url]').filter({ hasText: name })
async function open(t) {
  const calls = []
  const origin = await serveStatic(t, calls)
  const browser = await chromium.launch({ executablePath: process.env.VIEW_CHROMIUM_PATH })
  t.after(() => browser.close())
  const page = await browser.newPage({ viewport: { width: 1260, height: 800 } })
  const errors = []
  page.setDefaultTimeout(8500)
  page.on('pageerror', (error) => errors.push(error.message))
  t.after(() => assert.deepEqual(errors, []))
  await page.goto(origin + '/view/')
  await button(page, '添加位置').waitFor()
  return { page, calls }
}

test('RAW, HEIF and comic archive tiles decode in grid and masonry and respond to cover rules', async (t) => {
  const { page } = await open(t)
  const files = await coverFixtures()
  const input = (files) => Object.entries(files).map(([name, buffer]) =>
    ({ name, buffer, mimeType: 'application/octet-stream' }))
  await page.getByLabel('选择本地文件', { exact: true }).setInputFiles(input(files))
  await button(page, '网格视图').click()
  for (const name of Object.keys(files)) {
    const image = file(page, name).locator('.thumbnail img[data-loaded]')
    await image.waitFor()
    const dimensions = await image.evaluate((img) => [img.naturalWidth, img.naturalHeight])
    assert.deepEqual(dimensions,
      name === 'nikon.nef' ? [162, 288] : name === 'phone.heic' ? [144, 80] : [288, 162], name)
  }
  await button(page, '设置').click()
  await button(page, '布局与浏览').click()
  await page.getByLabel('封面匹配规则').fill('001')
  await button(page, '保存设置').click()
  await page.waitForFunction(() => [...document.querySelectorAll('.thumbnail img')].some((img) => img.naturalWidth === 112))
  await button(page, '瀑布流视图').click()
  await page.waitForFunction((n) => document.querySelectorAll('.masonry-photo img[data-loaded]').length === n,
    Object.keys(files).length)
})

test('camera offsets beyond a small prefix, truncated files and unreadable covers', async (t) => {
  const { page } = await open(t)
  const jpeg = await readFile(new URL('../native-fixtures/preview.jpg', import.meta.url))
  const files = {
    'scan.dng': rawFixture(jpeg, { offset: 5 * 1024 * 1024 }),
    'preview.cr3': cr3Fixture(jpeg, 5 * 1024 * 1024),
    'embedded.cr2': Buffer.concat([Buffer.alloc(128), jpeg, Buffer.alloc(90)]),
    'truncated.arw': rawFixture(jpeg).subarray(0, 100),
    'bad.heif': Buffer.from('not a valid photo'),
    'fallback.rar': rarFixture({ 'cover.jpg': Buffer.from('corrupt'), '02.jpg': jpeg }),
  }
  await page.getByLabel('选择本地文件', { exact: true }).setInputFiles(Object.entries(files).map(([name, buffer]) =>
    ({ name, buffer, mimeType: 'application/octet-stream' })))
  await button(page, '网格视图').click()
  for (const name of ['scan.dng', 'preview.cr3', 'embedded.cr2', 'fallback.rar'])
    await file(page, name).locator('.thumbnail img[data-loaded]').waitFor()
  for (const name of ['truncated.arw', 'bad.heif']) await file(page, name).locator('.file-icon').waitFor()
})

test('picked documents render actual covers in grid and masonry, without opening their viewers', async (t) => {
  const { page } = await open(t)
  const files = await Promise.all(['pdf', 'epub', 'docx', 'xlsx', 'pptx', 'psd'].map(async (ext) => ({
    name: 'sample.' + ext, mimeType: 'application/octet-stream', buffer: await readFile(fixturePath('sample.' + ext)),
  })))
  await page.getByLabel('选择本地文件', { exact: true }).setInputFiles(files)
  await button(page, '网格视图').click()
  for (const { name } of files) {
    const image = file(page, name).locator('.thumbnail img[data-loaded]')
    await image.waitFor()
    const [w, h] = await image.evaluate((img) => [img.naturalWidth, img.naturalHeight])
    assert(w > 30 && h > 30 && Math.max(w, h) <= 320, name)
    if (name === 'sample.epub') assert(h > w)
    if (name === 'sample.pptx') assert(w > h)
  }
  await button(page, '瀑布流视图').click()
  await page.waitForFunction(() => document.querySelectorAll('.masonry-photo img[data-loaded]').length === 6)
})

test('EPUB covers prefer declared resources, resolve EPUB 2 wrappers and keep external links offline', async (t) => {
  const { page } = await open(t)
  const art = await readFile(fixturePath('sample.png'))
  const requests = []
  page.on('request', (req) => {
    if (req.url().startsWith('https://books.invalid/')) requests.push(req.url())
  })
  const book = (version) => Buffer.from(zipSync({
    'META-INF/container.xml': strToU8('<container><rootfile full-path="OPS/book.opf"/></container>'),
    'OPS/book.opf': strToU8(`<package>
      <metadata><title>Inside the book</title>${version === 2 ? '<meta name="cover" content="front"/>' : ''}</metadata>
      <manifest>
        <item id="cover" href="cover.png"/>
        <item id="front" href="${version === 2 ? 'page.xhtml' : '../Art/front%20cover.png'}"
          properties="${version === 3 ? 'extra cover-image' : ''}"/>
      </manifest></package>`),
    'OPS/page.xhtml': strToU8('<html><body><img src="https://books.invalid/remote.png"/><svg><image href="../Art/front%20cover.png"/></svg></body></html>'),
    'OPS/cover.png': Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGNwSxEBAAGyAL8qPndSAAAAAElFTkSuQmCC', 'base64'),
    'Art/front cover.png': art,
  }))
  const embedded = (name) => Buffer.from(zipSync({ [name]: art }))
  const images = [
    ['v2.epub', book(2)], ['v3.epub', book(3)],
    ['saved.docx', embedded('docProps/thumbnail.png')],
    ['slides.odp', embedded('Thumbnails/thumbnail.png')],
    ['art.kra', embedded('preview.png')], ['art.ora', embedded('Thumbnails/thumbnail.png')],
  ]
  await page.getByLabel('选择本地文件', { exact: true }).setInputFiles([
    ...images.map(([name, buffer]) => ({ name, buffer, mimeType: 'application/octet-stream' })),
    { name: 'bad.pdf', buffer: Buffer.from('broken'), mimeType: 'application/pdf' },
  ])
  await button(page, '网格视图').click()
  for (const [name] of images) {
    const img = file(page, name).locator('img[data-loaded]')
    await img.waitFor()
    assert.deepEqual(await img.evaluate((el) => [el.naturalWidth, el.naturalHeight]), [320, 180], name)
  }
  await file(page, 'bad.pdf').locator('.file-icon').waitFor()
  assert.deepEqual(requests, [])
})

test('bitmap and icon thumbnails decode without enlarging small originals', async (t) => {
  const { page } = await open(t)
  const bitmap = Buffer.from(
    '424d3e0000000000000036000000280000000200000001000000010018000000000008000000' +
    '000000000000000000000000000000000000ff00ff000000', 'hex')
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGNwSxEBAAGyAL8qPndSAAAAAElFTkSuQmCC', 'base64')
  const icon = Buffer.from('00000100010001010000010018000000000016000000', 'hex')
  icon.writeUInt32LE(png.length, 14)
  await page.getByLabel('选择本地文件', { exact: true }).setInputFiles([
    { name: 'pixels.bmp', mimeType: 'image/bmp', buffer: bitmap },
    { name: 'tiny.ico', mimeType: 'image/x-icon', buffer: Buffer.concat([icon, png]) },
  ])
  await button(page, '网格视图').click()
  for (const [name, width] of [['pixels.bmp', 2], ['tiny.ico', 1]]) {
    const img = file(page, name).locator('img[data-loaded]')
    await img.waitFor()
    assert.equal(await img.evaluate((el) => el.naturalWidth), width)
  }
})

test('local MP3 skips redundant actions and a disguised FLAC offers a format check', async (t) => {
  const { page, calls } = await open(t)
  const mp3 = await readFile(new URL('../magika/tests_data/basic/mp3/test.mp3', import.meta.url))
  await page.getByLabel('选择本地文件', { exact: true }).setInputFiles([
    { name: 'song.mp3', mimeType: 'audio/mpeg', buffer: mp3 },
    { name: 'wrong.mp3', mimeType: 'audio/mpeg', buffer: silentFlac() },
    { name: 'wrong.flac', mimeType: 'audio/mpeg', buffer: mp3 },
  ])
  await file(page, 'song.mp3').click()
  await page.waitForFunction(() => document.querySelector('.inspector audio')?.readyState >= 2)
  await button(page, '文件信息').click()
  const details = page.locator('.file-details')
  await details.getByText('采样率', { exact: true }).waitFor()
  assert.equal(await details.locator('.original-file').count(), 0)
  await file(page, 'song.mp3').click({ button: 'right' })
  await page.getByRole('menu').waitFor()
  assert.equal(await page.getByRole('menuitem', { name: '下载原文件' }).count(), 0)
  await page.keyboard.press('Escape')
  await file(page, 'wrong.flac').click()
  await details.getByText('文件内容为 MP3，扩展名为 .flac').waitFor()
  await file(page, 'wrong.mp3').click()
  await details.getByText('文件内容为 FLAC，扩展名为 .mp3').waitFor()
  await button(details, '识别格式').waitFor()
  assert.equal(await button(details, '下载原文件').count(), 0)
  assert(!calls.some((r) => r.url.includes('/models/')))
  await button(details, '识别格式').click()
  await details.getByText('建议扩展名 .flac').waitFor({ timeout: 30000 })
  await file(page, 'song.mp3').click()
  await details.getByText('采样率', { exact: true }).waitFor()
  assert.equal(await details.locator('.original-file').count(), 0)
})

test('picked FLAC files show embedded album art and clear it for the next unillustrated track', async (t) => {
  const { page, calls } = await open(t)
  const png = await readFile(fixturePath('sample.png'))
  await page.getByLabel('选择本地文件', { exact: true }).setInputFiles([
    { name: '01.flac', mimeType: 'audio/flac', buffer: silentFlac(png) },
    { name: '02.flac', mimeType: 'audio/flac', buffer: silentFlac() },
  ])
  await button(page, '网格视图').click()
  const track = file(page, '01.flac')
  await track.locator('.audio-badge').filter({ hasText: '00:02' }).waitFor()
  assert.equal(await track.locator('img').evaluate((img) => img.naturalWidth), 320)
  await track.click()
  await page.waitForFunction(() => document.querySelector('.album-sleeve img')?.naturalWidth === 960)
  assert.equal(await page.locator('.audio-track span').innerText(), '演奏者 · 试音')
  await file(page, '02.flac').click()
  await page.locator('.audio-track strong').filter({ hasText: 'Demo' }).waitFor()
  await page.locator('.album-sleeve svg').waitFor()
  assert.equal(await page.locator('.album-sleeve img').count(), 0)
  assert(!calls.some((request) => /\.flac/.test(request.url)))
})

test('M3U8 and MOV play from a picked folder and signed HTTP links', async (t) => {
  const { page, calls } = await open(t)
  if (!await page.evaluate(() => MediaSource.isTypeSupported('video/mp4; codecs="avc1.42E01E, mp4a.40.2"')))
    return t.skip('Chromium lacks AVC/AAC playback')
  const folder = fixturePath('media')
  const { serve, requests } = await playlistFixture()
  const origin = await listen(t, (req, res) => {
    res.setHeader('Access-Control-Allow-Origin', '*')
    serve(req, res)
  })
  async function playing(name) {
    await page.waitForFunction((name) => {
      const player = document.querySelector('.inspector video')
      return player?.closest('.inspector').innerText.includes(name) && player.videoWidth === 160 &&
        player.currentTime > 0.1 && !player.paused
    }, name)
  }
  await page.getByLabel('选择本地文件夹').setInputFiles(folder)
  for (const name of ['main.m3u8', 'video.mov']) {
    await file(page, name).click()
    await playing(name)
  }
  assert(!calls.some((r) => /\.(m3u8|ts|mov)$/.test(r.url)))
  const signature = '?token=sample%2Bsig'
  for (const name of ['main.m3u8', 'video.mov']) {
    await page.keyboard.press('Control+l')
    const address = page.getByLabel('地址栏', { exact: true })
    await address.fill(origin + '/' + name + signature)
    await address.press('Enter')
    await playing(name)
    assert(requests.some(([path, search]) => path === name && search === signature))
  }
  assert(requests.some(([path]) => path === 'sub/片段 1.ts'))
  assert(!await page.evaluate(() => JSON.stringify(localStorage).includes('sample%2Bsig')))
})

test('local web selection, folder navigation, offline reload and removal need no upload', async (t) => {
  const { page, calls } = await open(t)
  const sent = []
  page.on('request', (r) => {
    if (r.method() !== 'GET') sent.push(r.url())
  })
  await page.getByLabel('选择本地文件夹').setInputFiles(fixturePath())
  await file(page, 'sample.png').click()
  await page.locator('.image-frame img').waitFor()
  await button(page, '文件信息').click()
  assert.equal(await page.locator('.file-details .original-file').count(), 0)
  await button(page, '文件信息').click()
  await button(page, '关闭位置 fixtures').click()
  await page
    .getByLabel('选择本地文件', { exact: true })
    .setInputFiles(fixturePath('sample.epub'))
  await page.locator('.reader article').waitFor()
  await button(page, '文件信息').click()
  await page.locator('.file-details').getByText('网页', { exact: true }).waitFor()
  assert.equal(await page.locator('.file-details .original-file').count(), 0)
  await button(page, '文件信息').click()
  await button(page, '保存到离线收藏').click()
  await button(page, '已保存到离线收藏').waitFor()
  assert(
    await page.evaluate(async () => !!(await caches.match(new URL('./index.html', location.href)))),
  )
  assert.deepEqual(sent, [])
  assert(!calls.some((r) => r.url.includes('sample.')))
  await page.context().setOffline(true)
  await page.reload()
  await button(page, '我的收藏').click()
  await page.locator('.location-open').filter({ hasText: '离线副本' }).click()
  await page.locator('.reader article').waitFor()
  await button(page, '我的收藏').click()
  await button(page, '移除离线副本 sample.epub').click()
  await button(page, '确认移除').click()
  await page.getByText('还没有收藏').waitFor()
  await page
    .getByLabel('选择本地文件', { exact: true })
    .setInputFiles({ name: 'photo', mimeType: 'image/png', buffer: await readFile(fixturePath('sample.png')) })
  await page.locator('.image-frame img').waitFor()
  await button(page, '文件信息').click()
  await button(page, '识别格式').click()
  await page
    .locator('.file-details')
    .getByText('PNG', { exact: true })
    .waitFor({ timeout: 30000 })
})

test('browser ZIPs and remote ZIPs without a View index only read ranges', async (t) => {
  const { page } = await open(t)
  const data = Buffer.from(zipSync({
    'unused.bin': new Uint8Array(256 * 1024),
    'note.txt': strToU8('Selected entry'),
  }, { level: 0 }))
  await page.getByLabel('选择本地文件', { exact: true }).setInputFiles({
    name: 'local.zip', mimeType: 'application/zip', buffer: data,
  })
  const note = page.locator('.package-list').getByText('note.txt')
  await button(page, '文件信息').click()
  const info = page.locator('.archive-details')
  await info.getByText('存储（Store）').waitFor()
  await button(page, '文件信息').click()
  await note.click()
  await page.getByText('Selected entry').waitFor()
  const requests = []
  const origin = await listen(t, (req, res) => {
    res.setHeader('Access-Control-Allow-Origin', '*')
    res.setHeader('Access-Control-Expose-Headers', 'Content-Range')
    if (req.url === '/') return res.end('<h1>Index of /</h1><a href="book.zip">book.zip</a><a href="no-range.zip">no-range.zip</a>')
    requests.push([req.url, req.headers.range])
    const range = /^bytes=(\d+)-(\d+)$/.exec(req.headers.range)
    if (req.url === '/no-range.zip' || !range) return res.end(data)
    const [, start, end] = range.map(Number)
    res.writeHead(206, { 'Content-Range': 'bytes ' + start + '-' + end + '/' + data.length })
    res.end(data.subarray(start, end + 1))
  })
  const input = page.getByLabel('地址栏')
  await input.fill(origin + '/')
  await input.press('Enter')
  await button(page.getByRole('dialog', { name: '添加位置' }), '添加位置').click()
  await file(page, 'book.zip').click()
  await button(page, '文件信息').click()
  await info.getByText(/% · 增加/).waitFor()
  await button(page, '文件信息').click()
  await note.click()
  await page.getByText('Selected entry').waitFor()
  assert(requests.length > 1)
  for (const [url, range] of requests) {
    assert.equal(url, '/book.zip')
    assert.match(range, /^bytes=\d+-\d+$/)
    const [start, end] = range.slice(6).split('-').map(Number)
    assert(end - start < 70_000)
  }
  requests.length = 0
  await file(page, 'no-range.zip').click()
  await page.getByText(/无法分段读取/).waitFor()
  assert.deepEqual(requests, [['/no-range.zip', 'bytes=0-0']])
})

test('standalone reader seeks over a large RAR, rejects a full response and shares the picked 7z listing', async (t) => {
  const { page } = await open(t)
  const { first, last, size } = paddedRar({ 'note.txt': Buffer.from('After the large file') })
  const requests = []
  const origin = await listen(t, (req, res) => {
    res.setHeader('Access-Control-Allow-Origin', '*')
    res.setHeader('Access-Control-Expose-Headers', 'Content-Range')
    if (req.url === '/') return res.end('<h1>Index of /</h1><a href="book.rar">book.rar</a><a href="bad.7z">bad.7z</a>')
    requests.push([req.url, req.headers.range])
    const range = /^bytes=(\d+)-(\d+)$/.exec(req.headers.range)
    if (!range || req.url === '/bad.7z') return res.end(first)
    const [, start, end] = range.map(Number)
    if (end - start > 2 * 1024 ** 2 || end >= size) { res.writeHead(416); return res.end() }
    const bytes = Buffer.alloc(end - start + 1)
    if (start < first.length) first.copy(bytes, 0, start)
    if (end >= size - last.length) last.copy(bytes, Math.max(0, size - last.length - start),
      Math.max(0, start - (size - last.length)))
    res.writeHead(206, { 'Content-Range': 'bytes ' + start + '-' + end + '/' + size })
    res.end(bytes)
  })
  const input = page.getByLabel('地址栏')
  await input.fill(origin + '/')
  await input.press('Enter')
  await button(page.getByRole('dialog', { name: '添加位置' }), '添加位置').click()
  await file(page, 'book.rar').click()
  await page.locator('.package-list').getByText('note.txt').click()
  await page.getByText('After the large file').waitFor()
  await file(page, 'bad.7z').click()
  await page.getByText(/无法分段读取/).waitFor()
  assert(requests.every(([, range]) => /^bytes=\d+-\d+$/.test(range)))
  assert(requests.some(([, range]) => Number(range.slice(6).split('-')[0]) >= 320 * 1024 ** 2))
  assert(requests.length < 16)

  let workers = 0
  page.on('worker', (worker) => { if (worker.url().includes('archive.worker')) workers++ })
  const buffer = await readFile(new URL('../native-fixtures/reading.7z', import.meta.url))
  await page.getByLabel('选择本地文件', { exact: true }).setInputFiles([
    { name: 'picked.7z', mimeType: 'application/octet-stream', buffer },
    { name: 'note.txt', mimeType: 'text/plain', buffer: Buffer.from('note') },
  ])
  await button(page, '网格视图').click()
  await file(page, 'picked.7z').locator('.thumbnail img[data-loaded]').waitFor()
  const afterCover = workers
  assert(afterCover >= 2)
  await file(page, 'picked.7z').click()
  await page.locator('.package-list').getByText('2.png').waitFor()
  assert.equal(workers, afterCover)
  await page.locator('.package-list').getByText('2.png').click()
  await page.locator('.package-view .image-frame img[alt="2.png"]').waitFor()
})

test('unpacked EPUB reads only the active chapter when turning pages, then pairs fixed images', async (t) => {
  const { page } = await open(t)
  const png = await readFile(fixturePath('sample.png'))
  let chapters = 0
  const server = await listen(t, (req, res) => {
    res.setHeader('Access-Control-Allow-Origin', '*')
    if (req.url === '/subject_top.json') return res.end(JSON.stringify({
      schema_version: 2, subjects: [{ slug: 'art', name_zh: '绘画' }],
      books: [{ repo_name: 'sample', title: '画册', asset_path: 'volume', subjects: ['art'] }],
    }))
    if (req.url === '/volume/content.opf') return res.end(
      '<package><manifest><item id="a" href="a.xhtml"/><item id="b" href="b.xhtml"/>' +
      '<item id="c" href="c.xhtml"/><item id="pic" href="art.png" media-type="image/png"/>' +
      '<item id="missing" href="missing.png"/></manifest><spine><itemref idref="a"/>' +
      '<itemref idref="b" properties="rendition:layout-pre-paginated"/>' +
      '<itemref idref="c" properties="rendition:layout-pre-paginated"/></spine></package>')
    if (req.url === '/volume/a.xhtml') {
      chapters++
      return res.end('<html><body><img src="missing.png"/><script>throw Error()</script>' +
        '<table><tr><td>' + 'longtext'.repeat(23) + '</td><td>第二列</td></tr></table>' +
        '<p>正文段落</p>'.repeat(200) + '</body></html>')
    }
    if (req.url === '/volume/b.xhtml' || req.url === '/volume/c.xhtml')
      return res.end('<html><body><img src="art.png"/></body></html>')
    if (req.url === '/volume/art.png') return res.end(png)
    res.writeHead(404).end()
  })
  await page.getByLabel('地址栏').fill(server + '/subject_top.json')
  await page.getByLabel('地址栏').press('Enter')
  await file(page, '分类').dblclick()
  await file(page, '绘画').dblclick()
  await file(page, '画册').click()
  await page.locator('.reader article').waitFor()
  await button(page, '放大预览').click()
  const initial = chapters
  await page.getByLabel('页面布局', { exact: true }).selectOption('double')
  await page.locator('.reader-pagination').filter({ hasText: '本章第 1–2' }).waitFor()
  const table = page.locator('.reader-page table')
  assert(await table.evaluate((el) => {
    const box = el.getBoundingClientRect()
    const viewport = el.closest('.reader-viewport').getBoundingClientRect()
    return box.right <= (viewport.left + viewport.right) / 2 && el.scrollWidth <= el.clientWidth + 1
  }))
  await button(page, '下一页').click()
  await page.locator('.reader-pagination').filter({ hasText: '本章第 3–4' }).waitFor()
  assert.equal(chapters, initial)
  assert.equal(await page.locator('.reader script').count(), 0)
  await button(page, '下一章').click()
  await page.locator('.picture-spread img').nth(1).waitFor()
  assert.equal(await page.locator('.picture-spread img').count(), 2)
})

test('site v1 and libr catalogues validate resources, resolve references and open unpacked books', async (t) => {
  const { page } = await open(t)
  let reads = 0
  const server = await listen(t, (req, res) => {
    res.setHeader('Access-Control-Allow-Origin', '*')
    const send = (data) => res.end(typeof data === 'string' ? data : JSON.stringify(data))
    if (req.url === '/subject_top.json')
      return send({
        schema_version: 2,
        subjects: [{ slug: 'travel', name_zh: '旅行' }],
        books: [{ repo_name: 'sample', title: '山中', asset_path: 'volume', subjects: ['travel'] }],
      })
    if (req.url === '/volume/content.opf')
      return send(
        '<package><title>山中</title><manifest><item id="p" href="texts/a.xhtml"/></manifest><spine><itemref idref="p"/></spine></package>',
      )
    if (req.url === '/volume/texts/a.xhtml')
      return send('<html><body><h1>山中游记</h1></body></html>')
    if (req.url === '/note.txt') {
      reads++
      return send('Local manifest notes')
    }
    if (req.url.endsWith('/site.json'))
      return send({
        schemaVersion: 1,
        rootPath: '/',
        name: '书单',
        readOnly: true,
        baseUrl: server + '/',
        allowedOrigins: [server],
        nodes: [
          { type: 'directory', path: '/', name: '书单' },
          { type: 'directory', path: '/folder', name: '文章' },
          {
            type: 'file',
            name: '笔记',
            path: '/folder/note',
            resource: {
              url: req.url === '/bad/site.json' ? 'https://invalid.example/note.txt' : 'note.txt',
            },
          },
          { type: 'reference', name: '引用', path: '/shortcut', targetPath: '/folder/note' },
        ],
      })
    res.writeHead(404).end()
  })
  const go = async (path) => {
    const input = page.getByLabel('地址栏')
    await input.fill(server + path)
    await input.press('Enter')
  }
  await go('/site.json')
  await file(page, '引用').click()
  await page.getByText('Local manifest notes').waitFor()
  await file(page, '文章').dblclick()
  await file(page, '笔记').waitFor()
  assert(reads > 0)
  await go('/subject_top.json')
  await file(page, '分类').dblclick()
  await file(page, '旅行').dblclick()
  await file(page, '山中').click()
  await page.locator('.reader article').getByText('山中游记').waitFor()
  await button(page, '文件信息').click()
  const details = page.locator('.file-details')
  await details.getByText('清单资源').waitFor()
  await details.getByText('1 个', { exact: true }).waitFor()
  assert.doesNotMatch(await details.innerText(), /解压后|包内内容|十六进制|浏览压缩包/)
  await button(page, '文件信息').click()
  await button(page, '保存到离线收藏').click()
  await button(page, '已保存到离线收藏').waitFor()
  await file(page, '山中').click({ button: 'right' })
  const download = page.waitForEvent('download')
  await page.getByRole('menuitem', { name: '下载 EPUB' }).click()
  const epub = await download
  assert.equal(epub.suggestedFilename(), '山中.epub')
  const raw = await readFile(await epub.path())
  assert.equal(raw.subarray(30, 58).toString(), 'mimetypeapplication/epub+zip')
  const files = unzipSync(raw)
  assert.match(new TextDecoder().decode(files['texts/a.xhtml']), /山中游记/)
  await file(page, '山中').dblclick()
  await file(page, 'texts').dblclick()
  await file(page, 'a.xhtml').waitFor()
  await go('/bad/site.json')
  await page.getByText(/不在 allowedOrigins/).waitFor()
  await button(page, '我的收藏').click()
  await page.context().setOffline(true)
  await page.locator('.location-open').filter({ hasText: '山中.epub' }).click()
  await page.locator('.reader article').getByText('山中游记').waitFor()
})
