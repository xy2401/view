import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { channel } from 'node:diagnostics_channel'
import { copyFile, mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { join } from 'node:path'
import { after, before, test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright'
import { startSharing } from '../../apps/desktop/src/sharing/server.mjs'
import { fixturePath, testDirectory } from '../paths.mjs'
import { openViewerSettings } from './viewer-settings.mjs'

const webRoot = fileURLToPath(new URL('../../apps/web/dist/', import.meta.url))
const key = randomUUID()
const pdf = 'document.jpg'
const image = 'photo'
const filePath = (name) => '/files/samples/' + name
const modelDir = '/models/standard_v3_3/'
let browser, folder, server, origin

before(async () => {
  folder = await testDirectory('browser')
  await copyFile(fixturePath('sample.pdf'), join(folder, pdf))
  await copyFile(fixturePath('sample.png'), join(folder, image))
  await mkdir(join(folder, 'notes', 'sub'), { recursive: true })
  await writeFile(join(folder, 'notes', 'guide.md'), [
    '# Reading notes', '', '**Hello**', '',
    '![remote](https://invalid.example/photo.png)', '',
    '<img src="/unexpected.png" onerror="alert(1)">', '',
    '[link](javascript:alert(1))',
  ].join('\n'))
  await writeFile(join(folder, 'notes', 'sub', 'more.txt'), 'Second document')
  server = await startSharing({
    host: '127.0.0.1', webRoot, accessKey: key,
    getShares: () => [{ id: 'samples', name: '预览样本', path: folder }],
  })
  origin = 'http://127.0.0.1:' + server.port
  browser = await chromium.launch({ executablePath: process.env.VIEW_CHROMIUM_PATH })
})

after(async () => {
  try {
    await browser?.close()
    await server?.stop()
  } finally {
    if (folder) await rm(folder, { recursive: true, force: true })
  }
})

async function openFolder(t) {
  const context = await browser.newContext()
  t.after(() => context.close())
  const external = []
  await context.route(/^https?:/, async (route) => {
    if (new URL(route.request().url()).origin === origin) return route.continue()
    external.push(route.request().url())
    await route.abort()
  })
  t.after(() => assert.deepEqual(external, [], 'The preview must work entirely on this origin'))

  // Also observe real HTTP responses to dedicated workers, independently of browser instrumentation.
  const responses = []
  const completed = channel('http.server.response.finish')
  function record({ request, response }) {
    if (request.socket.localPort === server.port) {
      responses.push({ path: request.url, range: request.headers.range, status: response.statusCode })
    }
  }
  completed.subscribe(record)
  t.after(() => completed.unsubscribe(record))
  const page = await context.newPage()
  await page.goto(origin)
  await page.getByLabel('访问密钥', { exact: true }).fill(key)
  await page.getByRole('button', { name: '打开共享位置' }).click()
  await page.getByRole('main').getByRole('button', { name: /预览样本/ }).click()
  await page.getByRole('button', { name: /document\.jpg/ }).waitFor()
  assert(responses.some((r) => r.path === '/files/' && r.status === 401))
  assert(responses.some((r) => r.path === '/files/' && r.status === 200))
  assert(!responses.some((r) => [filePath(pdf), filePath(image)].includes(r.path)), 'Listing read file contents')
  return { page, responses }
}

test('full-window settings track real edits and guard back, escape and grouped resets', async (t) => {
  const { page } = await openFolder(t)
  page.setDefaultTimeout(5000)
  const settings = page.getByRole('dialog', { name: '设置', exact: true })
  const button = (name) => settings.getByRole('button', { name, exact: true })
  const unsaved = page.getByRole('dialog', { name: '有未保存的更改' })
  const open = page.getByRole('button', { name: '设置', exact: true })
  await open.click()
  assert.deepEqual(await settings.boundingBox(), { x: 0, y: 0, ...page.viewportSize() })
  assert(await page.evaluate(() => !document.fullscreenElement))
  assert.equal(await button('保存设置').count(), 0)
  await button('布局与浏览').click()
  const theme = settings.getByLabel('外观', { exact: true })
  await theme.press('ArrowDown')
  assert.equal(await theme.inputValue(), 'light')
  assert(await theme.locator('option:checked').isHidden())
  await theme.press('Home')
  assert.equal(await theme.inputValue(), 'system')
  assert.equal(await button('保存设置').count(), 0)
  await openViewerSettings(page, '视频')
  const toggle = settings.getByRole('switch', { name: '视频自动播放' })
  await toggle.click()
  await button('保存设置').waitFor()
  await toggle.click()
  assert.equal(await button('保存设置').count(), 0)
  await toggle.click()
  await openViewerSettings(page, '媒体流')
  await button('恢复本页默认值').click()
  await openViewerSettings(page, '视频')
  assert.equal(await toggle.getAttribute('aria-checked'), 'false')
  await page.keyboard.press('Escape')
  await unsaved.waitFor()
  await page.keyboard.press('Escape')
  await unsaved.waitFor({ state: 'hidden' })
  assert.equal(await toggle.getAttribute('aria-checked'), 'false')
  await button('返回浏览').click()
  await unsaved.getByRole('button', { name: '放弃更改' }).click()
  await open.click()
  await openViewerSettings(page, '视频')
  assert.equal(await toggle.getAttribute('aria-checked'), 'true')
  await page.keyboard.press('Control+f')
  assert(await settings.getByLabel('查找设置').evaluate((node) => node === document.activeElement))
  await page.keyboard.type('Markdown')
  const mode = settings.getByLabel('Markdown 默认打开方式')
  await mode.selectOption('source')
  await mode.selectOption('preview')
  assert.equal(await button('保存设置').count(), 0)
  await mode.selectOption('hex')
  await button('返回浏览').click()
  await unsaved.getByRole('button', { name: '保存并返回' }).click()
  await settings.waitFor({ state: 'hidden' })
  await open.click()
  await openViewerSettings(page, 'Markdown')
  assert.equal(await mode.inputValue(), 'hex')
  await button('恢复本页默认值').click()
  await page.keyboard.press('Control+s')
  await settings.waitFor({ state: 'hidden' })
})

test('settings preserve the current folder, apply viewer preferences, and support search and reset', async (t) => {
  const { page } = await openFolder(t)
  page.setDefaultTimeout(6000)
  const main = page.getByRole('main')
  await main.getByRole('button', { name: '展开 notes' }).click()
  await main.getByRole('button', { name: /guide\.md/ }).click()
  await page.getByRole('article').waitFor()
  const settings = page.getByRole('dialog', { name: '设置' })
  const button = (name) => settings.getByRole('button', { name, exact: true })
  const open = page.getByRole('button', { name: '设置', exact: true })
  await page.keyboard.press('Control+,')
  await settings.getByText(/缩略图由共享电脑生成/).waitFor()
  await settings.getByRole('slider', { name: '网格缩放' }).fill('150')
  await button('布局与浏览').click()
  await settings.getByLabel('文件视图').selectOption('grid')
  await openViewerSettings(page, '媒体流')
  await settings.getByRole('switch', { name: '包含子目录' }).click()
  await settings.getByLabel('图片幻灯片').selectOption('5')
  await settings.getByLabel('查找设置').fill('Markdown')
  await settings.getByLabel('Markdown 默认打开方式').selectOption('source')
  await button('保存设置').click()
  await settings.waitFor({ state: 'hidden' })
  await page.getByText(/# Reading notes/).waitFor()
  assert.equal(await main.getByRole('slider', { name: '缩略图大小' }).inputValue(), '150')
  assert.equal(await main.getByRole('button', { name: /guide\.md/ }).getAttribute('aria-pressed'), 'true')
  await main.getByRole('button', { name: '媒体流' }).click()
  const feed = page.getByRole('dialog', { name: '媒体流' })
  assert.equal(await feed.getByRole('button', { name: '含子目录' }).getAttribute('aria-pressed'), 'false')
  assert.equal(await feed.getByRole('button', { name: '幻灯片间隔' }).innerText(), '5 秒')
  await page.keyboard.press('Escape')
  await page.reload()
  await open.click()
  await button('恢复本页默认值').click()
  assert.equal(await settings.getByLabel('网格缩放').inputValue(), '100')
  await openViewerSettings(page, 'Markdown')
  assert.equal(await settings.getByLabel('Markdown 默认打开方式').inputValue(), 'source')
  await button('取消').click()
  await open.click()
  assert.equal(await settings.getByLabel('网格缩放').inputValue(), '150')
  await button('恢复全部默认值').click()
  await page.getByRole('dialog', { name: '恢复全部默认值' }).getByRole('button', { name: '恢复默认值' }).click()
  await button('保存设置').click()
  await page.setViewportSize({ width: 360, height: 740 })
  await open.click()
  assert.equal(await settings.getByLabel('网格缩放').inputValue(), '100')
  const category = settings.getByLabel('设置分类')
  await category.click()
  const preview = category.locator('optgroup option[value="preview"]')
  await preview.waitFor()
  await page.keyboard.press('Escape')
  await preview.waitFor({ state: 'hidden' })
  assert(await settings.isVisible())
  await category.click()
  await preview.click()
  await button('Markdown').click()
  assert.equal(await settings.getByLabel('Markdown 默认打开方式').inputValue(), 'preview')
  assert(await settings.evaluate((node) => node.scrollWidth <= node.clientWidth))
  await page.keyboard.press('Escape')
  await settings.waitFor({ state: 'hidden' })
})

async function assertDecodedPng(page, name) {
  const bitmap = page.getByRole('img', { name, exact: true })
  await bitmap.waitFor()
  assert.deepEqual(await bitmap.evaluate(async (img) => {
    await img.decode()
    return [img.naturalWidth, img.naturalHeight]
  }), [960, 540])
}

test('three panes share one selection across tree, grid, Markdown and enlarged preview', async (t) => {
  const { page, responses } = await openFolder(t)
  const sidebar = page.getByRole('complementary', { name: '数据源' })
  const main = page.getByRole('main')
  const preview = page.getByRole('complementary', { name: '预览窗格' })
  const [a, b, c] = await Promise.all([sidebar, main, preview].map((pane) => pane.boundingBox()))
  assert(a.width > 0 && b.width > a.width && c.width > b.width)
  assert(a.x + a.width <= b.x + 1 && b.x + b.width <= c.x + 1)
  assert.equal(a.y, b.y)
  assert.equal(b.y, c.y)
  assert(!responses.some((r) => r.path === filePath('notes/')), 'Listing eagerly scanned a child')
  await main.getByRole('button', { name: '展开 notes' }).click()
  const guide = main.getByRole('button', { name: /guide\.md/ })
  await guide.click()
  const article = preview.getByRole('article')
  await article.getByRole('heading', { name: 'Reading notes' }).waitFor()
  assert.equal(await article.locator('img,a,script').count(), 0)
  assert(!responses.some((r) => r.path === '/unexpected.png'))
  const header = preview.locator('.preview-heading')
  assert.equal(await preview.locator('.preview-footer').count(), 0)
  assert.equal((await header.boundingBox()).height, 40)
  await header.getByRole('button', { name: '源码' }).click()
  await preview.getByText(/# Reading notes/).waitFor()
  assert.equal(await preview.getByRole('button', { name: /十六进制|识别格式/ }).count(), 0)
  await preview.getByRole('button', { name: '文件信息' }).click()
  assert.equal(await preview.locator('.file-details .file-checks').count(), 0)
  await preview.getByRole('button', { name: '文件信息' }).click()
  await header.getByRole('button', { name: '预览', exact: true }).click()
  await article.waitFor()
  await main.getByRole('button', { name: '网格视图' }).click()
  assert.equal(await guide.getAttribute('aria-pressed'), 'true')
  await guide.dblclick()
  const dialog = page.getByRole('dialog', { name: '预览 guide.md' })
  await dialog.getByRole('article').waitFor()
  const bounds = await dialog.boundingBox()
  assert.equal(bounds.width, page.viewportSize().width)
  assert.equal(bounds.height, page.viewportSize().height)
  await page.keyboard.press('Escape')
  await article.waitFor()
  assert(await guide.evaluate((node) => node === document.activeElement))
  assert.equal(await main.getByRole('button', { name: '收起 notes' }).count(), 0)
  await main.getByRole('button', { name: '列表视图' }).click()
  await main.getByRole('button', { name: '收起 notes' }).click()
  await guide.waitFor({ state: 'hidden' })
  await preview.getByRole('button', { name: '进入文件夹' }).waitFor()
})

test('X hides the entire pane, keeps selection and differs from leaving enlarged preview', async (t) => {
  const { page } = await openFolder(t)
  const main = page.getByRole('main')
  const pane = page.getByRole('complementary', { name: '预览窗格' })
  const toggle = page.getByRole('button', { name: '预览栏', exact: true })
  const close = pane.getByRole('button', { name: '关闭预览栏' })
  const file = main.getByRole('button', { name: /photo/ })
  const width = (await main.boundingBox()).width
  await file.click()
  await assertDecodedPng(page, image)
  const toggleX = (await toggle.boundingBox()).x
  await close.click()
  assert(await pane.isHidden())
  assert(await page.getByRole('separator', { name: '调整预览宽度' }).isHidden())
  assert((await main.boundingBox()).width > width)
  assert.equal(await toggle.getAttribute('aria-expanded'), 'false')
  const fullscreen = page.locator('.topbar').getByRole('button', { name: '预览全屏' })
  await fullscreen.waitFor()
  assert((await fullscreen.boundingBox()).x < toggleX)
  assert.equal((await toggle.boundingBox()).x, toggleX)
  assert.equal(await file.getAttribute('aria-pressed'), 'true')
  assert(await file.evaluate((node) => node === document.activeElement))

  await toggle.click()
  await assertDecodedPng(page, image)
  await file.dblclick()
  await pane.getByRole('button', { name: '返回列表' }).click()
  await assertDecodedPng(page, image)
  await file.dblclick()
  await close.click()
  assert(await pane.isHidden())
  await file.dblclick()
  await page.keyboard.press('Escape')
  assert(await pane.isHidden())

  await main.locator('button[data-entry-url]').filter({ hasText: 'notes' }).click()
  assert(await pane.isHidden())
  await toggle.click()
  await pane.getByRole('button', { name: '进入文件夹' }).waitFor()
  await close.click()
  assert(await pane.isHidden())
  await page.reload()
  await toggle.waitFor()
  assert.equal(await toggle.getAttribute('aria-expanded'), 'false')
})

test('pane resizing persists, depth is explicit and narrow screens return to the same row', async (t) => {
  const { page } = await openFolder(t)
  const divider = page.getByRole('separator', { name: '调整预览宽度' })
  const preview = page.getByRole('complementary', { name: '预览窗格' })
  const main = page.getByRole('main')
  const original = (await preview.boundingBox()).width
  const handle = await divider.boundingBox()
  await page.mouse.move(handle.x, handle.y + 80)
  await page.mouse.down()
  await page.mouse.move(handle.x - 60, handle.y + 80, { steps: 5 })
  await page.mouse.up()
  const wider = (await preview.boundingBox()).width
  assert(wider > original + 40)
  await page.reload()
  await divider.waitFor()
  assert.equal((await preview.boundingBox()).width, wider)
  await divider.dblclick()
  assert.equal((await preview.boundingBox()).width, original)
  await divider.press('ArrowLeft')
  assert((await preview.boundingBox()).width > original)

  const address = page.getByLabel('地址栏')
  await address.fill(origin + filePath(''))
  await address.press('Enter')
  await preview.getByLabel('展开深度').selectOption('2')
  await preview.getByRole('button', { name: '展开子目录' }).click()
  const more = main.getByRole('button', { name: /more\.txt/ })
  await more.click()
  await preview.getByText('Second document').waitFor()
  await preview.getByRole('button', { name: '下一个' }).click()
  await preview.getByRole('article').waitFor()
  await page.keyboard.press('ArrowLeft')
  await preview.getByText('Second document').waitFor()
  await page.setViewportSize({ width: 390, height: 800 })
  await preview.waitFor({ state: 'hidden' })
  await page.getByRole('button', { name: '数据源栏' }).click()
  await page.getByRole('button', { name: '关闭导航' }).click()
  await more.click()
  await preview.getByText('Second document').waitFor()
  assert(await main.isHidden())
  await preview.getByRole('button', { name: '关闭预览' }).click()
  await more.waitFor()
  assert(await more.evaluate((node) => node === document.activeElement))
  assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth))
})

test('a PDF named .jpg opens in the PDF viewer and renders its real page', async (t) => {
  const { page, responses } = await openFolder(t)
  await page.getByRole('button', { name: /document\.jpg/ }).click()
  await page.getByText('第 1 / 1 页', { exact: true }).waitFor()
  // A newly inserted canvas has no pixels until the PDF worker finishes drawing.
  await page.waitForFunction(() => {
    const canvas = document.querySelector('canvas[aria-label="第 1 页"]')
    if (!canvas) return false
    const rgba = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height).data
    return rgba.some((value, index) => index % 4 === 0 && value < 128 && rgba[index + 3] === 255)
  })
  assert(responses.some((r) => r.path === filePath(pdf) && r.range === 'bytes=0-4095' && r.status === 206))
  const width = (await page.locator('canvas').boundingBox()).width
  await page.getByRole('button', { name: '放大预览' }).click()
  await page.waitForFunction(w => document.querySelector('canvas')?.clientWidth > w, width)
  await page.keyboard.press('Escape')
  await page.waitForFunction(w => document.querySelector('canvas')?.clientWidth === Math.round(w), width)
  assert(!responses.some((r) => r.path.startsWith(modelDir)))
})

test('filters and the feed honor the preview signatures of an extensionless image and a renamed PDF', async (t) => {
  const { page } = await openFolder(t)
  page.setDefaultTimeout(6000)
  const main = page.getByRole('main')
  await main.getByRole('button', { name: /document\.jpg/ }).click()
  await page.getByText('第 1 / 1 页', { exact: true }).waitFor()
  assert.equal(await page.getByRole('button', { name: /源码|十六进制|识别格式/ }).count(), 0)
  assert.equal(await page.locator('.preview-footer').count(), 0)
  await page.getByRole('button', { name: '文件信息' }).click()
  await page.locator('.file-details').getByText(/扩展名为 .jpg|文件内容与扩展名不符/).waitFor()
  assert(await page.getByRole('button', { name: '十六进制' }).isVisible())
  await page.getByRole('button', { name: '文件信息' }).click()
  await main.getByRole('button', { name: /photo/ }).click()
  await assertDecodedPng(page, image)
  assert.equal(await page.locator('.preview-footer .view-controls').count(), 0)
  await main.getByRole('button', { name: '媒体流', exact: true }).click()
  const feed = page.getByRole('dialog', { name: '媒体流' })
  await feed.getByRole('img', { name: 'photo' }).waitFor()
  await feed.getByRole('button', { name: '播放列表' }).click()
  const list = feed.getByRole('navigation', { name: '媒体播放列表' })
  await list.getByText('photo', {exact:true}).waitFor()
  assert.equal(await list.getByText(pdf, {exact:true}).count(), 0)
  await feed.getByRole('button', { name: '退出媒体流' }).click()
  await page.getByLabel('筛选文件类型').selectOption('image')
  assert.deepEqual(await main.locator('[data-entry-url]').evaluateAll(items => items.map(e => e.title)), [image])
  await page.getByLabel('筛选文件类型').selectOption('pdf')
  assert.deepEqual(await main.locator('[data-entry-url]').evaluateAll(items => items.map(e => e.title)), [pdf])
})

test('an extensionless PNG decodes and Magika identifies it on demand from two 4 KiB ranges', async (t) => {
  const { page, responses } = await openFolder(t)
  await page.getByRole('button', { name: /photo/ }).click()
  await assertDecodedPng(page, image)
  assert(responses.some((r) => r.path === filePath(image) && r.range === 'bytes=0-4095' && r.status === 206))
  assert(!responses.some((r) => r.path.startsWith(modelDir)), 'Preview eagerly loaded Magika')

  assert.equal(await page.getByRole('button', { name: '识别格式' }).count(), 0)
  await page.getByRole('button', { name: '文件信息' }).click()
  assert(!responses.some((r) => r.path.startsWith(modelDir)))
  const start = responses.length
  await page.getByRole('button', { name: '识别格式' }).click()
  const inline = page.locator('.file-details').getByRole('status')
  await inline.getByText('PNG', { exact: true }).waitFor({ timeout: 90_000 })
  assert.equal(await page.locator('dialog[open]').count(), 0)
  assert(await page.locator('.image-frame img').isVisible())
  await inline.getByRole('button').click()
  await page.getByRole('button', { name: '识别格式' }).click()
  await inline.getByText('PNG', { exact: true }).waitFor()
  const inference = responses.slice(start)
  const { size } = await stat(join(folder, image))
  assert.deepEqual(inference.filter((r) => r.path === filePath(image)).map((r) => [r.status, r.range]), [
    [206, 'bytes=0-4095'], [206, `bytes=${size - 4096}-${size - 1}`],
  ])
  const modelRequests = inference.filter((r) => r.path.startsWith(modelDir) && r.status === 200)
  assert.deepEqual(new Set(modelRequests.map((r) => r.path.slice(modelDir.length))), new Set([
    'config.min.json', 'model.json', 'group1-shard1of1.bin',
  ]))
})

test('inline identification can retry a failed sample and stops when switching files', async (t) => {
  const { page, responses } = await openFolder(t)
  page.setDefaultTimeout(6000)
  await page.getByRole('button', { name: /photo/ }).click()
  await assertDecodedPng(page, image)
  await page.getByRole('button', { name: '文件信息' }).click()
  const details = page.locator('.file-details')
  const url = origin + filePath(image)
  await page.route(url, (route) => route.fulfill({ status: 503 }), { times: 1 })
  await details.getByRole('button', { name: '识别格式' }).click()
  await details.getByRole('alert').filter({ hasText: 'HTTP 503' }).waitFor()
  assert.equal(await page.getByRole('dialog').count(), 0)
  let pending
  await page.route(url, (route) => { pending = route })
  const request = page.waitForRequest(url)
  await details.getByRole('button', { name: '重试识别' }).click()
  await request
  await details.getByText('识别中…').waitFor()
  await page.getByRole('button', { name: /document\.jpg/ }).click()
  await page.getByText('第 1 / 1 页', { exact: true }).waitFor()
  await pending.fulfill({ status: 503 })
  await details.getByRole('button', { name: '识别格式' }).waitFor()
  assert.equal(await details.getByRole('alert').count(), 0)
  assert(!responses.some((r) => r.path.startsWith(modelDir)))
})

test('static Web decodes a mislabeled CORS image and still embeds a correctly labeled non-CORS image', async (t) => {
  const png = await readFile(fixturePath('sample.png'))
  const video = await readFile(fixturePath('video.webm'))
  const requests = []
  const files = createServer((req, res) => {
    const { url, headers } = req
    if (url !== '/ordinary.png') res.setHeader('Access-Control-Allow-Origin', origin)
    res.setHeader('X-Content-Type-Options', 'nosniff')
    if (url === '/') {
      res.setHeader('Content-Type', 'text/html; charset=utf-8')
      res.end('<h1>Index of /</h1><a href="scan.txt">scan.txt</a><a href="ordinary.png">ordinary.png</a><a href="clip.webm">clip.webm</a>')
      return
    }
    if (url === '/clip.webm') {
      requests.push({ url })
      res.writeHead(200, { 'Content-Type': 'video/webm', 'Content-Length': video.length }).end(video)
      return
    }
    if (url !== '/scan.txt' && url !== '/ordinary.png') {
      res.writeHead(404).end()
      return
    }
    res.setHeader('Content-Type', url === '/scan.txt' ? 'text/plain' : 'image/png')
    const probe = headers.range === 'bytes=0-4095'
    const body = probe ? png.subarray(0, 4096) : png
    if (probe) res.setHeader('Content-Range', `bytes 0-4095/${png.length}`)
    res.setHeader('Content-Length', body.length)
    requests.push({ url, probe, origin: headers.origin })
    res.writeHead(probe ? 206 : 200).end(body)
  })
  await new Promise((resolve, reject) => files.once('error', reject).listen(0, '127.0.0.1', resolve))
  t.after(() => new Promise((resolve, reject) => {
    files.close(error => error ? reject(error) : resolve())
    files.closeAllConnections()
  }))

  const context = await browser.newContext()
  t.after(() => context.close())
  const page = await context.newPage()
  await page.route(origin + '/view-runtime.json', route => route.fulfill({ json: { mode: 'static' } }))
  await page.goto(origin)
  await page.getByRole('button', { name: '添加位置' }).click()
  const form = page.getByRole('dialog', { name: '添加位置' })
  await form.getByLabel('目录地址').fill('http://127.0.0.1:' + files.address().port + '/')
  await form.getByRole('button', { name: '添加位置' }).click()
  await page.getByRole('button', { name: /scan\.txt/ }).click()
  await assertDecodedPng(page, 'scan.txt')
  assert.equal(await page.locator('.preview-footer .view-controls').count(), 0)
  assert(requests.some(r => r.url === '/scan.txt' && r.probe && r.origin === origin))
  await page.getByRole('button', { name: /ordinary\.png/ }).click()
  await assertDecodedPng(page, 'ordinary.png')
  assert(!requests.some(r => r.url === '/clip.webm'))
  for (const layout of ['网格视图', '瀑布流视图']) {
    await page.getByRole('button', { name: layout }).click()
    const card = page.locator('button[data-entry-url$="clip.webm"]')
    await card.locator('.video-badge').waitFor({ timeout: 5000 })
    assert.deepEqual(await card.locator('img').evaluate(async img => {
      await img.decode()
      return [img.naturalWidth, img.naturalHeight]
    }), [48, 32])
    assert.equal(await card.locator('video').count(), 0)
    assert.match(await card.locator('.video-badge').textContent(), /00:03/)
    await card.hover()
    await card.locator('video[data-ready]').waitFor()
    assert(await card.locator('video').evaluate((v) => v.muted && !v.paused))
    await page.mouse.move(1, 1)
    await card.locator('video').waitFor({ state: 'detached' })
  }
})
