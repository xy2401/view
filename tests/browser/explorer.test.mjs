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
      if (++reads > 2) return []
      const name = reads === 1 ? 'before.txt' : 'after.txt'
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
  await page.getByText('空文件夹', { exact: true }).waitFor()
  assert.equal(await page.getByText('after.txt', { exact: true }).count(), 0)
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
    if (label !== '列表视图') {
      const visible = await scroller.evaluate((e) => {
        const top = e.getBoundingClientRect().top
        return [...e.querySelectorAll('[data-entry-url]')].find(
          (b) => b.getBoundingClientRect().bottom > top,
        ).title
      })
      const anchor = scroller.locator('[title="' + visible + '"]')
      await page.getByRole('button', { name: '放大缩略图', exact: true }).click()
      await anchor.waitFor()
      await page.waitForFunction((name) => {
        const box = document.querySelector('[title="' + name + '"]')?.getBoundingClientRect()
        const scroller = document.querySelector('.file-scroll').getBoundingClientRect()
        return box && box.bottom >= scroller.top - 1 && box.top <= scroller.bottom
      }, visible)
    }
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

test('back waits for a recursive search before restoring its matched folder', async (t) => {
  const page = await explorer(t, () => {
    window.viewDesktop.list = async (url) => {
      const folder = (name) => ({ name, directory: true, url: url + name + '/' })
      if (url.endsWith('test/')) return [folder('Album')]
      if (url.endsWith('/Album/')) {
        await new Promise((resolve) => setTimeout(resolve, 80))
        return [folder('Day 2')]
      }
      return [{ name: 'notes.txt', directory: false, url: url + 'notes.txt' }]
    }
  })
  const input = page.getByLabel('搜索文件', { exact: true })
  await input.fill('day')
  await page.getByRole('button', { name: '搜索包含子目录' }).click()
  const result = page.locator('[data-entry-url][title="Album / Day 2"]')
  await result.dblclick()
  await page.getByText('notes.txt', { exact: true }).waitFor()
  await page.getByRole('button', { name: '后退', exact: true }).click()
  await result.waitFor()
  assert.equal(await input.inputValue(), 'day')
  assert.equal(await result.getAttribute('aria-pressed'), 'true')
})

test('back, forward, up and recent folders restore a virtual row, scroll position and layout', async (t) => {
  const page = await explorer(t, () => {
    window.viewDesktop.list = async (url) =>
      url.endsWith('test/')
        ? Array.from({ length: 2000 }, (_, i) => ({
            name: 'Folder ' + i,
            directory: true,
            url: url + i + '/',
          }))
        : [{ name: 'child.txt', directory: false, url: url + 'child.txt' }]
  })
  const scroll = page.locator('.file-scroll')
  const row = page.locator('[data-entry-url][title="Folder 1200"]')
  const child = page.locator('[data-entry-url][title="child.txt"]')
  const button = (name) => page.getByRole('button', { name, exact: true })
  await page.locator('button.entry-row').first().waitFor()
  await scroll.evaluate((e) => {
    e.scrollTop = 1196 * 36
  })
  await row.click()
  const top = await scroll.evaluate((e) => e.scrollTop)
  await row.dblclick()
  await child.waitFor()
  await button('网格视图').click()
  await button('后退').click()
  await row.waitFor()
  await page.waitForFunction(() => document.activeElement?.title === 'Folder 1200')
  assert.equal(await scroll.evaluate((e) => e.scrollTop), top)
  assert.equal(await button('列表视图').getAttribute('aria-pressed'), 'true')
  await page.keyboard.press('Alt+ArrowRight')
  await child.waitFor()
  assert.equal(await button('网格视图').getAttribute('aria-pressed'), 'true')
  await button('返回上一级').click()
  await row.waitFor()
  assert.equal(await row.getAttribute('aria-pressed'), 'true')
  assert.equal(await scroll.evaluate((e) => e.scrollTop), top)
  await page.reload()
  await button('浏览历史').click()
  await page.locator('.location-open').filter({ hasText: 'Folder 1200' }).click()
  await child.waitFor()
  assert.equal(await button('网格视图').getAttribute('aria-pressed'), 'true')
  await button('浏览历史').click()
  await button('清除历史').click()
  await button('确认清除').click()
  await page.getByText('暂无浏览历史').waitFor()
  assert(await button('后退').isDisabled())
})

function twoPagePdf() {
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R 4 0 R] /Count 2 >>',
    ...Array(2).fill('<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] /Resources << >> >>'),
  ]
  let data = '%PDF-1.4\n'
  const offsets = objects.map((object, i) => {
    const start = data.length
    data += i + 1 + ' 0 obj\n' + object + '\nendobj\n'
    return String(start).padStart(10, '0') + ' 00000 n \n'
  })
  const start = data.length
  return (
    data +
    'xref\n0 5\n0000000000 65535 f \n' +
    offsets.join('') +
    'trailer\n<< /Root 1 0 R /Size 5 >>\nstartxref\n' +
    start +
    '\n%%EOF\n'
  )
}

test('recent files reopen PDF pages and text/Markdown progress across refresh, and clear erases it', async (t) => {
  const page = await explorer(t, () => {
    window.viewDesktop.list = async () =>
      ['book.pdf', 'long.txt', 'notes.md'].map((name) => ({
        name,
        directory: false,
        url: location.origin + '/docs/' + name,
        fileId: 'stable-' + name,
        size: 10000,
      }))
  })
  await page.route('**/docs/*', (route) =>
    route.request().url().endsWith('.pdf')
      ? route.fulfill({ contentType: 'application/pdf', body: twoPagePdf() })
      : route.fulfill({ contentType: 'text/plain', body: 'Long paragraph\n\n'.repeat(1000) }),
  )
  const choose = (name) => page.locator('[data-entry-url]').filter({ hasText: name }).click()
  await choose('book.pdf')
  await page.getByRole('button', { name: '下一页' }).click()
  await page.getByText('第 2 / 2 页').waitFor()
  for (const name of ['long.txt', 'notes.md']) {
    await choose(name)
    const text = page.locator('.text-preview')
    await page.waitForFunction(() => document.querySelector('.text-preview')?.scrollHeight > 5000)
    await text.evaluate((el) => {
      el.scrollTop = 1800
    })
    await page.waitForFunction(() =>
      JSON.parse(localStorage.getItem('view.reading.v1') ?? '[]').some(
        (r) =>
          r.id.includes(document.querySelector('.preview-heading h2').innerText) && r.value > 0,
      ),
    )
  }
  await page.reload()
  await page.getByRole('button', { name: '浏览历史' }).click()
  await page.locator('.location-open').filter({ hasText: 'book.pdf' }).click()
  await page.getByText('第 2 / 2 页').waitFor()
  for (const name of ['long.txt', 'notes.md']) {
    await choose(name)
    await page.waitForFunction(
      () => Math.abs(document.querySelector('.text-preview')?.scrollTop - 1800) < 2,
    )
  }
  await page.getByRole('button', { name: '浏览历史' }).click()
  await page.getByRole('button', { name: '清除历史' }).click()
  await page.getByRole('button', { name: '确认清除' }).click()
  assert.equal(await page.evaluate(() => localStorage.getItem('view.reading.v1')), null)
})
