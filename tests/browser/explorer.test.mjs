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
