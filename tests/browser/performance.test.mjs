import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright'
import { startSharing } from '../../apps/desktop/src/sharing/server.mjs'
import { fixturePath } from '../paths.mjs'
import { mockMicrophone, turnBySound } from './sound-fixture.mjs'
import { openViewerSettings } from './viewer-settings.mjs'

const png = await readFile(fixturePath('sample.png'))
const button = (page, name) => page.getByRole('button', { name, exact: true })
const entry = (page, name) => page.locator('[data-entry-url$="/' + name + '"]')
const frame = (page, name) => page.locator('.image-frame:not(.holding) img[alt="' + name + '"]')
async function album(t, { browsing = {}, layout = 'list', init, initArg, handle, restore = false, hasTouch = false } = {}) {
  const server = await startSharing({
    host: '127.0.0.1',
    webRoot: fileURLToPath(new URL('../../apps/web/dist/', import.meta.url)),
    getShares: () => [],
    accessKey: randomUUID(),
  })
  t.after(() => server.stop())
  const browser = await chromium.launch({ executablePath: process.env.VIEW_CHROMIUM_PATH })
  t.after(() => browser.close())
  const page = await browser.newPage({ viewport: { width: 1360, height: 850 }, hasTouch })
  page.setDefaultTimeout(6500)
  const errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  t.after(() => assert.deepEqual(errors, []))
  await page.route('**/album/**', async (route) => {
    const url = new URL(route.request().url())
    const response = await handle?.(url, route.request().headers().range)
    await route.fulfill({
      contentType: 'image/png',
      body: png,
      headers: { 'Cache-Control': 'no-store' },
      ...response,
    })
  })
  await page.addInitScript(
    ({ layout, browsing, restore }) => {
      const folder = { name: 'Album', url: location.origin + '/album/', localPath: 'D:/Album' }
      if (!localStorage.getItem('view.explorer.v1'))
        localStorage.setItem(
          'view.explorer.v1',
          JSON.stringify({ layout, restore, viewer: { browsing: { warm: 'off', ...browsing } } }),
        )
      window.album = folder.url
      window.photos = (url = folder.url) =>
        ['01.png', '02.png', '03.png', '04.png'].map((name) => ({
          name,
          url: url + name,
          directory: false,
          size: 7000,
          thumbnailUrl: url + name + '?thumbnail=1',
        }))
      window.viewDesktop = {
        state: async () => ({ favorites: [folder], shares: [], fileFavorites: [], server: null }),
        takeOpenTarget: async () => null,
        onOpenTarget: () => () => {},
        list: async (url) => window.photos(url),
        setThumbnailWorkers: async (count) => {
          window.workers = count
        },
      }
    },
    { layout, browsing, restore },
  )
  if (init) await page.addInitScript(init, initArg)
  await page.goto('http://127.0.0.1:' + server.port)
  await page.locator('.location-open').click()
  return page
}

test('folder overview, file menu, dark theme and workspace survive desktop reload', async (t) => {
  const page = await album(t, {
    restore: true,
    init: () => {
      window.viewDesktop.list = async (url) =>
        url === window.album
          ? [{ name: 'nested', url: url + 'nested/', directory: true }]
          : window.photos(url)
      window.viewDesktop.takeOpenTarget = async () => {
        if (sessionStorage.getItem('native') !== 'yes') return null
        sessionStorage.removeItem('native')
        return {
          folder: { name: 'nested', url: window.album + 'nested/', localPath: 'D:/Album/nested' },
          file: window.photos(window.album + 'nested/')[0],
        }
      }
    },
  })
  await page.emulateMedia({ colorScheme: 'dark' })
  await page.locator('html[data-theme=dark]').waitFor()
  await entry(page, 'nested/').click()
  await button(page, '播放此文件夹').waitFor()
  const actions = page.locator('.folder-actions')
  assert.equal((await button(actions, '进入文件夹').boundingBox()).y, (await button(actions, '展开子目录').boundingBox()).y)
  assert.match(await page.locator('.folder-overview').innerText(), /图片 4/)
  await button(page, '预览 03.png').click()
  await frame(page, '03.png').waitFor()
  await entry(page, '02.png').click({ button: 'right' })
  await page.getByRole('menu', { name: '02.png' }).getByText('02.png').waitFor()
  await page.getByRole('menuitem', { name: '打开预览' }).click()
  await frame(page, '02.png').waitFor()
  await page.reload()
  await frame(page, '02.png').waitFor()
  await page.evaluate(() => sessionStorage.setItem('native', 'yes'))
  await page.reload()
  await frame(page, '01.png').waitFor()
})

test('blank space and file menus target the current folder and the clicked item in each layout', async (t) => {
  const page = await album(t, {
    init: () => {
      const folder = { name: 'Album', url: 'view-file://test/', localPath: 'D:/Album' }
      window.viewDesktop.state = async () => ({ favorites: [folder], shares: [], fileFavorites: [] })
      window.items = ['first.txt']
      window.viewDesktop.list = async (url) =>
        window.items.map((name) => ({ name, url: url + name, directory: false }))
      window.viewDesktop.reveal = async (url, action) => { window.locationRequest = [url, action] }
    },
  })
  const menu = page.getByRole('menu')
  const action = (name) => menu.getByRole('menuitem', { name, exact: true })
  const blank = async () => {
    const rect = await page.locator('.file-scroll').boundingBox()
    await page.mouse.click(rect.x + rect.width - 24, rect.y + rect.height - 20, { button: 'right' })
    await page.getByRole('menu', { name: 'Album', exact: true }).waitFor()
    assert.equal(await menu.getByRole('menuitem').count(), 2)
    const box = await menu.boundingBox()
    assert(box.x + box.width <= page.viewportSize().width && box.y + box.height <= page.viewportSize().height)
  }
  for (const layout of ['列表视图', '网格视图', '瀑布流视图']) {
    await button(page, layout).click()
    await entry(page, 'first.txt').click({ button: 'right' })
    await action('在文件管理器中显示').click()
    assert.deepEqual(await page.evaluate(() => window.locationRequest), ['view-file://test/first.txt', 'select'])
    await blank()
    await action('在文件管理器中打开').click()
    assert.deepEqual(await page.evaluate(() => window.locationRequest), ['view-file://test/', 'openFolder'])
  }
  await page.evaluate(() => { window.items = [] })
  await entry(page, 'first.txt').click({ button: 'right' })
  await action('刷新').click()
  await page.getByText('空文件夹', { exact: true }).waitFor()
  await page.evaluate(() => { window.items = ['new.txt'] })
  await blank()
  await page.keyboard.press('ArrowDown')
  assert(await action('刷新').evaluate((element) => element === document.activeElement))
  await page.keyboard.press('Enter')
  await entry(page, 'new.txt').waitFor()
  await blank()
  await page.keyboard.press('Escape')
  assert.equal(await menu.count(), 0)
})

test('local video follows the selected order, reports the actual decoder and stops after all attempts', async (t) => {
  const page = await album(t, {
    init: () => {
      const folder = { name: 'Album', url: 'view-file://test/', localPath: 'D:/Album' }
      window.viewDesktop.state = async () => ({ favorites: [folder], shares: [], fileFavorites: [] })
      window.viewDesktop.list = async (url) =>
        ['a.webm', 'b.webm'].map((name) => ({ name, url: url + name, size: 1000, directory: false }))
      // Chromium can't load the desktop scheme in this test. Record its real
      // error alongside controlled mpv responses, without requiring a GPU.
      window.attempts = []
      document.addEventListener('error', (event) => {
        if (event.target instanceof HTMLVideoElement) window.attempts.push('browser')
      }, true)
      window.decoder = 'no'
      window.viewDesktop.nativeMedia = {
        open: async (url, muted, hover, hardware) => {
          if (hover) throw new Error('no hover')
          const name = hardware ? 'hardware' : 'software'
          window.attempts.push(name)
          if (window.decoder === 'fail') throw new Error('cannot open')
          return hardware ? window.decoder : 'no'
        },
        poll: async (id) => ({
          loaded: true, time: 0, duration: 30, sourceWidth: 1, sourceHeight: 1, width: 1, height: 1,
          hwdec: id, pixels: new Uint8Array(4),
        }),
        set: async () => {},
        close: async () => {},
      }
    },
  })
  const attempts = () => page.evaluate(() => window.attempts)
  const engine = page.getByLabel('视频播放引擎', { exact: true })
  const label = page.locator('.engine-control span')
  await entry(page, 'a.webm').click()
  await label.getByText('mpv 软解', { exact: true }).waitFor()
  assert.deepEqual(await attempts(), ['browser', 'hardware'])
  await page.evaluate(() => { window.decoder = 'd3d11va-copy' })
  await engine.selectOption('hardware')
  await label.getByText('mpv 硬解', { exact: true }).waitFor()
  assert.match(await page.locator('.engine-control').getAttribute('title'), /d3d11va-copy/)
  for (const name of ['b.webm', 'a.webm']) {
    await entry(page, name).click()
    await label.getByText('mpv 硬解', { exact: true }).waitFor()
    assert.equal(await engine.inputValue(), 'hardware')
  }
  await page.evaluate(() => { window.decoder = 'fail'; window.attempts = [] })
  await engine.selectOption('software')
  await page.locator('.media-failure').waitFor()
  assert.deepEqual(await attempts(), ['software', 'browser', 'hardware'])
  assert.equal(await engine.inputValue(), 'software')
  await page.evaluate(() => { window.decoder = 'no'; window.attempts = [] })
  await button(page, '重新加载').click()
  await label.getByText('mpv 软解', { exact: true }).waitFor()
  assert.deepEqual(await attempts(), ['browser', 'hardware'])
  assert.equal(await engine.inputValue(), 'software')
  await button(page, '设置').click()
  await openViewerSettings(page, '视频')
  await button(page, '左移 mpv 硬解').click()
  await button(page, '保存设置').click()
  await label.getByText('mpv 软解', { exact: true }).waitFor()
  await page.evaluate(() => { window.attempts = [] })
  await entry(page, 'b.webm').click()
  await page.waitForFunction(() => window.attempts.length >= 3)
  await label.getByText('mpv 软解', { exact: true }).waitFor()
  assert.deepEqual(await attempts(), ['hardware', 'browser', 'software'])
  assert.equal(await engine.inputValue(), 'auto')
})

test('video priority uses a separate horizontal row for dragging and arrow moves at all widths', async (t) => {
  const page = await album(t, {
    init: () => {
      window.viewDesktop.nativeMedia = {}
      const prefs = JSON.parse(localStorage.getItem('view.explorer.v1'))
      prefs.viewer.videoOrder = ['software', 'browser', 'hardware']
      localStorage.setItem('view.explorer.v1', JSON.stringify(prefs))
    },
  })
  const open = async () => {
    await button(page, '设置').click()
    await openViewerSettings(page, '视频')
  }
  const list = page.getByRole('list', { name: '视频播放优先级' })
  const ranking = () => list.getByRole('listitem').evaluateAll((rows) => rows.map((row) => row.ariaLabel))
  await open()
  for (const width of [1360, 780, 620, 390]) {
    await page.setViewportSize({ width, height: 760 })
    assert(await list.evaluate((node) => {
      const row = node.getBoundingClientRect()
      const heading = node.previousElementSibling.getBoundingClientRect()
      const items = Array.from(node.children, (item) => item.getBoundingClientRect())
      return row.top >= heading.bottom && Math.abs(row.left - heading.left) < 1 &&
        Math.abs(row.right - heading.right) < 1 && node.scrollWidth <= node.clientWidth &&
        items.every((item, index) => item.top === items[0].top && (!index || item.left > items[index - 1].right))
    }), 'priority order should stay on one line at ' + width + 'px')
  }
  assert.deepEqual(await ranking(), ['mpv 软解', '浏览器', 'mpv 硬解'])
  assert(await button(list, '左移 mpv 软解').isDisabled())
  assert(await button(list, '右移 mpv 硬解').isDisabled())
  await list.getByText('mpv 硬解', { exact: true }).dragTo(list.getByText('mpv 软解', { exact: true }))
  assert.deepEqual(await ranking(), ['mpv 硬解', 'mpv 软解', '浏览器'])
  await button(page, '取消').click()
  await page.setViewportSize({ width: 1360, height: 850 })
  await open()
  assert.deepEqual(await ranking(), ['mpv 软解', '浏览器', 'mpv 硬解'])
  await button(list, '右移 mpv 软解').press('Enter')
  await button(page, '保存设置').click()
  await open()
  assert.deepEqual(await ranking(), ['浏览器', 'mpv 软解', 'mpv 硬解'])
  await button(page, '恢复本页默认值').click()
  assert.deepEqual(await ranking(), ['浏览器', 'mpv 硬解', 'mpv 软解'])
  await button(list, '左移 mpv 软解').click()
  assert.equal(await button(page, '保存设置').count(), 0)
})

