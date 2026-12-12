import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright'
import { startSharing } from '../../apps/desktop/src/sharing/server.mjs'

const webRoot = fileURLToPath(new URL('../../apps/web/dist/', import.meta.url))

async function explorer(t, init, arg) {
  const server = await startSharing({
    host: '127.0.0.1',
    webRoot,
    getShares: () => [],
    accessKey: randomUUID(),
  })
  t.after(() => server.stop())
  const browser = await chromium.launch({ executablePath: process.env.VIEW_CHROMIUM_PATH })
  t.after(() => browser.close())
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } })
  page.setDefaultTimeout(6500)
  const errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  t.after(() => assert.deepEqual(errors, []))
  await page.addInitScript(() => {
    const root = { name: 'Documents', url: 'view-file://test/', localPath: 'D:\\Documents' }
    window.viewDesktop = {
      state: async () => ({ favorites: [root], shares: [], server: null }),
      takeOpenTarget: async () => null,
      onOpenTarget: () => () => {},
      list: () => [],
    }
  })
  await page.addInitScript(init, arg)
  await page.goto('http://127.0.0.1:' + server.port)
  await page.locator('.location-open').click()
  return page
}

test('entering a changed folder updates its expanded branch on return', async (t) => {
  const page = await explorer(t, () => {
    let reads = 0
    window.viewDesktop.list = async (url) => {
      if (url === 'view-file://test/')
        return [{ name: 'Album', directory: true, url: url + 'album/' }]
      const name = ++reads === 1 ? 'before.txt' : 'after.txt'
      return [{ name, directory: false, url: url + name }]
    }
  })
  const disclosure = page.locator('.disclosure')
  await disclosure.click()
  await page.getByText('before.txt', { exact: true }).waitFor()
  await page.locator('button.entry-row').filter({ hasText: 'Album' }).dblclick()
  await page.getByText('after.txt', { exact: true }).waitFor()
  await page.getByRole('button', { name: '返回上一级' }).click()
  await disclosure.waitFor()
  await page.getByText('after.txt', { exact: true }).waitFor()
  await disclosure.click()
  await disclosure.click()
  await page.getByText('after.txt', { exact: true }).waitFor()
  assert.equal(await page.getByText('before.txt', { exact: true }).count(), 0)
})

test('a 100,000-item folder mounts just the viewport and supports cross-window navigation in each layout', async (t) => {
  const page = await explorer(t, () => {
    localStorage.setItem('view.explorer.v1', JSON.stringify({ preview: false }))
    window.viewDesktop.list = async (url) =>
      Array.from({ length: 100000 }, (_, i) => ({
        name: i + '.png',
        directory: false,
        url: url + i,
        thumbnailUrl: 'data:image/gif;base64,R0lGODlhAQABAAD/ACwAAAAAAQABAAACADs=',
      }))
  })
  const scroller = page.locator('.file-scroll')
  const rows = scroller.locator('[data-entry-url]')
  const first = scroller.locator('[title="0.png"]')
  const last = scroller.locator('[title="99999.png"]')
  for (const [label, limit] of [
    ['列表视图', 200],
    ['网格视图', 240],
    ['瀑布流视图', 360],
  ]) {
    await page.getByRole('button', { name: label }).click()
    await first.waitFor()
    assert((await rows.count()) < limit)
    assert.equal(await last.count(), 0)
    await first.press('End')
    await last.waitFor()
    await page.waitForFunction(() => document.activeElement?.title === '99999.png')
    assert.equal(await first.count(), 0)
    assert.equal(await last.getAttribute('aria-pressed'), 'true')
    await last.press('Home')
    await first.waitFor()
    await scroller.evaluate((e) => {
      e.scrollTop = e.scrollHeight / 2
    })
    await first.waitFor({ state: 'detached' })
    await page.waitForFunction(() =>
      [...document.querySelectorAll('[data-entry-url]')].some(
        (el) => Math.abs(parseInt(el.title) - 50000) < 100,
      ),
    )
    assert((await rows.count()) < limit)
    await scroller.evaluate((e) => {
      e.scrollTop = 0
    })
    await first.waitFor()
  }
})

test('search, type filters and sorting work together and recursive search is cancellable', async (t) => {
  const page = await explorer(t, () => {
    const modified = '2025-01-02T00:00:00Z'
    window.reads = []
    window.viewDesktop.list = async (url) => {
      window.reads.push(url)
      const folder = (name) => ({ name, directory: true, url: url + name + '/' })
      const file = (name, size, modified) => ({
        name,
        size,
        modified,
        url: url + name,
        directory: false,
      })
      if (url.endsWith('/slow/')) return new Promise(() => {})
      if (url.endsWith('/Album/')) return [file('Trip 3.jpg', 32, modified), folder('slow')]
      return [
        folder('Album'),
        file('Trip 2.png', 100, modified),
        file('Trip 10.png', 50, '2026-01-02T00:00:00Z'),
        file('readme.txt'),
        file('trip.pdf', 12),
      ]
    }
  })
  const items = () =>
    page.locator('[data-entry-url]').evaluateAll((rows) => rows.map((r) => r.title))
  await page.getByRole('button', { name: '按大小排序' }).click()
  assert.deepEqual(await items(), ['Album', 'trip.pdf', 'Trip 10.png', 'Trip 2.png', 'readme.txt'])
  await page.getByRole('button', { name: '切换为降序' }).click()
  assert.deepEqual(await items(), ['Album', 'Trip 2.png', 'Trip 10.png', 'trip.pdf', 'readme.txt'])
  await page.getByLabel('排序依据').selectOption('modified')
  assert.equal((await items())[1], 'Trip 10.png')
  await page.getByLabel('筛选文件类型').selectOption('document')
  assert.deepEqual(await items(), ['trip.pdf', 'readme.txt'])
  await page.getByLabel('筛选文件类型').selectOption('image')
  await page.keyboard.press('Control+f')
  const input = page.getByLabel('搜索文件', { exact: true })
  assert(await input.evaluate((node) => document.activeElement === node))
  await input.fill('10 TRIP')
  assert.deepEqual(await items(), ['Trip 10.png'])
  assert.equal(await page.evaluate(() => window.reads.length), 1)
  await input.fill('trip')
  await page.getByRole('button', { name: '搜索包含子目录' }).click()
  await page.waitForFunction(() => window.reads.length === 3)
  await page.getByRole('button', { name: '停止搜索' }).click()
  await page
    .locator('.filter-status')
    .getByText(/已停止/)
    .waitFor()
  await input.fill('3')
  assert.deepEqual(await items(), ['Album / Trip 3.jpg'])
  await page.getByRole('button', { name: '网格视图' }).click()
  assert.deepEqual(await items(), ['Album / Trip 3.jpg'])
  await input.press('Escape')
  assert.equal((await items()).length, 5)
  await page.setViewportSize({ width: 350, height: 760 })
  assert(await page.locator('.workspace').evaluate((e) => e.scrollWidth <= e.clientWidth))
})
