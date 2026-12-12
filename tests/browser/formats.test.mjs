import assert from 'node:assert/strict'
import { test } from 'node:test'
import { randomUUID } from 'node:crypto'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright'
import { zipSync, strToU8 } from 'fflate'
import { startSharing } from '../../apps/desktop/src/sharing/server.mjs'

const png = await readFile(new URL('./fixtures/magika/magika_test.png', import.meta.url))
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

async function open(t, files) {
  const dir = await mkdtemp(join(tmpdir(), 'view-formats-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  for (const [name, data] of Object.entries(files)) await writeFile(join(dir, name), data)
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
  await file(page, 'album.zip').click()
  const list = page.locator('.package-list')
  await list.getByText('chapter').click()
  await button(page, '压缩包上一级').click()
  await page.getByLabel('搜索压缩包').fill('txt')
  await list.getByText('chapter/note.txt').click()
  await page.getByText('Embedded text').waitFor()
  await button(page, '返回目录').click()
  assert.equal(await list.getByRole('button').count(), 1)
  await file(page, 'book.cbz').click()
  await page.locator('.image-frame img[alt="2.png"]').waitFor()
  await button(page, '下一页').click()
  await page.locator('.image-frame img[alt="10.png"]').waitFor()
  await page.keyboard.press('ArrowLeft')
  await page.locator('.image-frame img[alt="2.png"]').waitFor()
  await file(page, 'unsafe.zip').click()
  await page.getByText(/不安全的路径/).waitFor()
})

test('the local libarchive worker reads 7z, RAR and CBR entries', async (t) => {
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
    await page.locator('.package-list').getByText('note.txt').click()
    await page.getByText('Hello archives').waitFor()
  }
})

const sample = (ext) =>
  readFile(
    new URL(
      './fixtures/magika/' + (ext === 'psd' ? 'MagikaTest.psd' : 'magika_test.' + ext),
      import.meta.url,
    ),
  )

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
    await button(page, '放大文档').click()
  }
  await file(page, 'sample.xlsx').click()
  await page.getByRole('cell', { name: 'Test3' }).waitFor()
  assert.match(await page.locator('.sheet-view').innerText(), /500/)
  await file(page, 'design.psd').click()
  await page.locator('.psd-view canvas[width="1080"]').waitFor()
  await page.locator('.layer-list summary').click()
  assert.equal(await page.locator('.layer-list li').count(), 3)
  await file(page, 'code.ts').click()
  await page.locator('.source-code .hljs-keyword').first().waitFor()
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
  assert.equal(await page.locator('.reader script,.reader img').count(), 0)
  await button(page, '下一章').click()
  await page.getByText('Second chapter').waitFor()
  await button(page, '阅读设置').click()
  await page.getByLabel('阅读背景').selectOption('night')
  await button(page, '增大字号').click()
  await file(page, 'real.epub').click()
  await page.locator('.reader article').waitFor()
  await file(page, 'custom.epub').click()
  await page.getByText('Second chapter').waitFor()
  assert.equal(await page.locator('.reader').getAttribute('data-paper'), 'night')
  assert.equal(
    await page.locator('.reader-page').evaluate((node) => getComputedStyle(node).fontSize),
    '19px',
  )
})