test('preview heading keeps file details on one line and leaves actions visible in narrow panes', async (t) => {
  const names = ['FEN04187 2.jpg', 'long-filename-'.repeat(12) + '.jpg']
  const page = await album(t, {
    initArg: names,
    init: (names) => {
      window.viewDesktop.list = async (url) => names.map((name) => ({
        name, url: url + encodeURIComponent(name), directory: false, size: Math.round(32.2 * 1024 ** 2),
      }))
    },
  })
  const heading = page.locator('.preview-heading')
  const title = heading.locator('h2')
  const details = heading.locator('.heading-text small')
  async function checkRow() {
    const box = await heading.boundingBox()
    const name = await title.boundingBox()
    const info = await details.boundingBox()
    assert.equal(box.height, box.width < 860 ? 76 : 40)
    assert(name.y + name.height <= box.y + 40)
    const close = await button(heading, '关闭预览栏').boundingBox()
    assert(close.y + close.height <= box.y + 40)
    assert(name.x + name.width <= info.x && Math.abs(name.y - info.y) < 6)
    assert(await heading.evaluate((el) => el.scrollWidth <= el.clientWidth))
    assert(await button(heading, '关闭预览栏').isVisible())
  }
  await entry(page, encodeURIComponent(names[0])).click()
  await frame(page, names[0]).waitFor()
  await checkRow()
  assert.equal(await details.innerText(), '图片 · 32.2 MB')
  assert(await title.evaluate((el) => el.scrollWidth <= el.clientWidth))
  await button(heading, '放大预览').click()
  await checkRow()
  await button(heading, '返回列表').click()
  await page.addStyleTag({ content: '.inspector { width: 320px }' })
  await checkRow()
  assert.equal(await details.innerText(), '32.2 MB')
  assert.equal(await details.getAttribute('title'), '图片 · 32.2 MB')
  await entry(page, names[1]).click()
  await frame(page, names[1]).waitFor()
  await checkRow()
  assert.equal(await title.getAttribute('title'), names[1])
  assert(await title.evaluate((el) => el.scrollWidth > el.clientWidth))
})

test('desktop chrome stays compact and image navigation shares the toolbar in every pane size', async (t) => {
  const page = await album(t, { layout: 'masonry' })
  await page.setViewportSize({ width: 1920, height: 1080 })
  await entry(page, '01.png').click()
  await frame(page, '01.png').waitFor()
  const tools = page.getByRole('toolbar', { name: '图片工具' })
  const height = async (selector) => (await page.locator(selector).boundingBox()).height
  assert.equal(await height('.topbar'), 40)
  assert.equal(await height('.directory-toolbar'), 36)
  assert.equal(await height('.statusbar'), 24)
  assert.equal(await height('.file-scroll'), 980)
  assert.equal(await height('.preview-heading'), 40)
  assert.equal(await height('.image-frame'), 976)
  assert.equal(await page.locator('.preview-footer').count(), 0)
  assert.equal(await tools.locator('.steps span').textContent(), '1 / 4')
  assert(await button(tools, '上一个').isDisabled())
  for (const width of [560, 430, 320, 268]) {
    const style = await page.addStyleTag({ content: '.inspector { width: ' + width + 'px }' })
    assert.equal((await tools.boundingBox()).height, 36)
    assert(await tools.evaluate((el) => el.scrollWidth <= el.clientWidth))
    const first = await button(tools, '缩小').boundingBox()
    const last = await button(tools, '下一个').boundingBox()
    assert.equal(first.y, last.y)
    await style.evaluate((el) => el.remove())
  }
  await button(tools, '下一个').click()
  await frame(page, '02.png').waitFor()
  await button(page, '放大预览').click()
  assert.equal(await height('.image-frame'), 1040)
  assert.equal(await tools.locator('.steps span').textContent(), '2 / 4')
  await button(tools, '上一个').click()
  await frame(page, '01.png').waitFor()
})

test('touch preview never clips the image controls or file navigation', async (t) => {
  const page = await album(t, { hasTouch: true })
  await entry(page, '01.png').dblclick()
  await frame(page, '01.png').waitFor()
  const tools = page.getByRole('toolbar', { name: '图片工具' })
  for (const width of [860, 390, 320, 268]) {
    await page.setViewportSize({ width, height: 720 })
    assert(await tools.evaluate((el) => el.scrollWidth <= el.clientWidth))
    const next = await button(tools, '下一个').boundingBox()
    assert(next.x + next.width <= width)
  }
  await button(tools, '下一个').tap()
  await frame(page, '02.png').waitFor()
})

test('fitted photos stay inside a fractional split pane after zoom and rotation', async (t) => {
  const page = await album(t)
  await page.addStyleTag({ content: '.image-frame { width: 420.625px }' })
  await entry(page, '01.png').click()
  await frame(page, '01.png').waitFor()
  async function fits() {
    const frame = await page.locator('.image-frame').boundingBox()
    const canvas = await page.locator('.image-canvas').boundingBox()
    assert(canvas.width <= frame.width && canvas.height <= frame.height)
    assert(Math.min(frame.width - canvas.width, frame.height - canvas.height) < 0.05)
  }
  await fits()
  await button(page, '放大').click()
  await button(page, '适应窗口').click()
  await fits()
  await button(page, '旋转 90°').click()
  await fits()
})

test('the fit button toggles 100% in the pane, expanded preview and fullscreen', async (t) => {
  const page = await album(t)
  await entry(page, '01.png').click()
  const image = frame(page, '01.png')
  await image.waitFor()
  const fit = button(page, '适应窗口')
  const actual = button(page, '原始尺寸')
  const canvas = page.locator('.image-canvas')
  const pane = page.locator('.image-frame')
  const checkActual = async () => {
    assert.equal(await actual.innerText(), '100%')
    assert.equal(await actual.getAttribute('aria-pressed'), 'true')
    assert.equal(await fit.getAttribute('aria-pressed'), 'false')
    assert.equal((await canvas.boundingBox()).width, 960)
  }
  const checkFit = async () => {
    assert.equal(await fit.getAttribute('aria-pressed'), 'true')
    assert.equal(await actual.getAttribute('aria-pressed'), 'false')
    const box = await pane.boundingBox()
    const expected = Math.min(box.width / 960, box.height / 540)
    assert(Math.abs((await canvas.boundingBox()).width - expected * 960) < 0.1)
  }
  await checkFit()
  await fit.click()
  await checkActual()
  const area = await pane.boundingBox()
  const zoomed = await canvas.boundingBox()
  assert(Math.abs(area.x + area.width / 2 - zoomed.x - zoomed.width / 2) < 2)
  await page.keyboard.press('1')
  await checkActual()
  await fit.click()
  await page.keyboard.press('0')
  await checkFit()
  await button(page, '放大').click()
  await fit.click()
  await checkFit()
  await actual.click()
  await checkActual()
  await actual.click()
  await checkFit()
  // Explicit fit follows the viewer even when the next image could open at 100%.
  await entry(page, '02.png').dblclick()
  await page.getByRole('dialog', { name: '预览 02.png' }).waitFor()
  await frame(page, '02.png').waitFor()
  await page.waitForFunction(() => document.querySelector('.image-canvas').offsetWidth > 960)
  await checkFit()
  await fit.click()
  await checkActual()
  await button(page, '预览全屏').click()
  await page.getByRole('toolbar', { name: '全屏操作' }).waitFor()
  await page.locator('.fullscreen-toolbar [aria-label="适应窗口"][aria-pressed=true]').waitFor()
  await checkFit()
  await fit.click()
  await checkActual()
  await fit.click()
  await checkFit()
  await button(page, '退出预览全屏').click()
  await button(page, '返回列表').waitFor()
  await checkActual()
})

test('photo rotation and independent pane and fullscreen zoom follow the viewer across files', async (t) => {
  const page = await album(t)
  async function check(name, percent) {
    const image = frame(page, name)
    await image.waitFor()
    assert.match(await image.getAttribute('style'), /rotate\(90deg\)/)
    assert.equal(await button(page, '原始尺寸').innerText(), percent + '%')
    assert.equal((await image.boundingBox()).width, 540 * percent / 100)
  }
  await entry(page, '01.png').click()
  await frame(page, '01.png').waitFor()
  await button(page, '旋转 90°').click()
  await button(page, '原始尺寸').click()
  await button(page, '放大').click()
  await entry(page, '02.png').click()
  await check('02.png', 125)
  await button(page, '预览全屏').click()
  const bar = page.getByRole('toolbar', { name: '全屏操作' })
  await button(bar, '原始尺寸').click()
  await button(bar, '缩小').click()
  await button(bar, '下一个').click()
  await check('03.png', 80)
  await button(bar, '退出预览全屏').click()
  await button(page, '预览全屏').waitFor()
  await check('03.png', 125)
  await page.reload()
  await page.locator('.location-open').click()
  await entry(page, '04.png').click()
  await check('04.png', 125)
})

test('image zoom anchors, touch pinch and fullscreen filmstrip navigate reliably', async (t) => {
  const page = await album(t)
  await entry(page, '01.png').click()
  const photo = frame(page, '01.png')
  await photo.waitFor()
  const rect = await photo.boundingBox()
  const x = Math.round(rect.x + rect.width * 0.67)
  const y = Math.round(rect.y + rect.height / 2)
  await page.mouse.dblclick(x, y)
  await page.waitForFunction(
    (w) => document.querySelector('.image-canvas').offsetWidth > w * 1.8,
    rect.width,
  )
  const enlarged = await photo.boundingBox()
  if (enlarged.width > (await page.locator('.image-frame').evaluate((n) => n.clientWidth)))
    assert(Math.abs((x - enlarged.x) / enlarged.width - 0.67) < 0.03)
  await page.mouse.dblclick(x, y)
  await page.locator('button[aria-label="适应窗口"][aria-pressed=true]').waitFor()
  const client = await page.context().newCDPSession(page)
  await client.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 })
  async function pinch(x, y) {
    for (const [type, distance] of [
      ['touchStart', 20],
      ['touchMove', 40],
      ['touchMove', 55],
      ['touchEnd', 0],
    ]) {
      await client.send('Input.dispatchTouchEvent', {
        type,
        touchPoints: distance
          ? [
              { id: 1, x: x - distance, y },
              { id: 2, x: x + distance, y },
            ]
          : [],
      })
    }
  }
  await pinch(x, y)
  await page.waitForFunction(
    (w) => document.querySelector('.image-canvas').offsetWidth > w * 2.3,
    rect.width,
  )
  await button(page, '预览全屏').click()
  await button(page, '跳到 04.png').click()
  await frame(page, '04.png').waitFor()
  await button(page, '退出预览全屏').click()
  await page.locator('.filmstrip').waitFor({ state: 'detached' })

  await button(page, '媒体流').click()
  const active = page.locator('.feed-slide[aria-hidden=false] img')
  await active.waitFor()
  await active.evaluate((img) => img.decode())
  const before = await active.boundingBox()
  const name = await active.getAttribute('alt')
  const cx = Math.round(before.x + before.width / 2)
  const cy = Math.round(before.y + before.height / 2)
  await pinch(cx, cy)
  await page.waitForFunction(
    (w) =>
      document.querySelector('.feed-slide[aria-hidden=false] img')?.getBoundingClientRect().width >
      w * 2.3,
    before.width,
  )
  assert.equal(await active.getAttribute('alt'), name)
  await page.mouse.dblclick(cx, cy)
  assert.equal((await active.boundingBox()).width, before.width)
  assert.equal(await active.getAttribute('alt'), name)
})

