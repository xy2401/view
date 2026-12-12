import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readFile } from 'node:fs/promises'
import { unzipSync } from 'fflate'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright'
import { serveStatic, listen } from './static-server.mjs'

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

test('local web selection, folder navigation, offline reload and removal need no upload', async (t) => {
  const { page, calls } = await open(t)
  const sent = []
  page.on('request', (r) => {
    if (r.method() !== 'GET') sent.push(r.url())
  })
  const sample = new URL('./fixtures/magika/', import.meta.url)
  await page.getByLabel('选择本地文件夹').setInputFiles(fileURLToPath(sample))
  await file(page, 'magika_test.png').click()
  await page.locator('.image-frame img').waitFor()
  await button(page, '关闭位置 magika').click()
  await page
    .getByLabel('选择本地文件', { exact: true })
    .setInputFiles(fileURLToPath(new URL('magika_test.epub', sample)))
  await page.locator('.reader article').waitFor()
  await button(page, '保存到离线收藏').click()
  await button(page, '已保存到离线收藏').waitFor()
  assert(
    await page.evaluate(async () => !!(await caches.match(new URL('./index.html', location.href)))),
  )
  assert.deepEqual(sent, [])
  assert(!calls.some((r) => r.url.includes('magika_test.')))
  await page.context().setOffline(true)
  await page.reload()
  await button(page, '我的收藏').click()
  await page.locator('.location-open').filter({ hasText: '离线副本' }).click()
  await page.locator('.reader article').waitFor()
  await button(page, '我的收藏').click()
  await button(page, '移除离线副本 magika_test.epub').click()
  await button(page, '确认移除').click()
  await page.getByText('还没有收藏').waitFor()
  await page
    .getByLabel('选择本地文件', { exact: true })
    .setInputFiles(fileURLToPath(new URL('magika_test.png', sample)))
  await page.locator('.image-frame img').waitFor()
  await button(page, '文件信息').click()
  await button(page, '识别格式').click()
  await page
    .locator('.file-details')
    .getByText('PNG', { exact: true })
    .waitFor({ timeout: 30000 })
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