test('expanded preview turns images over the photo or margin and scrolls a zoomed image', async (t) => {
  const page = await album(t)
  await page.setViewportSize({ width: 1360, height: 600 })
  await entry(page, '02.png').click()
  await button(page, '放大预览').click()
  const preview = page.getByRole('dialog', { name: /^预览 / })
  const area = preview.locator('.image-frame:not(.holding)')
  await frame(page, '02.png').hover()
  await page.mouse.wheel(0, 120)
  await frame(page, '03.png').waitFor()
  assert.equal(await page.evaluate(() => !!document.fullscreenElement), false)
  await area.hover({ position: { x: 10, y: 100 } })
  await page.mouse.wheel(0, -120)
  await frame(page, '02.png').waitFor()
  await frame(page, '02.png').hover()
  await page.keyboard.down('Control')
  await page.mouse.wheel(0, -120)
  await page.keyboard.up('Control')
  await page.waitForFunction(() => {
    const image = document.querySelector('.image-frame')
    return image && image.scrollHeight > image.clientHeight + 1
  })
  const start = await area.evaluate((node) => node.scrollTop)
  await page.mouse.wheel(0, 120)
  await page.waitForFunction((top) => document.querySelector('.image-frame')?.scrollTop > top, start)
  assert(await frame(page, '02.png').isVisible())
  await button(preview, '适应窗口').click()
  await frame(page, '02.png').hover()
  await page.mouse.wheel(0, 120)
  await frame(page, '03.png').waitFor()
  await button(preview, '返回列表').click()
  await page.locator('.entry-row.selected[data-entry-url$="/03.png"]').waitFor()
})

test('picture navigation buttons stay put at 9, 10 and 100 of 300 in single and paired views', async (t) => {
  const page = await album(t, {
    browsing: { ahead: 0 },
    init: () => {
      window.viewDesktop.list = async (url) => Array.from({ length: 300 }, (_, index) => {
        const name = String(index + 1).padStart(3, '0') + '.png'
        return { name, url: url + name, directory: false }
      })
    },
  })
  const tools = page.getByRole('toolbar', { name: '图片工具' })
  const counter = tools.locator('.steps span')
  const previous = button(tools, '上一个')
  const next = button(tools, '下一个')
  const pair = button(tools, '双页阅读')
  const positions = async (range) => {
    for (const number of range.split('–')) await frame(page, number.padStart(3, '0') + '.png').waitFor()
    assert.equal(await counter.textContent(), range + ' / 300')
    assert(await counter.evaluate((node) => node.clientWidth > 0 && node.scrollWidth <= node.clientWidth))
    return Promise.all([pair, previous, next].map((control) => control.boundingBox()))
  }
  await entry(page, '009.png').click()
  const single = await positions('9')
  await next.click()
  assert.deepEqual(await positions('10'), single)
  // Scroll the virtual list near the hundredth file without changing the order.
  await page.locator('.file-scroll').evaluate((el) => {
    el.scrollTop = el.querySelector('.file-bands').getBoundingClientRect().height * 0.3
  })
  await entry(page, '099.png').click()
  assert.deepEqual(await positions('99'), single)
  await next.click()
  assert.deepEqual(await positions('100'), single)
  await pair.click()
  const paired = await positions('100–101')
  await previous.click()
  assert.deepEqual(await positions('98–99'), paired)
  await page.locator('.file-scroll').evaluate((el) => { el.scrollTop = 0 })
  await entry(page, '009.png').click()
  assert.deepEqual(await positions('8–9'), paired)
  await next.click()
  assert.deepEqual(await positions('10–11'), paired)
  for (const width of [860, 450, 390, 320, 268]) {
    const style = await page.addStyleTag({ content: '.inspector { width: ' + width + 'px }' })
    const boxes = await positions('10–11')
    assert(await page.locator('.preview-heading').evaluate((el) => el.scrollWidth <= el.clientWidth))
    await previous.click()
    assert.deepEqual(await positions('8–9'), boxes)
    await next.click()
    await positions('10–11')
    if (width === 268) {
      const more = button(tools, '更多图片工具')
      await more.click()
      await button(tools, '透明背景棋盘格').click()
      assert.equal(await more.getAttribute('aria-expanded'), 'false')
      await more.click()
      assert.equal(await button(tools, '透明背景棋盘格').getAttribute('aria-pressed'), 'true')
      await page.keyboard.press('Escape')
      assert.equal(await more.getAttribute('aria-expanded'), 'false')
    }
    await style.evaluate((el) => el.remove())
  }
})

test('the image toolbar shares pairs across pane, expanded and fullscreen views independently of comics', async (t) => {
  const page = await album(t, {
    browsing: { ahead: 0 },
    init: () => {
      window.viewDesktop.list = async (url) => url === window.album
        ? [
            { name: 'Comic', url: url + 'Comic/', directory: true },
            ...window.photos(url),
            { name: '02a.webm', url: url + '02a.webm', directory: false },
            { name: '05.png', url: url + '05.png', directory: false },
          ]
        : window.photos(url).map((photo) => ({ ...photo, archiveMember: true }))
    },
  })
  const tools = page.getByRole('toolbar', { name: '图片工具' })
  const pair = button(tools, '双页阅读')
  const show = (...numbers) => page.waitForFunction((pages) => {
    const images = [...document.querySelectorAll('.image-frame:not(.holding) img')]
    return images.length === pages.length && images.every((img, i) => img.alt === '0' + pages[i] + '.png')
  }, numbers)
  await entry(page, '03.png').click()
  await show(3)
  assert.equal(await pair.getAttribute('aria-pressed'), 'false')
  await pair.click()
  await show(2, 3)
  assert.equal(await tools.locator('.steps span').textContent(), '2–3 / 5')
  await button(tools, '上一个').click()
  await show(1)
  await button(tools, '下一个').click()
  await show(2, 3)
  await button(tools, '下一个').click()
  await show(4, 5)
  assert(await button(tools, '下一个').isDisabled())

  // Opening the right page directly must keep that file as the target.
  await entry(page, '03.png').dblclick()
  await button(page, '返回列表').waitFor()
  await show(2, 3)
  assert.equal(await pair.getAttribute('aria-pressed'), 'true')
  await pair.click()
  await show(3)
  await pair.click()
  await show(2, 3)
  await button(page, '预览全屏').click()
  await show(2, 3)
  await button(page, '退出预览全屏').click()
  await show(2, 3)
  await button(page, '返回列表').click()
  await show(2, 3)
  await page.locator('.entry-row.selected[data-entry-url$="/03.png"]').waitFor()
  await entry(page, 'Comic/').dblclick()
  await entry(page, 'Comic/03.png').click()
  await show(3)
  assert.equal(await pair.getAttribute('aria-pressed'), 'false')
  await button(page, '返回上一级').click()
  await entry(page, '03.png').click()
  await show(2, 3)
  assert.equal(await pair.getAttribute('aria-pressed'), 'true')
})

test('image spreads keep the selected scan, crop asymmetrical borders and use a fixed gap across zooms', async (t) => {
  const page = await album(t, { browsing: { ahead: 0 } })
  const scan = await page.evaluate(() => {
    const canvas = document.createElement('canvas')
    canvas.width = 440
    canvas.height = 620
    const ctx = canvas.getContext('2d')
    ctx.fillStyle = 'white'
    ctx.fillRect(0, 0, 440, 620)
    ctx.fillStyle = '#184d7f'
    ctx.fillRect(48, 75, 240, 400)
    return canvas.toDataURL().split(',')[1]
  })
  await page.route('**/album/*.png*', (route) =>
    route.fulfill({ contentType: 'image/png', body: Buffer.from(scan, 'base64') }))
  const panel = page.getByRole('dialog', { name: '设置', exact: true })
  const openSettings = async () => {
    await button(page, '设置').click()
    await openViewerSettings(page, '图片')
  }
  const show = (...pages) => page.waitForFunction((numbers) => {
    const images = [...document.querySelectorAll('.image-frame:not(.holding) img')]
    return images.length === numbers.length && images.every((img, i) => img.alt === '0' + numbers[i] + '.png')
  }, pages)
  const checkGap = (gap, ratio) => page.waitForFunction(([gap, ratio]) => {
    const clips = document.querySelectorAll('.image-frame:not(.holding) .photo-crop')
    if (clips.length !== 2) return false
    const [a, b] = [...clips].map((el) => el.getBoundingClientRect())
    return a.width > 0 && Math.abs(a.width / a.height - ratio) < 0.001 &&
      Math.abs(b.left - a.right - gap) < 0.05
  }, [gap, ratio])
  await entry(page, '03.png').click()
  await show(3)
  await openSettings()
  const gap = panel.getByLabel('图片 双页面间距')
  const toggle = (name) => panel.getByRole('switch', { name: '图片 ' + name, exact: true })
  assert.equal(await gap.inputValue(), '0')
  assert.equal(await toggle('封面独立显示').getAttribute('aria-checked'), 'true')
  assert.equal(await toggle('自动裁剪白边').getAttribute('aria-checked'), 'false')
  await toggle('双页阅读').click()
  await toggle('自动裁剪白边').click()
  await button(panel, '保存设置').click()
  await show(2, 3)
  await checkGap(0, 0.6)
  await button(page, '预览全屏').click()
  await show(2, 3)
  await checkGap(0, 0.6)
  // Both scans are solid blue inside their borders. A gap or a blended
  // sample from either white margin would be visible at this boundary.
  const sharp = createRequire(new URL('../../apps/desktop/package.json', import.meta.url))('sharp')
  const clip = await page.locator('.photo-crop').first().boundingBox()
  const seam = await page.screenshot({ clip: {
    x: Math.floor(clip.x + clip.width) - 3, y: Math.floor(clip.y + clip.height / 2), width: 6, height: 1,
  } })
  const pixels = await sharp(seam).removeAlpha().raw().toBuffer()
  assert(pixels.every((value, i) => Math.abs(value - [24, 77, 127][i % 3]) <= 2))
  await button(page, '上一个').click()
  await show(1)
  await button(page, '下一个').click()
  await show(2, 3)
  await button(page, '退出预览全屏').click()
  await show(2, 3)
  await checkGap(0, 0.6)

  await openSettings()
  await gap.fill('14')
  await toggle('封面独立显示').click()
  await button(panel, '保存设置').click()
  await show(1, 2)
  await checkGap(14, 0.6)
  await button(page, '预览全屏').click()
  await show(1, 2)
  await checkGap(14, 0.6)
  await button(page, '旋转 90°').click()
  await checkGap(14, 1 / 0.6)
  await button(page, '放大').click()
  await page.waitForFunction(() => document.querySelector('.image-frame').scrollWidth > innerWidth)
  await checkGap(14, 1 / 0.6)
  await button(page, '双页阅读').click()
  await show(2)
  assert.equal(await page.locator('.photo-crop').count(), 0)
  await button(page, '退出预览全屏').click()
  await show(2)
  assert.equal(await page.locator('.photo-crop').count(), 0)
  await openSettings()
  assert.equal(await gap.inputValue(), '14')
  await button(panel, '恢复本页默认值').click()
  assert.equal(await gap.inputValue(), '0')
  assert.equal(await toggle('封面独立显示').getAttribute('aria-checked'), 'true')
  assert.equal(await toggle('自动裁剪白边').getAttribute('aria-checked'), 'false')
})

test('fullscreen wheel and facing scans share page boundaries, zoom and filmstrip alignment', async (t) => {
  const page = await album(t, {
    browsing: { ahead: 0 },
    init: () => {
      localStorage.setItem('view.viewer.v1.image', JSON.stringify({ cover: false }))
      window.viewDesktop.list = async (url) =>
        ['01.png', '02.png', '02a.webm', '03.png', '04.png', '05.png'].map((name) => ({
          name,
          url: url + name,
          directory: false,
          thumbnailUrl: url + name + '?thumbnail=1',
        }))
    },
  })
  const scans = await page.evaluate(() => {
    return [1, 2, 3, 4, 5].map((n) => {
      const canvas = document.createElement('canvas')
      canvas.width = n % 2 ? 560 : 375
      canvas.height = n % 2 ? 800 : 500
      const ctx = canvas.getContext('2d')
      ctx.fillStyle = n % 2 ? '#f9f4e9' : '#fdfbf5'
      ctx.fillRect(0, 0, canvas.width, canvas.height)
      ctx.font = 'bold 52px serif'
      ctx.fillStyle = '#26344c'
      ctx.fillText(String(n), 42, 74)
      return canvas.toDataURL().split(',')[1]
    })
  })
  await page.route('**/album/*.png*', (route) => {
    const number = Number(new URL(route.request().url()).pathname.slice(-6, -4))
    return route.fulfill({
      contentType: 'image/png',
      body: Buffer.from(scans[number - 1], 'base64'),
    })
  })
  const show = (...numbers) =>
    page.waitForFunction((expected) => {
      const images = document.querySelectorAll('.image-frame:not(.holding) img')
      return (
        images.length === expected.length &&
        expected.every((n, i) => images[i].alt === '0' + n + '.png')
      )
    }, numbers)
  const bar = page.locator('.fullscreen-toolbar')
  const pair = button(bar, '双页阅读')
  const strip = page.locator('.filmstrip')
  const area = page.locator('.image-frame:not(.holding)')
  await entry(page, '01.png').click()
  await show(1)
  assert.equal(await button(page, '双页阅读').getAttribute('aria-pressed'), 'false')
  await button(page, '预览全屏').click()
  await pair.waitFor()
  await page.mouse.move(600, 310)
  await page.mouse.wheel(0, 120)
  await show(2)
  await page.mouse.wheel(0, -120)
  await show(1)
  await pair.click()
  await show(1, 2)
  const left = await frame(page, '01.png').boundingBox()
  const right = await frame(page, '02.png').boundingBox()
  assert.equal(left.height, page.viewportSize().height)
  assert.equal(left.height, right.height)
  assert(Math.abs(right.x - left.x - left.width) < 0.1)
  assert.equal(await strip.locator('[data-facing]').getAttribute('title'), '02.png')
  assert.equal(await button(strip, '跳到 02a.webm').count(), 0)
  await page.mouse.move(640, 310)
  await page.mouse.wheel(0, 120)
  await show(3, 4)
  await button(bar, '下一个').click()
  await show(5)
  assert(await button(bar, '下一个').isDisabled())
  await page.keyboard.press('ArrowLeft')
  await show(3, 4)
  await button(strip, '跳到 02.png').click()
  await show(2, 3)
  await page.keyboard.press('PageUp')
  await show(1)
  await page.keyboard.press('PageDown')
  await show(2, 3)
  await button(bar, '下一个').click()
  await show(4, 5)
  assert(await button(bar, '下一个').isDisabled())
  await page.mouse.move(640, 310)
  await page.keyboard.down('Control')
  await page.mouse.wheel(0, -120)
  await page.keyboard.up('Control')
  await page.waitForFunction(
    () => document.querySelector('.image-frame').scrollHeight > innerHeight,
  )
  const y = await area.evaluate((node) => node.scrollTop)
  await page.mouse.wheel(0, 100)
  await page.waitForFunction((top) => document.querySelector('.image-frame').scrollTop > top, y)
  await show(4, 5)
  await button(bar, '适应窗口').click()
  await button(bar, '旋转 90°').click()
  await page.waitForFunction(() =>
    [...document.querySelectorAll('.image-frame img')].every((img) =>
      img.style.transform.includes('90deg'),
    ),
  )
  assert(
    await area.evaluate(
      (node) => node.scrollWidth === node.clientWidth && node.scrollHeight === node.clientHeight,
    ),
  )
  await button(bar, '放大').click()
  await page.waitForFunction(() => document.querySelector('.image-frame').scrollWidth > innerWidth)
  const x = await area.evaluate((node) => node.scrollLeft)
  await page.mouse.move(640, 310)
  await page.mouse.wheel(0, 80)
  await page.waitForFunction((left) => document.querySelector('.image-frame').scrollLeft > left, x)
  await show(4, 5)
  await pair.click()
  await show(4)
  assert.equal(await pair.getAttribute('aria-pressed'), 'false')
  await pair.click()
  await show(4, 5)
  await button(bar, '退出预览全屏').click()
  await show(4, 5)
  await button(page, '预览全屏').click()
  await show(4, 5)
  assert.equal(await pair.getAttribute('aria-pressed'), 'true')
  await pair.click()
  assert.equal(await pair.getAttribute('aria-pressed'), 'false')
  await button(strip, '跳到 05.png').click()
  await show(5)
  await pair.click()
  await show(4, 5)
})

test('turning a spread waits for the right page and slideshow advances by two', async (t) => {
  const blocked = Promise.withResolvers()
  const page = await album(t, {
    browsing: { ahead: 0, seconds: 2 },
    init: () => localStorage.setItem('view.viewer.v1.image', JSON.stringify({ cover: false })),
    handle: async (url, range) => {
      if (url.pathname.endsWith('/04.png') && !url.search && !range) await blocked.promise
    },
  })
  t.after(() => blocked.resolve())
  await entry(page, '01.png').click()
  await frame(page, '01.png').waitFor()
  await button(page, '预览全屏').click()
  const toolbar = page.locator('.fullscreen-toolbar')
  await button(toolbar, '双页阅读').click()
  await frame(page, '02.png').waitFor()
  const nodes = await page.evaluateHandle(() => [
    ...document.querySelectorAll('.image-frame img, .fullscreen-toolbar, .filmstrip'),
  ])
  const rects = () =>
    page
      .locator('.image-frame img')
      .evaluateAll((items) => items.map((el) => el.getBoundingClientRect().toJSON()))
  const before = await rects()
  await button(toolbar, '播放幻灯片').click()
  await page.locator('.holding img[alt="02.png"]').waitFor()
  assert.deepEqual(await rects(), before)
  assert(await nodes.evaluate((items) => items.every((el) => el.isConnected)))
  blocked.resolve()
  await frame(page, '04.png').waitFor()
  assert(await frame(page, '03.png').isVisible())
  await frame(page, '01.png').waitFor()
  assert(await frame(page, '02.png').isVisible())
  await page.mouse.move(600, 320)
  await button(toolbar, '暂停幻灯片').click()
})

test('a broken facing page leaves the left scan and next spread available', async (t) => {
  const page = await album(t, {
    browsing: { ahead: 0 },
    init: () => localStorage.setItem('view.viewer.v1.image', JSON.stringify({ cover: false })),
    handle: (url) => {
      if (url.pathname.endsWith('/02.png') && !url.search) return { status: 404, body: 'broken' }
    },
  })
  await entry(page, '01.png').click()
  await frame(page, '01.png').waitFor()
  await button(page, '预览全屏').click()
  const toolbar = page.locator('.fullscreen-toolbar')
  await button(toolbar, '双页阅读').click()
  await page.getByText('右页加载失败').waitFor()
  assert(await frame(page, '01.png').isVisible())
  await button(toolbar, '下一个').click()
  await frame(page, '04.png').waitFor()
  assert(await frame(page, '03.png').isVisible())
  assert.equal(await page.getByText('右页加载失败').count(), 0)
})

test('fullscreen filmstrip and toolbar positions persist separately for each viewer', async (t) => {
  const page = await album(t, {
    init: () => {
      window.viewDesktop.list = async (url) =>
        Array.from({ length: 60 }, (_, i) => {
          const name = 'photo-' + String(i + 1).padStart(2, '0') + '.png'
          return { name, url: url + name, directory: false }
        })
    },
  })
  await entry(page, 'photo-01.png').click()
  await frame(page, 'photo-01.png').waitFor()
  await button(page, '预览全屏').click()
  const strip = page.locator('.filmstrip')
  const picker = page.getByRole('combobox', { name: '全屏胶卷栏' })
  const horizontal = await strip.boundingBox()
  assert(horizontal.width > horizontal.height)
  assert.equal(await picker.inputValue(), 'bottom')
  await picker.selectOption('right')
  const vertical = await strip.boundingBox()
  const next = await button(page, '下一个').boundingBox()
  assert(vertical.height > vertical.width && next.x + next.width < vertical.x)
  await strip.hover()
  await page.mouse.wheel(0, 1840)
  const target = button(page, '跳到 photo-30.png')
  await target.click()
  await frame(page, 'photo-30.png').waitFor()
  const current = await target.boundingBox()
  assert(Math.abs(current.y + current.height / 2 - vertical.y - vertical.height / 2) < 1)
  assert((await strip.locator('button').count()) < 30)

  await picker.selectOption('hidden')
  await strip.waitFor({ state: 'detached' })
  await page.keyboard.press('ArrowRight')
  await frame(page, 'photo-31.png').waitFor()
  await button(page, '退出预览全屏').click()
  await page.reload()
  await button(page, '设置').click()
  await openViewerSettings(page, '媒体流')
  await button(page, '恢复本页默认值').click()
  await openViewerSettings(page, '图片')
  assert.equal(await picker.inputValue(), 'hidden')
  await button(page, '恢复本页默认值').click()
  assert.equal(await picker.inputValue(), 'bottom')
  await picker.selectOption('right')
  const toolbar = page.getByLabel('全屏工具栏', { exact: true })
  await openViewerSettings(page, '视频')
  assert.equal(await picker.inputValue(), 'bottom')
  await toolbar.selectOption('top')
  await openViewerSettings(page, 'PDF')
  assert.equal(await picker.count(), 0)
  assert.equal(await toolbar.inputValue(), 'bottom')
  await openViewerSettings(page, '图片')
  assert.equal(await toolbar.inputValue(), 'bottom')
  assert.equal(await picker.inputValue(), 'right')
  await button(page, '保存设置').click()

  await page.locator('.location-open').click()
  await button(page, '媒体流').click()
  const feed = page.getByRole('dialog', { name: '媒体流' })
  await button(feed, '预览全屏').click()
  assert.equal(await picker.inputValue(), 'bottom')
  assert.equal(await toolbar.inputValue(), 'bottom')
  await button(feed, '跳到 photo-04.png').click()
  await feed.locator('.feed-slide[aria-hidden=false] img[alt="photo-04.png"]').waitFor()
  await picker.selectOption('hidden')
  await strip.waitFor({ state: 'detached' })
  await picker.selectOption('bottom')
  await strip.locator('[aria-current=true][title="photo-04.png"]').waitFor()
  assert.deepEqual(await strip.boundingBox(), horizontal)
  await button(feed, '退出预览全屏').click()
  await button(feed, '退出媒体流').click()
  await entry(page, 'photo-01.png').click()
  await button(page, '预览全屏').click()
  assert.equal(await picker.inputValue(), 'right')
})

test('one fullscreen toolbar supports four edges, hiding and temporary access', async (t) => {
  const page = await album(t)
  await entry(page, '01.png').click()
  await frame(page, '01.png').waitFor()
  await button(page, '预览全屏').click()
  const bar = page.getByRole('toolbar', { name: '全屏操作' })
  const toolbar = page.getByLabel('全屏工具栏', { exact: true })
  const filmstrip = page.getByLabel('全屏胶卷栏', { exact: true })
  const strip = page.locator('.filmstrip')
  await button(bar, '放大').click()
  const zoom = await button(bar, '原始尺寸').innerText()
  await button(bar, '下一个').waitFor()
  await button(bar, '退出预览全屏').waitFor()
  assert.equal(await page.locator('.immersive [role=toolbar]').count(), 1)

  for (const side of ['left', 'right', 'top', 'bottom']) {
    await toolbar.selectOption(side)
    await filmstrip.selectOption(side)
    const a = await bar.boundingBox()
    const b = await strip.boundingBox()
    if (side === 'left') assert(b.x + b.width < a.x)
    if (side === 'right') assert(a.x + a.width < b.x)
    if (side === 'top') assert(b.y + b.height < a.y)
    if (side === 'bottom') assert(a.y + a.height < b.y)
    const vertical = side === 'left' || side === 'right'
    assert.equal(a.height > a.width, vertical)
    assert.equal(b.height > b.width, vertical)
    assert.equal(await button(bar, '原始尺寸').innerText(), zoom)
  }

  await filmstrip.selectOption('left')
  await toolbar.selectOption('hidden')
  await bar.waitFor({ state: 'hidden' })
  await page.mouse.move(600, 400)
  await page.mouse.down()
  await page.mouse.move(720, 440, { steps: 4 })
  await page.mouse.up()
  assert(await bar.isHidden(), 'dragging a zoomed photo must not reveal the toolbar')
  await button(page, '跳到 02.png').click()
  await frame(page, '02.png').waitFor()
  assert(await bar.isHidden())
  await page.mouse.click(650, 400)
  await bar.waitFor()
  assert.equal(await toolbar.inputValue(), 'hidden')
  await filmstrip.selectOption('hidden')
  await strip.waitFor({ state: 'detached' })
  await page.mouse.click(650, 400)
  await bar.waitFor({ state: 'hidden' })
  await page.keyboard.press('ArrowRight')
  await frame(page, '03.png').waitFor()
  await page.keyboard.press('Tab')
  await bar.waitFor()
  await toolbar.selectOption('top')
  await button(bar, '退出预览全屏').click()
  await page.getByRole('toolbar', { name: '图片工具' }).waitFor()

  await page.reload()
  await button(page, '设置').click()
  await openViewerSettings(page, '图片')
  assert.equal(await toolbar.inputValue(), 'top')
  assert.equal(await filmstrip.inputValue(), 'hidden')
  await button(page, '恢复本页默认值').click()
  assert.equal(await toolbar.inputValue(), 'bottom')
  assert.equal(await filmstrip.inputValue(), 'bottom')
})

test('sound page turns require a new sound, survive fullscreen and release the microphone', async (t) => {
  const page = await album(t, { init: mockMicrophone })
  await entry(page, '01.png').click()
  await frame(page, '01.png').waitFor()
  const settings = page.getByRole('dialog', { name: '语音翻页' })
  await button(page, '语音翻页').click()
  const threshold = settings.getByRole('slider', { name: '触发阈值' })
  await threshold.fill('70')
  assert.equal(await page.evaluate(() => window.micRequests.length), 0)
  await button(settings, '开启麦克风').click()
  await button(settings, '开始翻页').waitFor()
  await page.evaluate(() => window.sound(0.8))
  await settings.locator('progress[data-reached]').waitFor()
  assert(await frame(page, '01.png').isVisible(), 'testing the threshold should not advance')
  await page.evaluate(() => window.sound(0))
  await button(settings, '开始翻页').click()
  await page.waitForTimeout(550)
  assert(await frame(page, '01.png').isVisible())
  await page.evaluate(() => window.sound(0.8))
  await frame(page, '02.png').waitFor()
  await page.waitForTimeout(1400)
  assert(await frame(page, '02.png').isVisible(), 'a sustained sound must not repeat after cooldown')
  await page.evaluate(() => window.sound(0))
  await button(page, '预览全屏').click()
  const bar = page.getByRole('toolbar', { name: '全屏操作' })
  const mic = button(bar, '语音翻页')
  assert.equal(await mic.getAttribute('aria-pressed'), 'true')
  await page.waitForTimeout(550)
  await page.evaluate(() => window.sound(0.8))
  await frame(page, '03.png').waitFor()
  await mic.click()
  assert.equal(await threshold.inputValue(), '70')
  await button(settings, '关闭麦克风').click()
  await page.waitForFunction(() => window.track.readyState === 'ended')
  const requests = await page.evaluate(() => window.micRequests)
  assert.equal(requests.length, 1)
  assert(requests[0].audio && !requests[0].video)
})

test('sound page turns show denied access and remember only the threshold', async (t) => {
  const page = await album(t, {
    init: () => {
      navigator.mediaDevices.getUserMedia = async () => { throw new DOMException('Blocked', 'NotAllowedError') }
    },
  })
  await entry(page, '01.png').click()
  const dialog = page.getByRole('dialog', { name: '语音翻页' })
  await button(page, '语音翻页').click()
  await dialog.getByLabel('触发阈值').fill('63')
  await button(dialog, '开启麦克风').click()
  await dialog.getByRole('alert').filter({ hasText: '允许麦克风访问' }).waitFor()
  await button(dialog, '取消').click()
  await button(page, '设置').click()
  await openViewerSettings(page, '图片')
  const threshold = page.getByRole('slider', { name: '图片 语音翻页触发阈值' })
  assert.equal(await threshold.inputValue(), '63')
  await threshold.fill('42')
  await button(page, '保存设置').click()
  await button(page, '语音翻页').click()
  assert.equal(await dialog.getByLabel('触发阈值').inputValue(), '42')
  await dialog.getByText('麦克风已关闭').waitFor()
})

test('sound page turns advance feed images and stop listening on exit', async (t) => {
  const page = await album(t, { init: mockMicrophone })
  await button(page, '媒体流').click()
  const feed = page.getByRole('dialog', { name: '媒体流' })
  await feed.getByRole('img', { name: '01.png' }).waitFor()
  await turnBySound(page, feed)
  await feed.getByRole('img', { name: '02.png' }).waitFor()
  await button(feed, '退出媒体流').click()
  await page.waitForFunction(() => window.track.readyState === 'ended')
})

test('canceling sound page turns releases a microphone stream granted after dismissal', async (t) => {
  const page = await album(t, {
    init: () => {
      navigator.mediaDevices.getUserMedia = () => new Promise((resolve) => {
        const output = new AudioContext().createMediaStreamDestination()
        window.track = output.stream.getAudioTracks()[0]
        window.grant = () => resolve(output.stream)
      })
    },
  })
  await entry(page, '01.png').click()
  await frame(page, '01.png').waitFor()
  const mic = button(page, '语音翻页')
  await mic.click()
  const settings = page.getByRole('dialog', { name: '语音翻页' })
  await button(settings, '开启麦克风').click()
  await page.waitForFunction(() => !!window.grant)
  await page.keyboard.press('Escape')
  await settings.waitFor({ state: 'hidden' })
  await page.evaluate(() => window.grant())
  await page.waitForFunction(() => window.track.readyState === 'ended')
  assert.equal(await mic.getAttribute('aria-pressed'), 'false')
})

test('image and feed slideshows share interval choices but remember their own seconds', async (t) => {
  const page = await album(t, {
    init: () => {
      // Before the feed had a separate on/off setting, a nonzero interval enabled it.
      const prefs = JSON.parse(localStorage.getItem('view.explorer.v1'))
      if (prefs.viewer.interval === undefined) {
        prefs.viewer.interval = 5
        localStorage.setItem('view.explorer.v1', JSON.stringify(prefs))
      }
    },
  })
  const image = page.getByRole('toolbar', { name: '图片工具' })
  const fullscreen = page.getByRole('toolbar', { name: '全屏操作' })
  const feed = page.getByRole('dialog', { name: '媒体流' })
  const interval = (scope) => button(scope, '幻灯片间隔')
  const slider = page.getByRole('slider', { name: '幻灯片间隔', exact: true })
  const choices = [1, 1.5, 2, 3, 5, 10, 15, 30]
  async function openInterval(scope, seconds) {
    const trigger = interval(scope)
    const play = scope.getByRole('button', { name: /^(播放|暂停)幻灯片$/ })
    const a = await play.boundingBox()
    const b = await trigger.boundingBox()
    assert(a && b && Math.abs(a.y + a.height / 2 - b.y - b.height / 2) < 2)
    assert(b.x >= a.x + a.width && b.x - a.x - a.width <= 10)
    assert.equal(await trigger.innerText(), seconds + ' 秒')
    await trigger.click()
    await slider.waitFor()
    assert.equal(await trigger.getAttribute('aria-expanded'), 'true')
    assert.equal(await slider.getAttribute('aria-valuetext'), seconds + ' 秒')
    assert.equal(await slider.inputValue(), String(choices.indexOf(seconds)))
    const labels = page.getByRole('button', { name: /^\d+(?:\.\d+)? 秒$/ })
    assert.deepEqual(await labels.evaluateAll((nodes) => nodes.map((el) => el.getAttribute('aria-label'))),
      choices.map((s) => s + ' 秒'))
  }

  await entry(page, '01.png').click()
  await frame(page, '01.png').waitFor()
  await openInterval(image, 3)
  await slider.press('ArrowRight')
  assert.equal(await slider.getAttribute('aria-valuetext'), '5 秒')
  await slider.press('End')
  await slider.press('Enter')
  await slider.waitFor({ state: 'hidden' })
  assert(await button(image, '播放幻灯片').isVisible())
  await button(page, '预览全屏').click()
  await openInterval(fullscreen, 30)
  await page.keyboard.press('Escape')
  await slider.waitFor({ state: 'hidden' })
  assert(await fullscreen.isVisible())
  await button(fullscreen, '播放幻灯片').click()
  await interval(fullscreen).click()
  await button(page, '1.5 秒').click()
  await frame(page, '02.png').waitFor()
  await button(fullscreen, '暂停幻灯片').click()
  await button(fullscreen, '退出预览全屏').click()
  assert.equal(await interval(image).innerText(), '1.5 秒')

  await button(page, '媒体流').click()
  await button(feed, '暂停幻灯片').waitFor()
  await openInterval(feed, 5)
  await button(page, '15 秒').click()
  await button(feed, '预览全屏').click()
  await openInterval(fullscreen, 15)
  const box = await slider.boundingBox()
  const y = box.y + box.height / 2
  await page.mouse.move(box.x + box.width * choices.indexOf(15) / (choices.length - 1), y)
  await page.mouse.down()
  await page.mouse.move(box.x + box.width - 1, y, { steps: 5 })
  await page.mouse.up()
  await slider.waitFor({ state: 'hidden' })
  assert.equal(await interval(fullscreen).innerText(), '30 秒')
  await button(fullscreen, '暂停幻灯片').click()
  await button(fullscreen, '退出预览全屏').click()
  assert.equal(await interval(feed).innerText(), '30 秒')
  await button(feed, '退出媒体流').click()

  await page.reload()
  await page.locator('.location-open').click()
  await entry(page, '01.png').click()
  assert.equal(await interval(image).innerText(), '1.5 秒')
  await button(page, '媒体流').click()
  assert.equal(await interval(feed).innerText(), '30 秒')
  assert(await button(feed, '播放幻灯片').isVisible())
})

test('the slideshow slider fits a phone and accepts a tap on the track', async (t) => {
  const page = await album(t, { hasTouch: true })
  await entry(page, '01.png').dblclick()
  await frame(page, '01.png').waitFor()
  await page.setViewportSize({ width: 268, height: 720 })
  await button(page, '更多图片工具').tap()
  const trigger = button(page, '幻灯片间隔')
  await trigger.tap()
  const panel = await page.locator('.interval-panel').boundingBox()
  assert(panel.x >= 0 && panel.x + panel.width <= page.viewportSize().width)
  const track = await page.getByRole('slider', { name: '幻灯片间隔' }).boundingBox()
  await page.touchscreen.tap(track.x + track.width - 8, track.y + track.height / 2)
  assert.equal(await trigger.innerText(), '30 秒')
  assert.equal(await trigger.getAttribute('aria-expanded'), 'false')
})

test('a narrow slideshow keeps its slider open across a tick and returns shortcuts after choosing', async (t) => {
  const page = await album(t, { browsing: { seconds: 1 } })
  await page.clock.install()
  await page.addStyleTag({ content: '.inspector { width: 268px }' })
  await entry(page, '01.png').click()
  await frame(page, '01.png').waitFor()
  const tools = page.getByRole('toolbar', { name: '图片工具' })
  const more = button(tools, '更多图片工具')
  await more.click()
  await button(tools, '播放幻灯片').click()
  await more.click()
  const trigger = button(tools, '幻灯片间隔')
  await trigger.click()
  const slider = page.getByRole('slider', { name: '幻灯片间隔' })
  await slider.waitFor()
  await page.clock.fastForward(1100)
  assert(await frame(page, '01.png').isVisible())
  assert(await slider.isVisible())
  await button(page, '1.5 秒').click()
  await slider.waitFor({ state: 'hidden' })
  assert.equal(await trigger.getAttribute('aria-expanded'), 'false')
  await page.keyboard.press('s')
  await button(tools, '播放幻灯片').waitFor()
  assert.equal(await trigger.innerText(), '1.5 秒')
})

test('fullscreen slideshow keeps both bars mounted and never wakes idle controls', async (t) => {
  const blocked = Promise.withResolvers()
  const page = await album(t, {
    browsing: { ahead: 0, seconds: 1 },
    handle: async (url, range) => {
      if (url.pathname.endsWith('02.png') && !url.search && !range) await blocked.promise
    },
  })
  t.after(() => blocked.resolve())
  await entry(page, '01.png').click()
  await frame(page, '01.png').waitFor()
  await button(page, '预览全屏').click()
  const bar = page.locator('.fullscreen-toolbar')
  const strip = page.locator('.filmstrip')
  await button(bar, '播放幻灯片').click()
  const original = await page.evaluateHandle(() => [
    document.querySelector('.fullscreen-controls'),
    document.querySelector('.fullscreen-toolbar'),
    document.querySelector('.fullscreen-toolbar [aria-label="暂停幻灯片"]'),
    document.querySelector('.filmstrip'),
    document.querySelector('.filmstrip [title="01.png"]'),
  ])
  const mounted = () => original.evaluate((nodes) => nodes.every((node) => node?.isConnected))
  const before = await bar.boundingBox()
  await page.locator('.holding img[alt="01.png"]').waitFor()
  assert(await mounted())
  assert.deepEqual(await bar.boundingBox(), before)
  await page.waitForFunction(() => {
    const controls = document.querySelector('.fullscreen-controls')
    return controls && getComputedStyle(controls).opacity === '0'
  })
  blocked.resolve()
  for (const name of ['02.png', '03.png']) {
    await frame(page, name).waitFor()
    assert(await mounted())
    assert.equal(await strip.locator('[aria-current=true]').getAttribute('title'), name)
    assert(await page.evaluate(() => document.fullscreenElement.hasAttribute('data-idle')))
  }
  await page.mouse.move(450, 350)
  await button(bar, '暂停幻灯片').click()
  await button(bar, '播放幻灯片').waitFor()
  await button(bar, '旋转 90°').click()
  assert.match(await frame(page, '03.png').getAttribute('style'), /rotate\(90deg\)/)
})

test('feed defers subfolders, searches across them and windows long playlists', async (t) => {
  const page = await album(t, {
    browsing: { cover: 'off', ahead: 0 },
    init: () => {
      window.calls = []
      window.viewDesktop.list = async (url) => {
        const photos = Array.from({ length: 100 }, (_, i) => ({
          name: 'shot-' + i + '.png',
          url: url + 'shot-' + i + '.png',
          directory: false,
        }))
        if (url === window.album) {
          const folders = Array.from({ length: 49 }, (_, i) => ({
            name: 'roll-' + i,
            url: url + 'roll-' + i + '/',
            directory: true,
          }))
          return [...folders, ...photos]
        }
        window.calls.push(url)
        return photos
      }
    },
  })
  await button(page, '媒体流').click()
  await button(page, '图片 100').waitFor()
  await button(page, '播放列表').click()
  assert.equal(await page.evaluate(() => window.calls.length), 0)
  const list = page.locator('.playlist-rows')
  await list.evaluate((node) => {
    node.scrollTop = node.scrollHeight
  })
  await button(page, '图片 200').waitFor()
  assert.equal(await page.evaluate(() => window.calls.length), 1)
  const search = page.getByLabel('搜索播放列表')
  await search.fill('roll-48')
  await button(page, '图片 5000').waitFor()
  await list.getByRole('button', { name: /shot-1\.png/ }).click()
  await button(page, '播放列表').click()
  await search.fill('')
  await list.locator('[aria-current=true]').waitFor()
  assert((await list.locator('button').count()) < 50)
  assert.equal(await page.evaluate(() => new Set(window.calls).size), 49)
})

test('slow navigation keeps the last canvas in place, drops stale results and supports photo controls', async (t) => {
  const blocked = Promise.withResolvers()
  const started = Promise.withResolvers()
  const page = await album(t, {
    browsing: { ahead: 0, seconds: 1 },
    handle: async (url, range) => {
      if (url.pathname.endsWith('02.png') && !url.search && !range) {
        started.resolve()
        await blocked.promise
      }
    },
  })
  t.after(() => blocked.resolve())
  await entry(page, '01.png').click()
  const first = frame(page, '01.png')
  await first.waitFor()
  await first.click()
  await page.keyboard.press('1')
  assert.equal(await button(page, '原始尺寸').textContent(), '100%')
  await first.click({ button: 'middle' })
  assert.equal(await button(page, '适应窗口').getAttribute('aria-pressed'), 'true')
  await page.keyboard.press('r')
  assert.match(await first.getAttribute('style'), /rotate\(90deg\)/)
  await page.keyboard.press('i')
  await page.locator('.file-details').waitFor()
  await page.keyboard.press('i')
  await page.keyboard.press('Space')
  await page.getByRole('dialog', { name: '预览 01.png' }).waitFor()
  await page.keyboard.press('Space')
  await page.getByRole('region', { name: '预览 01.png' }).waitFor()
  await first.click()
  const before = await first.boundingBox()
  await page.keyboard.press('ArrowRight')
  await page.locator('.holding img[alt="01.png"]').waitFor()
  await started.promise
  const after = await page.locator('.holding img').boundingBox()
  for (const key of ['x', 'y', 'width', 'height'])
    assert(Math.abs(before[key] - after[key]) < 1, key + ' drifted')
  await page.keyboard.press('ArrowRight')
  const third = frame(page, '03.png')
  await third.waitFor()
  blocked.resolve()
  await page.keyboard.press('0')
  assert.equal(await button(page, '适应窗口').getAttribute('aria-pressed'), 'true')
  await third.dispatchEvent('mousedown', { button: 4 })
  await frame(page, '04.png').waitFor()
  await page.keyboard.press('s')
  await button(page, '暂停幻灯片').waitFor()
  await first.waitFor()
  await page.keyboard.press('s')
  await button(page, '播放幻灯片').waitFor()
})

test('prefetch prioritizes the next photo, reuses its decoded node, and settings persist', async (t) => {
  const originals = []
  const page = await album(t, {
    browsing: { ahead: 1, network: true },
    handle: (url, range) => {
      if (!url.search && !range) originals.push(url.pathname)
    },
  })
  const prepared = page.waitForResponse(
    (r) => r.url().endsWith('/01.png') && !r.request().headers().range,
  )
  await entry(page, '02.png').click()
  await frame(page, '02.png').waitFor()
  await prepared
  assert.deepEqual(originals, ['/album/02.png', '/album/03.png', '/album/01.png'])
  await entry(page, '03.png').click()
  await frame(page, '03.png').waitFor()
  assert.equal(originals.filter((url) => url.endsWith('03.png')).length, 1)
  await button(page, '设置').click()
  await button(page, '浏览性能').click()
  await page.getByLabel('图片内存上限').selectOption('64')
  await page.getByLabel('生成并发数').selectOption('3')
  await button(page, '清空内存缓存').click()
  await page.getByText('约 0.0 MB · 0 张').waitFor()
  await button(page, '快捷键').click()
  await page.getByLabel('顺时针旋转 快捷键').selectOption('I')
  assert.equal(await page.getByLabel('显示或隐藏文件信息 快捷键').inputValue(), 'R')
  await button(page, '保存设置').click()
  await page.waitForFunction(() => window.workers === 3)
  await page.reload()
  await page.locator('.location-open').click()
  await entry(page, '01.png').click()
  const img = frame(page, '01.png')
  await img.waitFor()
  await page.keyboard.press('i')
  assert.match(await img.getAttribute('style'), /rotate\(90deg\)/)
  await page.getByLabel('地址栏').press('i')
  assert.match(await img.getAttribute('style'), /rotate\(90deg\)/)
})

test('large photos fit using a scaled preview until the user requests original pixels', async (t) => {
  const raw = []
  const page = await album(t, {
    init: () => {
      window.viewDesktop.list = async (url) =>
        window.photos(url).map((e) => ({ ...e, hasDimensionsApi: true }))
      window.viewDesktop.imageDimensions = async () => [{ width: 6000, height: 4000 }]
    },
    handle: (url, range) => {
      if (!range && !url.search) raw.push(url.pathname)
    },
  })
  await entry(page, '01.png').click()
  const img = frame(page, '01.png')
  await img.waitFor()
  assert.match(await img.getAttribute('src'), /preview=2048/)
  assert.deepEqual(raw, [])
  await page.keyboard.press('1')
  await page.locator('.image-frame img[src$="/01.png"]').waitFor()
  assert.deepEqual(raw, ['/album/01.png'])
})

test('large folders publish names before metadata and restore state before revalidation', async (t) => {
  const page = await album(t, {
    init: () => {
      const root = window.album
      let initial = true
      window.batches = []
      window.viewDesktop.directoryIndex = async (url) => {
        if (url !== root) return [['inside.png', 2]]
        if (!initial)
          await new Promise((resolve) => {
            window.revalidate = resolve
          })
        const items = Array.from({ length: 800 }, (_, i) => [
          String(i + 1).padStart(3, '0') + '.png',
          2,
        ])
        if (!initial) items.unshift(['000.png', 2])
        return [['Child', 1], ...items]
      }
      window.viewDesktop.directoryDetails = async (url, names) => {
        window.batches.push(names)
        if (initial) {
          initial = false
          await new Promise((resolve) => {
            window.release = resolve
          })
        }
        return names.map((name) => ({
          size: name === '001.png' ? 2048 : 512,
          directory: name === 'Child',
        }))
      }
    },
  })
  await entry(page, '001.png').waitFor()
  assert.match(await entry(page, '001.png').innerText(), /—/)
  assert.equal(await page.evaluate(() => window.batches[0].length), 64)
  await page.locator('.file-scroll').evaluate((el) => {
    el.scrollTop = 20000
  })
  await page.waitForFunction(() => !document.querySelector('[data-entry-url$="/001.png"]'))
  await page.evaluate(() => window.release())
  await page.getByText(/读取文件信息/).waitFor({ state: 'hidden' })
  const batches = await page.evaluate(() => window.batches)
  assert(batches.every((names) => names.length <= 256))
  assert.equal(new Set(batches.flat()).size, 801)
  assert(Number.parseInt(batches[1][0]) > 100)
  await page.locator('.file-scroll').evaluate((el) => {
    el.scrollTop = 0
  })
  await entry(page, '001.png').waitFor()
  assert.match(await entry(page, '001.png').innerText(), /2.0 KB/)
  await button(page, '展开 Child').click()
  await entry(page, 'Child/01.png').waitFor()
  await entry(page, 'Child/').dblclick()
  await entry(page, 'Child/inside.png').waitFor()
  await button(page, '后退').click()
  await page.waitForFunction(() => !!window.revalidate)
  await entry(page, '001.png').waitFor()
  await entry(page, 'Child/inside.png').waitFor()
  assert.equal(await entry(page, '000.png').count(), 0)
  await page.evaluate(() => window.revalidate())
  await entry(page, '000.png').waitFor()
})

test('visible folders show counts and a mosaic, with a persistent single-image override', async (t) => {
  const page = await album(t, {
    layout: 'grid',
    browsing: { cover: 'four', screens: 0 },
    init: () => {
      window.covers = []
      window.viewDesktop.list = async (url) =>
        url === window.album
          ? Array.from({ length: 80 }, (_, i) => ({
              directory: true,
              name: 'Folder ' + i,
              url: url + 'F' + i + '/',
            }))
          : window.photos(url)
      window.viewDesktop.folderCover = async (url) => {
        window.covers.push(url)
        return { images: 4, videos: 2, names: window.photos(url).map((e) => e.name) }
      }
    },
  })
  const first = entry(page, 'F0/')
  const images = first.locator('.folder-art img')
  await images.nth(3).waitFor()
  assert.match(await first.innerText(), /4 张图片 · 2 个视频/)
  assert(await page.evaluate(() => window.covers.length > 0 && window.covers.length < 20))
  await first.dblclick()
  await entry(page, 'F0/03.png').click()
  await button(page, '设为文件夹封面').click()
  await button(page, '恢复自动封面').waitFor()
  await page.reload()
  await page.locator('.location-open').click()
  await images.first().waitFor()
  assert.equal(await images.count(), 1)
  assert.match(await images.first().getAttribute('src'), /03.png/)
  await first.dblclick()
  await entry(page, 'F0/03.png').click()
  await button(page, '恢复自动封面').click()
  await button(page, '后退').click()
  await images.nth(3).waitFor()
})

for (const [name, screens, network, allowed] of [
  ['visible only', 0, false, false],
  ['local', 1, false, true],
  ['network disabled', 1, true, false],
  ['network enabled', 1, true, true],
]) {
  test('folder cover preloading respects browsing preferences: ' + name, async (t) => {
    const page = await album(t, {
      layout: 'grid',
      browsing: { screens, network: network && allowed },
      initArg: network,
      init: (network) => {
        const state = window.viewDesktop.state
        window.viewDesktop.state = async () => {
          const desktop = await state()
          if (network) desktop.favorites[0].localPath = '\\\\server\\album'
          return desktop
        }
        window.coverCalls = []
        window.viewDesktop.list = async (url) =>
          Array.from({ length: 80 }, (_, i) => ({ name: 'F' + i, directory: true, url: url + i + '/' }))
        window.viewDesktop.folderCover = async (url) => {
          window.coverCalls.push(url)
          return { images: 1, videos: 0, names: ['cover.png'] }
        }
      },
    })
    await entry(page, '0/').locator('.folder-art img').waitFor()
    if (allowed) await page.locator('.folder-art img[src*="priority=near"]').first().waitFor()
    else await page.waitForTimeout(400)
    const extra = await page.evaluate(() => {
      const box = document.querySelector('.file-scroll').getBoundingClientRect()
      const visible = [...document.querySelectorAll('.entry-card')]
        .filter((el) => el.getBoundingClientRect().top < box.bottom)
        .map((el) => el.dataset.entryUrl)
      return window.coverCalls.filter((url) => !visible.includes(url)).length
    })
    assert.equal(extra > 0, allowed)
  })
}

for (const [layout, suffix, count] of [
  ['grid', '/', 4],
  ['grid', '.zip', 1],
  ['masonry', '.cbz', 4],
]) {
  test(layout + ' restores decoded covers on the first frame for ' + suffix, async (t) => {
    const requests = []
    const page = await album(t, {
      layout,
      browsing: { cover: count === 4 ? 'four' : 'first', screens: 1 },
      handle: (url) => {
        if (url.pathname.startsWith('/album/0' + (suffix === '/' ? '/' : suffix + '/')))
          requests.push(url.pathname)
      },
      initArg: suffix,
      init: (suffix) => {
        window.viewDesktop.list = async (url) =>
          Array.from({ length: 240 }, (_, i) => ({
            directory: suffix === '/',
            name: i + (suffix === '/' ? '' : suffix),
            url: url + i + suffix,
          }))
        window.viewDesktop.folderCover = async (url) => {
          if (window.holdRefresh && url === window.album + '0' + (suffix === '/' ? '/' : suffix + '/'))
            return new Promise((resolve) => { window.refreshCover = resolve })
          return { images: 4, videos: 0, names: ['a.png', 'b.png', 'c.png', 'd.png'] }
        }
      },
    })
    const first = entry(page, '0' + suffix)
    await first.waitFor()
    const selector = '[data-entry-url$="/0' + suffix + '"]'
    await page.waitForFunction(({ selector, count }) => {
      const images = [...document.querySelectorAll(selector + ' .folder-art img')]
      return images.length === count && images.every((img) => img.naturalWidth)
    }, { selector, count })
    await page.evaluate((selector) => {
      const scroller = document.querySelector('.file-scroll')
      const tile = document.querySelector(selector)
      window.initialCovers = [...tile.querySelectorAll('.folder-art img')]
      scroller.scrollTop = tile.getBoundingClientRect().bottom - scroller.getBoundingClientRect().top + 20
    }, selector)
    await page.waitForFunction((selector) =>
      document.querySelector(selector).getBoundingClientRect().bottom <
        document.querySelector('.file-scroll').getBoundingClientRect().top, selector)
    await page.waitForTimeout(200)
    assert(await page.evaluate(() => window.initialCovers.every((img) => img.isConnected)))
    await page.locator('.file-scroll').evaluate((el) => { el.scrollTop = el.scrollHeight })
    await first.waitFor({ state: 'detached' })
    // Force the cover summary to expire. A delayed refresh must not blank a warm tile.
    await page.evaluate((selector) => {
      const now = Date.now
      Date.now = () => now() + 31000
      window.holdRefresh = true
      const root = document.querySelector('.file-scroll')
      const observer = new MutationObserver(() => {
        const tile = root.querySelector(selector)
        if (!tile) return
        observer.disconnect()
        const images = tile.querySelectorAll('.folder-art img')
        window.restored = window.initialCovers.every((img, i) => images[i] === img && img.naturalWidth > 0)
      })
      observer.observe(root, { childList: true, subtree: true })
      root.scrollTop = 0
    }, selector)
    await page.waitForFunction(() => !!window.refreshCover)
    assert(await page.evaluate(() => window.restored))
    assert.equal(requests.length, count)
    await page.evaluate(() => window.refreshCover({ images: 1, videos: 0, names: ['new.png'] }))
    await first.locator('.folder-art img[src*="new.png"]').waitFor()
    assert.equal(await first.locator('.folder-art img').count(), 1)
  })
}

test('folders and files share grid cells, including when siblings expand, load or fail', async (t) => {
  const page = await album(t, {
    layout: 'grid',
    browsing: { cover: 'off' },
    init: () => {
      window.viewDesktop.list = async (url) => {
        if (url === window.album)
          return [
            { name: 'Alpha', url: url + 'A/', directory: true },
            { name: 'Beta', url: url + 'B/', directory: true },
            ...window.photos(url),
          ]
        if (url.endsWith('A/'))
          return [{ name: 'Nested', url: url + 'nested/', directory: true }, ...window.photos(url)]
        if (url.endsWith('nested/')) throw new Error('读取子目录失败')
        return new Promise((resolve) => {
          window.finishEmpty = () => resolve([])
        })
      }
    },
  })
  const alpha = entry(page, 'A/')
  const beta = entry(page, 'B/')
  const photo = entry(page, '01.png').first()
  await alpha.locator('.file-icon.folder').waitFor()
  const box = await alpha.boundingBox()
  const neighbor = await beta.boundingBox()
  const file = await photo.boundingBox()
  assert.equal(box.y, neighbor.y)
  assert.equal(box.y, file.y)
  assert(box.x < neighbor.x && neighbor.x < file.x)
  assert.equal(box.height, file.height)
  assert(Math.abs(box.width - file.width) < 1)
  assert.equal(await page.locator('.entry-grid .disclosure').count(), 0)
  await page.mouse.click(box.x + 18, box.y + 18)
  assert.equal(await alpha.getAttribute('aria-pressed'), 'true')
  assert.equal(await page.locator('.grid-section').count(), 0)
  await alpha.press('ArrowRight')
  assert.equal(await beta.getAttribute('aria-pressed'), 'true')
  await beta.press('Space')
  await page.locator('.grid-section').getByText('正在读取…').waitFor()
  await page.evaluate(() => window.finishEmpty())
  await page.locator('.grid-section').getByText('空文件夹').waitFor()
  await alpha.press('Space')
  const nested = entry(page, 'A/nested/')
  await nested.waitFor()
  assert.equal(await page.locator('.entry-grid .disclosure').count(), 0)
  assert.deepEqual(await beta.boundingBox(), neighbor)
  assert.deepEqual(await photo.boundingBox(), file)
  assert((await nested.boundingBox()).y >= box.y + box.height)
  await nested.press('Space')
  await page
    .locator('.grid-section')
    .getByText(/读取子目录失败/)
    .waitFor()
  await alpha.press('Space')
  assert.equal(await nested.count(), 0)
  await beta.press('Space')
  assert.equal(await page.locator('.grid-section').count(), 0)
  await alpha.press('Enter')
  await nested.waitFor()
  assert.equal(await alpha.count(), 0)
})

test('masonry keeps folder cards in rows and packs sibling and nested photos separately', async (t) => {
  const page = await album(t, {
    layout: 'masonry',
    browsing: { cover: 'four' },
    init: () => {
      window.viewDesktop.list = async (url) => {
        const folders =
          url === window.album ? ['Alpha', 'Beta', 'Gamma', 'Omega'] : ['Child1', 'Child2']
        return [
          ...folders.map((name) => ({ name, url: url + name + '/', directory: true })),
          ...window.photos(url),
          { name: 'notes.txt', url: url + 'notes.txt', directory: false },
        ]
      }
      window.viewDesktop.folderCover = async (url) => ({
        names: window.photos(url).map((item) => item.name),
        images: 4,
        videos: 0,
      })
    },
  })
  const alpha = entry(page, 'Alpha/')
  const beta = entry(page, 'Beta/')
  const wall = page.locator(
    '.entry-masonry .file-band:not(.grid-children) .masonry-block:not([data-pending])',
  )
  await alpha.locator('.folder-art img').nth(3).waitFor()
  await wall.waitFor()
  const first = await alpha.boundingBox()
  const neighbor = await beta.boundingBox()
  const original = await wall.boundingBox()
  assert.equal(first.y, neighbor.y)
  assert(first.x < neighbor.x)
  assert.equal(await page.locator('.entry-masonry .entry-card').count(), 4)
  assert.equal(await page.locator('.entry-masonry .entry-row').count(), 0)
  assert.equal(await page.locator('.entry-masonry .disclosure').count(), 0)
  await page.mouse.click(first.x + 18, first.y + 18)
  assert.equal(await alpha.getAttribute('aria-pressed'), 'true')
  assert.equal(await page.locator('.grid-section').count(), 0)
  assert.equal(await wall.locator('.masonry-photo').count(), 4)
  assert.equal(await page.locator('.masonry-other [data-entry-url]').count(), 1)
  assert(original.y >= (await entry(page, 'Omega/').boundingBox()).y + first.height)
  await alpha.press('ArrowRight')
  assert.equal(await beta.getAttribute('aria-pressed'), 'true')
  await alpha.press('Space')
  const children = page.locator('.grid-children .grid-band .entry-card')
  const nested = page.locator('.grid-children .masonry-block:not([data-pending])')
  await nested.waitFor()
  assert.equal(await children.count(), 2)
  assert.equal((await children.first().boundingBox()).y, (await children.last().boundingBox()).y)
  assert.deepEqual(await beta.boundingBox(), neighbor)
  assert.equal(await nested.locator('.masonry-photo').count(), 4)
  assert.equal((await nested.boundingBox()).width, original.width)
  assert((await nested.boundingBox()).y < (await wall.boundingBox()).y)
  assert.equal(await page.locator('.entry-masonry .disclosure').count(), 0)
  await alpha.press('Space')
  await nested.waitFor({ state: 'detached' })
  assert.deepEqual(await wall.boundingBox(), original)
  await alpha.dblclick()
  await entry(page, 'Alpha/Child1/').waitFor()
  assert.equal(await alpha.count(), 0)
})

for (const layout of ['grid', 'masonry']) {
  test(
    layout + ' virtualizes complete rows of folders and scales with the thumbnail slider',
    async (t) => {
      const page = await album(t, {
        layout,
        init: () => {
          window.viewDesktop.list = async (url) =>
            Array.from({ length: 1000 }, (_, i) => ({
              name: 'Folder ' + i,
              url: url + 'F' + i + '/',
              directory: true,
            }))
          window.viewDesktop.folderCover = async () => ({ images: 0, videos: 0, names: [] })
        },
      })
      const first = entry(page, 'F0/')
      const last = entry(page, 'F999/')
      const row = page.locator('.grid-band').first().locator('.entry-card')
      await first.waitFor()
      const columns = await row.count()
      assert(columns > 1)
      assert.equal(await last.count(), 0)
      const slider = page.getByRole('slider', { name: '缩略图大小' })
      const height = (await first.boundingBox()).height
      assert(await slider.isEnabled())
      await slider.press('Home')
      await page.waitForFunction(
        (n) => document.querySelector('.grid-band').childElementCount > n,
        columns,
      )
      assert((await first.boundingBox()).height < height)
      await first.press('End')
      await last.waitFor()
      assert.equal(await last.getAttribute('aria-pressed'), 'true')
      assert.equal(await first.count(), 0)
      await last.press('Home')
      await first.waitFor()
      assert.equal(await first.getAttribute('aria-pressed'), 'true')
    },
  )
}

test('full-window settings preserve the masonry scroll position and zoomed photo', async (t) => {
  const page = await album(t, {
    layout: 'masonry',
    init: () => {
      window.lists = 0
      window.viewDesktop.list = async (url) => {
        window.lists++
        return Array.from({ length: 160 }, (_, index) => ({
          name: index + '.png', url: url + index + '.png', directory: false, size: 7000,
        }))
      }
    },
  })
  const scroller = page.locator('.file-scroll')
  await entry(page, '0.png').waitFor()
  await scroller.evaluate((node) => { node.scrollTop = node.scrollHeight })
  await entry(page, '159.png').click()
  await frame(page, '159.png').waitFor()
  await button(page, '放大').click()
  const photo = await frame(page, '159.png').elementHandle()
  const state = () => photo.evaluate((image) => ({
    mounted: image.isConnected, width: image.getBoundingClientRect().width,
    top: document.querySelector('.file-scroll').scrollTop, lists: window.lists,
  }))
  const before = await state()
  assert(before.top > 0)
  await button(page, '设置').click()
  await openViewerSettings(page, '图片')
  await page.getByRole('dialog', { name: '设置' }).getByLabel('幻灯片间隔').selectOption('10')
  await button(page, '保存设置').click()
  await page.getByRole('dialog', { name: '设置' }).waitFor({ state: 'hidden' })
  assert.deepEqual(await state(), before)
  assert.equal(await entry(page, '159.png').getAttribute('aria-pressed'), 'true')
})

test('the cache table handles duplicate names, long rows, small screens and scoped cleanup', async (t) => {
  const page = await album(t, {
    init: () => {
      const defaults = { format: 'avif', quality: 78, size: 320, cacheLimitMB: 2048 }
      const bridge = window.viewDesktop
      const state = bridge.state
      bridge.state = async () => ({
        ...(await state()), thumbnailSettings: defaults,
        thumbnailPolicy: { defaults, minSize: 64, maxSize: 2048, minQuality: 40, maxQuality: 100, cacheLimitsMB: [256, 2048, 0] },
      })
      const roots = Array.from({ length: 38 }, (_, i) => ({
        name: i < 2 ? 'Photos' : 'Long folder name '.repeat(8) + i,
        id: String(i).padStart(8, '0'), count: 38 - i, bytes: 1024 ** 2 * (4 + i),
      }))
      bridge.thumbnailCacheInfo = async () => ({
        directory: 'D:/Cache', count: 741, bytes: 896532480, hits: 0, misses: 0, writes: 0, writeMs: 0, roots,
      })
      bridge.clearThumbnailCache = async (id) => {
        window.cleared = id
        return bridge.thumbnailCacheInfo()
      }
    },
  })
  await button(page, '设置').click()
  const table = page.getByRole('table', { name: '目录缓存' })
  await table.waitFor()
  assert.equal(await table.getByRole('rowheader').count(), 38)
  assert(await table.evaluate((el) => el.clientHeight > 1000 && el.scrollHeight <= el.clientHeight + 1))
  await button(table, '缓存数量').click()
  assert.equal(await table.getByRole('rowheader').first().innerText(), 'Photos · 00000000')
  for (const width of [1920, 1024, 768, 360]) {
    await page.setViewportSize({ width, height: 740 })
    assert(await page.locator('.settings-content').evaluate((el) => el.scrollWidth <= el.clientWidth))
  }
  await page.getByLabel('筛选缓存目录').fill('photos')
  await button(table, '清理 Photos · 00000001').click()
  await page.keyboard.press('Escape')
  await page.getByRole('dialog', { name: '确认清理缓存' }).waitFor({ state: 'hidden' })
  assert.equal(await page.evaluate(() => window.cleared), undefined)
  await button(table, '清理 Photos · 00000001').click()
  await button(page, '确认清理').click()
  assert.equal(await page.evaluate(() => window.cleared), '00000001')
  await button(page, '返回浏览').click()
})

test('folder cache builds outlive settings and navigation, support cancellation and update totals', async (t) => {
  const page = await album(t, {
    init: () => {
      const defaults = { format: 'avif', quality: 78, size: 320, cacheLimitMB: 2048 }
      const bridge = window.viewDesktop
      const state = bridge.state
      bridge.state = async () => ({
        ...(await state()),
        thumbnailSettings: defaults,
        thumbnailPolicy: {
          defaults,
          minSize: 64,
          maxSize: 2048,
          minQuality: 40,
          maxQuality: 100,
          cacheLimitsMB: [256, 512, 2048, 0],
        },
      })
      bridge.list = async (url) => [
        ...window.photos(url),
        { name: 'part', directory: true, url: url + 'part/' },
      ]
      bridge.thumbnailCacheInfo = async () => ({
        directory: 'AppData/view2401/Cache/thumbnails',
        count: window.build?.state === 'complete' ? 300 : 280,
        bytes: 10000000,
        hits: 27,
        misses: 73,
        writes: 1,
        writeMs: 3.2,
        roots: [
          { id: 'd9a556', name: 'Album', count: 221, bytes: 7300000 },
          { id: 'c698ae', name: 'Magazine', count: 59, bytes: 2700000 },
        ],
      })
      bridge.startThumbnailBuild = async (options) => {
        window.source = options
        window.build = {
          name: 'Album',
          state: 'running',
          recursive: options.recursive,
          folders: 4,
          skipped: 39,
          generated: 20,
          total: 100,
          failed: 0,
          unreadable: 0,
          scanning: false,
        }
        return { ...window.build }
      }
      bridge.thumbnailBuildStatus = async () => (window.build ? { ...window.build } : null)
      bridge.stopThumbnailBuild = async () => {
        window.build.state = 'stopped'
        return { ...window.build }
      }
    },
  })
  const dialog = page.getByRole('dialog', { name: '设置' })
  const open = () => button(page, '设置').click()
  await open()
  const recursive = dialog.getByLabel('包含所有子文件夹')
  assert(await recursive.isChecked())
  await button(dialog, '生成缓存 Album').click()
  assert.deepEqual(await page.evaluate(() => window.source), { id: 'd9a556', recursive: true })
  await dialog.getByText(/新生成 20 张/).waitFor()
  assert(await button(dialog, '清空缓存').isDisabled())
  await button(dialog, '返回浏览').click()
  await entry(page, 'part/').dblclick()
  await page.locator('[data-entry-url$="/part/01.png"]').waitFor()
  await button(page, '停止生成缓存').click()
  await open()
  await dialog.getByText('已停止 · Album').waitFor()
  await recursive.uncheck()
  await button(dialog, '生成当前文件夹缓存').click()
  assert.deepEqual(await page.evaluate(() => window.source), {
    url: new URL('/album/part/', page.url()).href,
    recursive: false,
  })
  await button(dialog, '停止生成').click()
  await button(dialog, '选择文件夹生成').click()
  assert.deepEqual(await page.evaluate(() => window.source), { recursive: false })
  await page.evaluate(() => (window.build.state = 'complete'))
  await dialog.getByText('已完成 · Album').waitFor()
  await dialog.locator('.cache-stats').getByText('300 张').waitFor()
  assert(await button(dialog, '清空缓存').isEnabled())
})

test('manual thumbnail preparation uses low priority and only visits children by explicit opt-in', async (t) => {
  const idle = []
  const page = await album(t, {
    browsing: { children: true },
    init: () => {
      window.viewDesktop.list = async (url) => [
        { name: 'Child', url: url + 'Child/', directory: true },
        ...window.photos(url),
      ]
    },
    handle: (url) => {
      if (url.searchParams.get('priority') === 'idle') idle.push(url.pathname)
    },
  })
  await entry(page, '01.png').waitFor()
  assert.deepEqual(idle, [])
  await button(page, '设置').click()
  await button(page, '浏览性能').click()
  await button(page, '立即生成当前目录缩略图').click()
  await page.getByText('已完成 · 8 / 8').waitFor()
  assert.deepEqual(
    idle,
    ['', 'Child/'].flatMap((prefix) =>
      [1, 2, 3, 4].map((i) => '/album/' + prefix + '0' + i + '.png'),
    ),
  )
})

test('refresh replaces only changed files and keeps the current selection', async (t) => {
  const page = await album(t, {
    layout: 'grid',
    browsing: { ahead: 0 },
    init: () => {
      window.edited = false
      window.viewDesktop.list = async (url) =>
        window
          .photos(url)
          .map((item, i) => (i === 1 && window.edited ? { ...item, size: 9999 } : item))
    },
  })
  const first = entry(page, '01.png')
  await first.locator('img[data-loaded]').waitFor()
  const tile = await first.locator('img').elementHandle()
  await first.click()
  const preview = await frame(page, '01.png').elementHandle()
  await page.evaluate(() => {
    window.edited = true
  })
  await button(page, '刷新').click()
  await entry(page, '02.png').locator('img[src*="9999"]').waitFor()
  assert(await tile.evaluate((img) => img.isConnected))
  assert(await preview.evaluate((img) => img.isConnected))
  assert.match(await first.getAttribute('class'), /selected/)
})

test('the decoded image budget evicts the least recently used photo', async (t) => {
  const raw = []
  const page = await album(t, {
    browsing: { ahead: 0, memoryMB: 64 },
    handle: (url, range) => {
      if (range || url.search) return
      raw.push(url.pathname)
      return {
        contentType: 'image/svg+xml',
        body: '<svg xmlns="http://www.w3.org/2000/svg" width="3200" height="3000"><rect width="100%" height="100%" fill="green"/></svg>',
      }
    },
  })
  for (const name of ['01.png', '02.png', '01.png']) {
    await entry(page, name).click()
    await frame(page, name).waitFor()
  }
  assert.deepEqual(raw, ['/album/01.png', '/album/02.png', '/album/01.png'])
  await button(page, '设置').click()
  await button(page, '浏览性能').click()
  await page.getByText('约 36.6 MB · 1 张').waitFor()
})

test('idle work waits for playback and stops when leaving the folder', async (t) => {
  const idle = []
  const page = await album(t, {
    layout: 'grid',
    browsing: { warm: 'idle', workers: 1, screens: 0 },
    init: () => {
      window.viewDesktop.list = async (url) =>
        Array.from({ length: 180 }, (_, i) => {
          const name = 'pic-' + i + '.png'
          return {
            name,
            directory: false,
            url: url + name,
            thumbnailUrl: url + name + '?thumbnail=1',
          }
        })
    },
    handle: (url) => {
      if (url.searchParams.get('priority') === 'idle') idle.push(url.pathname)
    },
  })
  await page.locator('.thumbnail img[data-loaded]').first().waitFor()
  await page.evaluate(() => {
    const video = document.createElement('video')
    video.id = 'playback'
    Object.defineProperty(video, 'paused', { value: false })
    document.body.append(video)
    video.dispatchEvent(new Event('playing'))
  })
  await page.getByText(/预生成暂停/).waitFor()
  assert.deepEqual(idle, [])
  const next = page.waitForRequest((r) => r.url().includes('priority=idle'))
  await page.evaluate(() => document.getElementById('playback').remove())
  await next
  await button(page, '后退').click()
  await page.locator('.location-open').waitFor()
  const count = idle.length
  assert(count > 0 && count < 180)
  await page.waitForTimeout(360)
  assert.equal(idle.length, count)
})
