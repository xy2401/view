import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright'
import { startSharing } from '../../apps/desktop/src/sharing/server.mjs'
import { mockMicrophone, turnBySound } from './sound-fixture.mjs'
import { openViewerSettings } from './viewer-settings.mjs'

const webRoot = fileURLToPath(new URL('../../apps/web/dist/', import.meta.url))
const locate = (page) => page.getByRole('button', { name: '定位当前目录', exact: true })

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
      openFolderAddress: async (localPath) => ({ ...root, localPath }),
      list: () => [],
    }
  })
  await page.addInitScript(init, arg)
  await page.goto('http://127.0.0.1:' + server.port)
  await page.locator('.location-open').click()
  return page
}

test('one toolbar keeps navigation, fullscreen and settings accessible at desktop and phone widths', async (t) => {
  const page = await explorer(t, () => {})
  const bar = page.locator('.topbar')
  const button = (name) => bar.getByRole('button', { name, exact: true })
  await button('应用全屏').waitFor()
  await button('设置').waitFor()
  assert.equal(await page.getByText('Browser is only you have').count(), 0)
  const address = bar.getByLabel('地址栏', { exact: true })
  assert((await bar.boundingBox()).y < 12)
  for (const width of [1920, 1180, 880, 640, 390, 320]) {
    await page.setViewportSize({ width, height: 760 })
    const box = await bar.boundingBox()
    assert(box.height < (width >= 640 ? 60 : 100))
    assert(await bar.evaluate((el) => el.scrollWidth <= el.clientWidth))
    const input = await address.boundingBox()
    const fullscreen = await button('应用全屏').boundingBox()
    const settings = await button('设置').boundingBox()
    const sources = await button('数据源栏').boundingBox()
    const preview = await button('预览栏').boundingBox()
    assert(fullscreen.x < settings.x && settings.x + settings.width < preview.x)
    const rightInset = box.x + box.width - preview.x - preview.width
    assert(Math.abs(rightInset - (sources.x - box.x)) < 1)
    if (width >= 640) {
      assert(input.x + input.width < fullscreen.x)
      assert(Math.abs(input.y + input.height / 2 - settings.y - settings.height / 2) < 2)
    }
  }
  await button('设置').click()
  await page.getByRole('dialog', { name: '设置' }).waitFor()
  await page.keyboard.press('Escape')
  await button('返回首页').click()
  await page.locator('.location-open').waitFor()
  assert.equal(await address.inputValue(), '')
})

test('the status bar counts media in the current folder and keeps the selection on one line', async (t) => {
  const longName = '相册'.repeat(72) + '.mov'
  const page = await explorer(t, (longName) => {
    window.viewDesktop.list = async (url) => {
      const file = (name) => ({ name, url: url + name, directory: false })
      if (url.endsWith('/Album.jpg/')) return [file('nested.jpeg')]
      return [
        { name: 'Album.jpg', url: url + 'Album.jpg/', directory: true },
        file('(1).mov'), file(longName), { ...file('video.ts'), transportStream: true },
        file('photo.JPG'), file('scan.heic'), file('song.flac'), file('code.ts'), file('notes.txt'),
      ]
    }
  }, longName)
  const bar = page.locator('.statusbar')
  const counts = () => bar.locator('.status-media').allTextContents()
  const row = (name) => page.locator('[data-entry-url]').and(page.getByTitle(name, { exact: true }))
  await bar.getByText('9 个项目').waitFor()
  assert.deepEqual(await counts(), ['3 个视频', '2 张图片', '1 个音频'])
  await row('(1).mov').click()
  await bar.getByText('已选择 (1).mov').waitFor()
  await row(longName).click()
  assert.equal(await bar.locator('.selection').getAttribute('title'), longName)
  for (const width of [1280, 640, 360, 320]) {
    await page.setViewportSize({ width, height: 760 })
    assert(await bar.evaluate((el) => el.scrollWidth <= el.clientWidth && el.clientHeight <= 30))
    assert(await bar.locator('.status-summary').evaluate((el) => el.scrollWidth <= el.clientWidth))
    assert.equal(await bar.locator('.status-media:visible').count(), 3)
  }
  await page.setViewportSize({ width: 1280, height: 760 })
  await page.getByRole('button', { name: '展开 Album.jpg', exact: true }).click()
  await bar.getByText('展开后 10 项').waitFor()
  assert.deepEqual(await counts(), ['3 个视频', '2 张图片', '1 个音频'])
  await row('Album.jpg').dblclick()
  await bar.getByText('1 个项目').waitFor()
  assert.deepEqual(await counts(), ['1 张图片'])
  await page.getByRole('button', { name: '返回首页' }).click()
  await bar.getByText('1 个位置').waitFor()
  assert.deepEqual(await counts(), [])
})

test('about loads library licenses on demand, filters by use and keeps unsaved settings', async (t) => {
  const page = await explorer(t, () => {})
  const button = (name) => page.getByRole('button', { name, exact: true })
  const about = page.getByRole('region', { name: '关于 View' })
  const rows = about.locator('.library-row')
  const query = page.getByLabel('搜索第三方组件')
  const kind = page.getByLabel('组件类别')
  const { version } = JSON.parse(await readFile(new URL('../../apps/web/package.json', import.meta.url)))
  await button('设置').click()
  const loaded = () => page.evaluate(() =>
    performance.getEntriesByType('resource').some((entry) => entry.name.includes('view-licenses')),
  )
  assert.equal(await loaded(), false)
  await page.getByLabel('查找设置').fill('License')
  await about.getByText('v' + version, { exact: true }).waitFor()
  assert(await loaded())
  await button('关于与许可').click()
  await about.getByText('项目许可（License）').waitFor()
  assert.equal(await button('恢复本页默认值').count(), 0)
  assert.equal(await button('保存设置').count(), 0)
  await kind.selectOption('direct')
  await query.fill('封面')
  await rows.getByText('music-metadata', { exact: true }).waitFor()
  await query.fill('DOMPURIFY')
  assert.equal(await rows.count(), 1)
  await rows.locator('summary').click()
  const mpl = rows.locator('.license-file').filter({ hasText: 'LICENSE-MPL' })
  assert.match(await mpl.locator('pre').innerText(), /Mozilla Public License/i)
  assert.deepEqual((await rows.locator('.license-file small').allTextContents()).sort(), ['LICENSE', 'LICENSE-MPL'])
  await query.fill('Apache-2.0')
  await rows.getByText('pdfjs-dist').waitFor()
  await kind.selectOption('resource')
  await rows.getByText('Magika 模型').click()
  await rows.getByText('NOTICE.txt').waitFor()
  await query.fill('Seti')
  await rows.locator('summary').click()
  assert.match(await rows.locator('pre').innerText(), /Jesse Weed/)
  await page.setViewportSize({ width: 360, height: 740 })
  assert(await about.evaluate((el) => el.scrollWidth <= el.clientWidth))
  await query.fill('no-matching-library')
  await kind.selectOption('indirect')
  await about.getByText(/没有匹配的组件/).waitFor()
  await query.fill('jszip')
  await rows.getByText('jszip', { exact: true }).click()
  await rows.getByText(/由 .*docx-preview.* 引入/).waitFor()
  await page.getByLabel('设置分类').selectOption({ label: '布局与浏览' })
  await page.getByLabel('外观').selectOption('dark')
  await page.getByLabel('设置分类').selectOption({ label: '关于与许可' })
  await button('保存设置').click()
  await page.locator('html[data-theme=dark]').waitFor()
})

test('only the original A and D icons are selectable, apply on save and reset with layout', async (t) => {
  const page = await explorer(t, () => {
    if (!localStorage.getItem('view.explorer.v1'))
      localStorage.setItem('view.explorer.v1', JSON.stringify({ appIcon: 'A2' }))
  })
  const button = (name) => page.getByRole('button', { name, exact: true })
  const group = page.getByRole('radiogroup', { name: '应用图标' })
  const folder = group.getByRole('radio', { name: '文件预览' })
  const gallery = group.getByRole('radio', { name: '媒体瀑布流' })
  const favicon = (id) => page.waitForFunction((key) =>
    document.querySelector('link[rel="icon"]').href.endsWith('/assets/view-' + key + '.png'), id)
  await button('设置').click()
  await page.getByLabel('查找设置').fill('logo')
  await group.waitFor()
  assert.deepEqual(await group.getByRole('radio').evaluateAll((nodes) => nodes.map((n) => n.value)), ['A', 'D'])
  assert(await folder.isChecked())
  await gallery.check()
  await button('取消').click()
  await favicon('a')
  await button('设置').click()
  assert(await folder.isChecked())
  await gallery.check()
  await button('关于与许可').click()
  await page.locator('.about-mark[src$="/view-d.png"]').waitFor()
  await button('保存设置').click()
  await favicon('d')
  await page.reload()
  await favicon('d')
  await page.setViewportSize({ width: 360, height: 720 })
  await button('设置').click()
  assert(await gallery.isChecked())
  assert(await group.evaluate((node) => node.scrollWidth <= node.clientWidth))
  await button('恢复本页默认值').click()
  assert(await folder.isChecked())
  await button('保存设置').click()
  await favicon('a')
})

test('the address bar edits the path and navigates visible and collapsed parents', async (t) => {
  const page = await explorer(t, () => {})
  const bar = page.locator('.topbar')
  const address = bar.getByLabel('地址栏', { exact: true })
  const path = bar.getByRole('navigation', { name: '当前位置' })
  const folder = (name) => path.getByRole('button', { name, exact: true })
  await page.keyboard.press('Control+l')
  assert(
    await address.evaluate(
      (el) => el === document.activeElement && el.selectionStart === 0 && el.selectionEnd === el.value.length,
    ),
  )
  await address.fill('D:/Documents/旅行/相册')
  await address.press('Enter')
  await folder('旅行').click()
  assert.equal(await address.inputValue(), 'D:\\Documents\\旅行')
  await folder('旅行').click()
  await address.fill('D:/Documents/取消')
  await address.press('Escape')
  assert.equal(await address.inputValue(), 'D:\\Documents\\旅行')
  await bar.getByRole('button', { name: '编辑地址' }).click()
  await address.fill('D:/Documents/旅行/十二月/风景照片/西湖与苏堤的冬日相册')
  await bar.getByRole('button', { name: '前往', exact: true }).click()
  const current = folder('西湖与苏堤的冬日相册')
  await current.waitFor()
  await page.setViewportSize({ width: 350, height: 740 })
  const parents = path.getByLabel('跳转到上级目录')
  await parents.waitFor()
  assert(await current.isVisible())
  await page.setViewportSize({ width: 1400, height: 800 })
  await folder('十二月').waitFor()
  assert.equal(await parents.count(), 0)
  await page.setViewportSize({ width: 350, height: 740 })
  await parents.click()
  const parent = parents.locator('option[value="1"]')
  await parent.waitFor()
  assert((await parent.boundingBox()).width > (await parents.boundingBox()).width)
  await parent.click()
  await folder('旅行').waitFor()
  assert.equal(await address.inputValue(), 'D:\\Documents\\旅行')
})

test('the desktop address bar opens an HTTP index temporarily without opening the picker', async (t) => {
  const page = await explorer(t, () => {
    window.viewDesktop.openFolder = window.viewDesktop.openFolderAddress = async () => {
      window.localOpen = true
    }
  })
  const url = 'https://files.example.test/album/'
  await page.route(url, (route) =>
    route.fulfill({
      headers: { 'Access-Control-Allow-Origin': '*' },
      contentType: 'text/html',
      body: '<title>Index of /album/</title><pre><a href="page.jpg">page.jpg</a></pre>',
    }),
  )
  const address = page.getByLabel('地址栏', { exact: true })
  await page.keyboard.press('Control+l')
  await address.fill(url.slice(0, -1))
  await address.press('Enter')
  await page.locator('[data-entry-url$="/page.jpg"]').first().waitFor()
  assert.equal(await address.inputValue(), url)
  assert.equal(await page.evaluate(() => window.localOpen), undefined)
  assert.equal(await page.getByRole('button', { name: 'HTTP 共享' }).count(), 0)
  assert.equal(await page.getByRole('button', { name: '收藏当前文件夹' }).count(), 0)
  await page.reload()
  await page.getByRole('navigation', { name: '当前位置' }).waitFor()
  assert.equal(await address.inputValue(), 'D:\\Documents')
})

test('the star beside the edit button toggles the current folder without submitting the address', async (t) => {
  const page = await explorer(t, () => {
    const state = window.viewDesktop.state
    let favorite
    window.viewDesktop.state = async () => {
      const result = await state()
      if (favorite) result.favorites.push(favorite)
      return result
    }
    window.viewDesktop.setFavorite = async (url, active) => {
      favorite = active ? { name: 'Album', url, localPath: 'D:\\Documents\\Album' } : null
    }
  })
  const field = page.locator('.address-field')
  const address = field.getByLabel('地址栏', { exact: true })
  const button = (name) => field.getByRole('button', { name, exact: true })
  const edit = button('编辑地址')
  const add = button('收藏当前文件夹')
  const remove = button('取消收藏当前文件夹')
  assert.equal(await remove.getAttribute('aria-pressed'), 'true')
  await address.fill('D:/Documents/Album')
  await address.press('Enter')
  assert.equal(await add.getAttribute('aria-pressed'), 'false')
  assert.equal(await page.locator('.directory-actions .star-button').count(), 0)
  for (const width of [1280, 320]) {
    await page.setViewportSize({ width, height: 760 })
    const star = await add.boundingBox()
    const pencil = await edit.boundingBox()
    assert(Math.abs(star.x + star.width - pencil.x) < 1 && star.y === pencil.y)
  }
  await add.click()
  assert.equal(await remove.getAttribute('aria-pressed'), 'true')
  await edit.click()
  await address.fill('D:/Documents/Other')
  assert.equal(await field.locator('.star-button').count(), 0)
  await address.press('Escape')
  await remove.click()
  await add.waitFor()
  assert.equal(await address.inputValue(), 'D:\\Documents\\Album')
  await button('返回首页').click()
  assert.equal(await field.locator('.star-button').count(), 0)
})

test('a missing folder can be unpinned from the tree or error page without retrying the path', async (t) => {
  const page = await explorer(t, () => {
    const folder = { name: 'Missing', url: 'view-file://lost/', localPath: 'H:\\Missing' }
    let pinned = true
    window.indexReads = 0
    window.viewDesktop.state = async () => ({
      favorites: pinned ? [folder] : [], fileFavorites: [], shares: [], server: null,
    })
    window.viewDesktop.directoryIndex = async () => {
      window.indexReads++
      throw new Error("Error invoking remote method 'view:directoryIndex': Error: ENOENT: realpath 'H:\\Missing'")
    }
    window.viewDesktop.directoryDetails = async () => []
    window.viewDesktop.setFavorite = async (url, value) => {
      if (url !== folder.url || value) throw new Error('Wrong bookmark')
      if (!window.canSave) throw new Error('无法保存收藏')
      pinned = false
    }
  })
  const notice = page.getByText('找不到该文件夹，请检查路径或磁盘连接。')
  await notice.waitFor()
  assert.equal(await page.getByText(/ENOENT|view:directoryIndex/).count(), 0)
  const folder = page.locator('.sidebar-place').filter({ hasText: 'Missing' })
  const remove = page.getByRole('menuitem', { name: '取消收藏' })
  await folder.click({ button: 'right' })
  await remove.waitFor()
  await page.keyboard.press('Escape')
  await remove.waitFor({ state: 'hidden' })
  assert(await notice.isVisible())
  await page.locator('.empty-state').getByRole('button', { name: '取消收藏' }).click()
  await page.getByText('无法保存收藏', { exact: true }).waitFor()
  assert(await folder.isVisible())
  await page.evaluate(() => { window.canSave = true })
  await folder.click({ button: 'right' })
  await remove.click()
  await page.getByRole('heading', { name: '还没有收藏的文件夹' }).waitFor()
  assert.equal(await folder.count(), 0)
  assert.equal(await page.evaluate(() => window.indexReads), 1)
})

test('home and My Favorites remove saved folders and files without opening them', async (t) => {
  const page = await explorer(t, () => {
    const folder = { name: 'Archive', url: 'view-file://archive/', localPath: 'D:\\Archive' }
    let favorites = [folder]
    let fileFavorites = [{ name: 'gone.txt', id: 'old-file', localPath: 'H:\\gone.txt' }]
    window.viewDesktop.state = async () => ({ favorites, fileFavorites, shares: [], server: null })
    window.viewDesktop.setFavorite = async (url, value) => {
      if (url === folder.url && !value) favorites = []
    }
    window.viewDesktop.removeFileFavorite = async (id) => {
      fileFavorites = fileFavorites.filter((item) => item.id !== id)
    }
    window.opens = 0
    window.viewDesktop.list = async () => { window.opens++; return [] }
    window.viewDesktop.openFileFavorite = async () => { window.opens++ }
  })
  await page.getByRole('button', { name: '返回首页' }).click()
  const remove = page.getByRole('menuitem', { name: '取消收藏' })
  await page.locator('.location-open').click({ button: 'right' })
  await remove.click()
  await page.getByRole('heading', { name: '还没有收藏的文件夹' }).waitFor()
  await page.getByRole('button', { name: '我的收藏' }).click()
  await page.locator('.location-open').filter({ hasText: 'gone.txt' }).click({ button: 'right' })
  await remove.click()
  await page.getByRole('heading', { name: '还没有收藏' }).waitFor()
  assert.equal(await page.evaluate(() => window.opens), 1)
})

test('one compact directory toolbar leaves room for files and adapts to narrow panes', async (t) => {
  const page = await explorer(t, () => {
    localStorage.setItem(
      'view.explorer.v1',
      JSON.stringify({ layout: 'grid', sources: false, preview: false }),
    )
  })
  const tools = page.locator('.directory-toolbar')
  await tools.getByRole('group', { name: '文件视图' }).waitFor()
  assert.equal(await page.locator('.workspace .pane-heading').count(), 0)
  for (const width of [934, 792, 692, 640, 480, 350, 320]) {
    await page.setViewportSize({ width, height: 760 })
    const height = (await tools.boundingBox()).height
    if (width >= 692) assert(height + (await page.locator('.topbar').boundingBox()).height < 100)
    else assert(height < 85)
    assert((await tools.getByRole('searchbox').boundingBox()).width >= 50)
    assert(await tools.evaluate((el) => el.scrollWidth <= el.clientWidth))
  }
  await tools.getByRole('searchbox').fill('test')
  const status = tools.getByRole('status')
  await status.waitFor()
  assert((await status.boundingBox()).y > (await tools.getByRole('searchbox').boundingBox()).y)
  await tools.getByRole('button', { name: '清除筛选' }).click()
  assert.equal(await status.count(), 0)
})

test('sidebar tree expands one level without reading file details or changing the current view', async (t) => {
  const page = await explorer(t, () => {
    window.indexed = []
    window.details = []
    window.viewDesktop.directoryIndex = async (url) => {
      const path = new URL(url).pathname
      window.indexed.push(path)
      if (path === '/')
        return [
          ['Photos #1', 1],
          ['notes.txt', 0],
          ['Work', 1],
        ]
      if (path === '/Photos%20%231/')
        return [
          ['Day 10', 1],
          ['Day 2', 1],
          ['cover.png', 2],
        ]
      return [['readme.txt', 0]]
    }
    window.viewDesktop.directoryDetails = async (url, names) => {
      window.details.push(new URL(url).pathname)
      return names.map(() => ({}))
    }
  })
  const tree = page.getByRole('tree', { name: 'Documents 目录树' })
  const button = (name) => tree.getByRole('button', { name, exact: true })
  const current = tree.locator('[aria-current=page]')
  const address = page.getByLabel('地址栏')
  await locate(page).click()
  await button('展开目录树 Photos #1').click()
  await button('Day 2').waitFor()
  assert.deepEqual(await tree.locator('.sidebar-place').allTextContents(), [
    'Documents',
    'Photos #1',
    'Day 2',
    'Day 10',
    'Work',
  ])
  assert.equal(await current.textContent(), 'Documents')
  assert.equal(await address.inputValue(), 'D:\\Documents')
  assert.equal(await page.locator('.file-scroll [data-entry-url]').count(), 3)
  assert.deepEqual(await page.evaluate(() => window.indexed), ['/', '/Photos%20%231/'])
  assert.deepEqual(await page.evaluate(() => window.details), ['/'])
  await button('Photos #1').press('ArrowRight')
  assert(await button('Day 2').evaluate((el) => el === document.activeElement))
  await page.keyboard.press('ArrowDown')
  assert(await button('Day 10').evaluate((el) => el === document.activeElement))
  await page.keyboard.press('Enter')
  await page.locator('[data-entry-url][title="readme.txt"]').waitFor()
  assert.equal(await address.inputValue(), 'D:\\Documents\\Photos #1\\Day 10')
  assert.equal(await current.textContent(), 'Day 10')
  await button('收起目录树 Photos #1').click()
  assert.equal(await button('Day 10').count(), 0)
  assert.equal(await address.inputValue(), 'D:\\Documents\\Photos #1\\Day 10')
  await page.keyboard.press('Alt+ArrowLeft')
  await button('Photos #1').waitFor()
  assert.equal(await current.count(), 0)
  await locate(page).click()
  assert.equal(await current.textContent(), 'Documents')
  await page.keyboard.press('Alt+ArrowRight')
  await page.locator('[data-entry-url][title="readme.txt"]').waitFor()
  assert.equal(await button('Day 10').count(), 0)
  await locate(page).click()
  await button('Day 10').waitFor()
  assert.equal(await current.textContent(), 'Day 10')
  await button('Work').click()
  assert.equal(await address.inputValue(), 'D:\\Documents\\Work')
  assert.equal(await current.textContent(), 'Work')
})

test('middle navigation leaves tree selection, branches and scroll alone until locate is pressed', async (t) => {
  const page = await explorer(t, () => {
    window.viewDesktop.list = async (url) => {
      const folder = (name) => ({ name, url: url + name + '/', directory: true })
      if (url === 'view-file://test/')
        return [folder('Album'), ...Array.from({ length: 60 }, (_, i) => folder('Set' + i))]
      if (url.endsWith('/Album/')) return [folder('June')]
      if (url.endsWith('/Album/June/')) return [folder('Day')]
      return []
    }
  })
  const tree = page.getByRole('tree')
  const sidebar = page.locator('.sidebar')
  const selected = tree.locator('[aria-selected=true] > .tree-row .sidebar-place')
  const button = (name) => tree.getByRole('button', { name, exact: true })
  const middle = (name) => page.locator('.file-scroll [data-entry-url][title="' + name + '"]')
  await middle('Album').waitFor()
  assert.equal(await tree.getByRole('treeitem').count(), 1)
  assert.equal(await selected.count(), 0)
  await locate(page).click()
  await button('Album').waitFor()
  assert.equal(await selected.textContent(), 'Documents')
  await sidebar.evaluate((node) => { node.scrollTop = 840 })
  const previous = await sidebar.evaluate((node) => node.scrollTop)
  assert(previous > 500)
  await middle('Album').dblclick()
  await middle('June').dblclick()
  await middle('Day').waitFor()
  assert.equal(await selected.textContent(), 'Documents')
  assert.equal(await button('June').count(), 0)
  assert.equal(await sidebar.evaluate((node) => node.scrollTop), previous)
  await locate(page).click()
  await button('Day').waitFor()
  assert.equal(await selected.textContent(), 'June')
  assert((await sidebar.evaluate((node) => node.scrollTop)) < previous)
  assert.equal(await page.getByLabel('地址栏').inputValue(), 'D:\\Documents\\Album\\June')
  await button('收起目录树 Album').click()
  assert.equal(await selected.count(), 0)
  await locate(page).click()
  await button('June').waitFor()
  assert.equal(await selected.textContent(), 'June')
  await button('Documents').click()
  await middle('Album').waitFor()
  assert.equal(await selected.textContent(), 'Documents')
})

test('sidebar tree shares inline results, drops stale requests and retries just the failed folder', async (t) => {
  const page = await explorer(t, () => {
    window.reads = []
    window.viewDesktop.list = async (url) => {
      const path = new URL(url).pathname
      window.reads.push(path)
      const folder = (name) => ({ name, url: url + name + '/', directory: true })
      if (path === '/') return [folder('Album'), folder('Slow')]
      if (path === '/Album/') return [folder('June')]
      const count = window.reads.filter((value) => value === path).length
      if (count === 1)
        return new Promise((resolve) => {
          window.late = () => resolve([folder('Stale')])
        })
      if (count === 2) throw new Error('Folder unavailable')
      return [folder('Fresh')]
    }
  })
  const tree = page.getByRole('tree')
  const button = (name) => tree.getByRole('button', { name, exact: true })
  await page.getByRole('main').getByRole('button', { name: '展开 Album' }).click()
  await page.locator('[data-entry-url][title="June"]').waitFor()
  await locate(page).click()
  await button('展开目录树 Album').click()
  await button('June').waitFor()
  assert.deepEqual(await page.evaluate(() => window.reads), ['/', '/Album/'])
  await button('展开目录树 Slow').click()
  await tree.getByRole('status').waitFor()
  await button('收起目录树 Slow').click()
  await button('展开目录树 Slow').click()
  await button('读取失败，重试').click()
  await button('Fresh').waitFor()
  await page.evaluate(() => window.late())
  await button('收起目录树 Album').click()
  assert.equal(await button('Stale').count(), 0)
  assert(await button('Fresh').isVisible())
  assert(await page.locator('[data-entry-url][title="June"]').isVisible())
  assert.equal(await page.getByLabel('地址栏').inputValue(), 'D:\\Documents')
})

test('sidebar tree bounds large levels and reveals a direct path in the narrow drawer', async (t) => {
  const page = await explorer(t, () => {
    window.viewDesktop.list = async (url) => {
      const folder = (name) => ({ name, url: url + name + '/', directory: true })
      if (new URL(url).pathname === '/')
        return Array.from({ length: 3000 }, (_, i) => folder('Folder' + i))
      if (url.endsWith('/Folder2510/')) {
        const siblings = Array.from({ length: 58 }, (_, i) => folder('A' + i))
        return [...siblings, folder('Child'), folder('Sibling')]
      }
      return []
    }
  })
  const tree = page.getByRole('tree')
  const select = (name) => tree.getByRole('button', { name, exact: true })
  const drawer = page.getByRole('button', { name: '数据源栏' })
  await locate(page).click()
  await select('Folder0').waitFor()
  assert.equal(await tree.getByRole('treeitem').count(), 65)
  await tree.getByRole('button', { name: /显示更多文件夹/ }).click()
  await select('Folder100').waitFor()
  await page.setViewportSize({ width: 375, height: 680 })
  await tree.waitFor({ state: 'hidden' })
  const address = page.getByLabel('地址栏')
  await address.fill('D:\\Documents\\Folder2510\\Child')
  await address.press('Enter')
  await page.getByRole('heading', { name: '空文件夹' }).waitFor()
  await drawer.click()
  assert.equal(await select('Folder2510').count(), 0)
  await locate(page).click()
  await select('Sibling').waitFor()
  assert.equal(await tree.locator('[aria-current=page]').textContent(), 'Child')
  assert((await tree.getByRole('treeitem').count()) < 200)
  assert(
    await select('Child').evaluate((node) => {
      const pane = node.closest('.sidebar')
      const bounds = pane.getBoundingClientRect()
      const row = node.getBoundingClientRect()
      return (
        row.top >= bounds.top && row.bottom <= bounds.bottom && pane.scrollWidth <= pane.clientWidth
      )
    }),
  )
  await select('收起目录树 Folder2510').click()
  assert(await tree.isVisible())
  await select('展开目录树 Folder2510').click()
  await select('Sibling').click()
  await tree.waitFor({ state: 'hidden' })
  assert.equal(await address.inputValue(), 'D:\\Documents\\Folder2510\\Sibling')
})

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

test('default suffix order groups photos and videos, and switching back to name works', async (t) => {
  const page = await explorer(t, () => {
    window.viewDesktop.list = async (url) =>
      ['10.JPG', '4.webm', '3.PNG', '2.jpg', '1.mp4', 'b.2/', 'a.3/'].map((name) => ({
        name: name.replace(/\/$/, ''),
        directory: name.endsWith('/'),
        url: url + name,
      }))
  })
  const sort = page.getByLabel('排序依据')
  const items = () =>
    page.locator('[data-entry-url]').evaluateAll((rows) => rows.map((r) => r.title))
  const grouped = ['a.3', 'b.2', '2.jpg', '10.JPG', '3.PNG', '1.mp4', '4.webm']
  const named = ['a.3', 'b.2', '1.mp4', '2.jpg', '3.PNG', '4.webm', '10.JPG']
  await page.locator('.entry-row[data-entry-url]').first().waitFor()
  assert.equal(await sort.inputValue(), 'type')
  assert.deepEqual(await items(), grouped)
  await sort.selectOption('name')
  assert.deepEqual(await items(), named)
  await page.reload()
  await page.locator('.entry-row[data-entry-url]').first().waitFor()
  assert.equal(await sort.inputValue(), 'name')
  assert.deepEqual(await items(), named)
  await sort.selectOption('type')
  assert.deepEqual(await items(), grouped)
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
  await page.locator('.sidebar').waitFor({ state: 'hidden' })
  assert(await page.locator('.workspace').evaluate((e) => e.scrollWidth <= e.clientWidth))
})

test('refresh repeats a recursive search even when only a descendant changed', async (t) => {
  const page = await explorer(t, () => {
    window.childName = 'old.txt'
    window.scans = 0
    window.viewDesktop.list = async (url) => {
      if (!url.endsWith('/nested/')) return [{ name: 'nested', url: url + 'nested/', directory: true }]
      window.scans++
      return [{ name: window.childName, url: url + window.childName, directory: false }]
    }
  })
  const search = page.getByLabel('搜索文件', { exact: true })
  await search.fill('.txt')
  await page.getByRole('button', { name: '搜索包含子目录' }).click()
  await page.locator('[data-entry-url$="/old.txt"]').waitFor()
  await page.evaluate(() => { window.childName = 'new.txt' })
  await page.locator('.file-scroll').click({ button: 'right' })
  await page.getByRole('menuitem', { name: '刷新' }).click()
  await page.locator('[data-entry-url$="/new.txt"]').waitFor()
  assert.equal(await search.inputValue(), '.txt')
  assert.equal(await page.locator('[data-entry-url$="/old.txt"]').count(), 0)
  assert.equal(await page.evaluate(() => window.scans), 2)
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

test('fullscreen PDF fits facing pages, turns within the document and keeps the chosen page', async (t) => {
  const page = await explorer(t, () => {
    localStorage.setItem('view.explorer.v1', JSON.stringify({ right: 25 }))
    window.viewDesktop.list = async () =>
      ['magazine.pdf', 'other.pdf'].map((name) => ({
        name,
        directory: false,
        url: location.origin + '/docs/' + name,
        fileId: 'stable-' + name,
        size: 10000,
      }))
  })
  await page.route('**/docs/*', (route) =>
    route.fulfill({ contentType: 'application/pdf', body: samplePdf(76, 600, 840) }),
  )
  const button = (name) => page.getByRole('button', { name, exact: true })
  await page.locator('[data-entry-url]').filter({ hasText: 'magazine.pdf' }).click()
  await button('下一页').click()
  await page.locator('canvas[aria-label="第 2 页"]').waitFor()
  const files = page.locator('.preview-heading .steps')
  assert.equal(await page.locator('.preview-footer').count(), 0)
  assert(await files.getByText('文件 1 / 2', { exact: true }).isHidden())
  assert(await button('上一个').isDisabled())
  for (const selector of ['.preview-heading', '.pdf-pagination']) {
    const row = page.locator(selector)
    const box = await row.boundingBox()
    assert(box.width <= 320 && box.height < 50, selector + ' should fit in a single row')
    assert(await row.evaluate((el) => el.scrollWidth <= el.clientWidth))
  }
  await button('下一个').click()
  await page.locator('.preview-heading h2').filter({ hasText: 'other.pdf' }).waitFor()
  await page.locator('canvas[aria-label="第 1 页"]').waitFor()
  await button('上一个').click()
  await page.locator('canvas[aria-label="第 2 页"]').waitFor()
  await button('放大预览').click()
  await files.getByText('文件 1 / 2', { exact: true }).waitFor()
  assert.equal(await page.locator('.preview-footer').count(), 0)
  const fit = page.getByLabel('缩放方式', { exact: true })
  await fit.click()
  const option = fit.locator('option:checked')
  await option.waitFor()
  assert((await option.boundingBox()).width > (await fit.boundingBox()).width)
  await page.keyboard.press('Escape')
  await option.waitFor({ state: 'hidden' })
  assert.equal(await fit.inputValue(), 'width')
  await button('返回列表').click()
  await button('预览全屏').click()
  const bar = page.getByRole('toolbar', { name: '全屏操作' })
  await bar.waitFor()
  const canvas = page.locator('.pdf-page canvas')
  const expectPages = (...numbers) =>
    page.waitForFunction(
      (labels) => {
        const pages = document.querySelectorAll('.pdf-page canvas')
        return (
          pages.length === labels.length &&
          labels.every((label, i) => pages[i].getAttribute('aria-label') === label)
        )
      },
      numbers.map((n) => '第 ' + n + ' 页'),
    )
  const pane = page.locator('.pdf-page')
  const hasScroll = (el) => el.scrollWidth > el.clientWidth || el.scrollHeight > el.clientHeight
  await expectPages(2, 3)
  assert.equal(await bar.count(), 1)
  const fixedBars = page.locator('.preview-heading:visible, .preview-footer:visible, .pdf-pagination:visible')
  assert.equal(await fixedBars.count(), 0)
  assert.deepEqual(await pane.boundingBox(), { x: 0, y: 0, ...page.viewportSize() })
  const left = await canvas.first().boundingBox()
  const right = await canvas.last().boundingBox()
  assert.equal(left.height, page.viewportSize().height)
  assert.equal(right.height, left.height)
  assert(left.x + left.width <= right.x)
  assert.equal(await pane.evaluate(hasScroll), false)

  await button('上一页').click()
  await expectPages(1)
  await page.keyboard.press('ArrowRight')
  await expectPages(2, 3)
  await page.mouse.move(400, 400)
  await page.mouse.wheel(0, 100)
  await expectPages(4, 5)
  await page.setViewportSize({ width: 390, height: 780 })
  await expectPages(4)
  assert.equal(await pane.evaluate(hasScroll), false)
  await page.setViewportSize({ width: 1920, height: 1080 })
  await expectPages(4, 5)
  await page.keyboard.press('End')
  await expectPages(76)
  await page.keyboard.press('PageUp')
  await expectPages(74, 75)

  const position = bar.getByLabel('全屏工具栏')
  const number = bar.getByTitle('跳转到页码')
  assert.equal(await number.innerText(), '第 74–75 / 76 页')
  await position.selectOption('left')
  const side = await bar.boundingBox()
  assert(side.width <= 64)
  assert.equal(await number.innerText(), '74–75\n共 76 页')
  await number.click()
  assert.deepEqual(await bar.boundingBox(), side)
  await bar.getByLabel('跳转到页码').fill('3')
  await page.keyboard.press('Enter')
  await expectPages(2, 3)
  assert.deepEqual(await bar.boundingBox(), side)
  await position.selectOption('right')
  await button('双页阅读').click()
  await expectPages(3)
  assert.equal(await number.innerText(), '3\n共 76 页')
  assert.equal((await bar.boundingBox()).width, side.width)
  await position.selectOption('bottom')
  assert.equal(await number.innerText(), '第 3 / 76 页')
  await button('适应宽度').click()
  await page.waitForFunction(() => document.querySelector('.pdf-page').scrollHeight > innerHeight)
  await bar.getByTitle('适应整页').click()
  await page.waitForFunction(() => document.querySelector('.pdf-page').scrollHeight === innerHeight)
  await button('放大 PDF').click()
  await page.waitForFunction(() => document.querySelector('.pdf-page').scrollHeight > innerHeight)
  await button('退出预览全屏').click()
  await page.locator('.pdf-pagination').getByText('第 3 / 76 页').waitFor()
  assert.equal(await fit.inputValue(), 'page')
  await button('预览全屏').click()
  await bar.getByText('125%').waitFor()
  await bar.getByTitle('适应整页').click()
  await bar.getByText('整页').waitFor()
  await page.waitForFunction(
    () => document.querySelector('.pdf-page canvas').clientHeight === innerHeight,
  )
  assert.equal(await pane.evaluate(hasScroll), false)
})

function samplePdf(count = 2, width = 200, height = 200, sizes = []) {
  const kids = Array.from({ length: count }, (_, i) => (i + 3) + ' 0 R').join(' ')
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    `<< /Type /Pages /Kids [${kids}] /Count ${count} >>`,
    ...Array.from({ length: count }, (_, i) => {
      const [w, h, rotation = 0] = sizes[i] ?? [width, height]
      const content = sizes.length ? '/Contents ' + (count + 3 + i) + ' 0 R' : ''
      return `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${w} ${h}] /Rotate ${rotation} /Resources << >> ${content} >>`
    }),
    ...sizes.map(([w, h, , rect = [0, 0, w, h]], i) => {
      const stream = `0.${i + 1} 0 0 rg ${rect.join(' ')} re f\n`
      return `<< /Length ${stream.length} >>\nstream\n${stream}endstream`
    }),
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
    `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n` +
    offsets.join('') +
    `trailer\n<< /Root 1 0 R /Size ${objects.length + 1} >>\nstartxref\n` +
    start +
    '\n%%EOF\n'
  )
}

test('sound page turns advance one fullscreen PDF spread', async (t) => {
  const page = await explorer(t, () => {
    window.viewDesktop.list = async () => [{
      name: 'book.pdf', directory: false, url: location.origin + '/docs/book.pdf',
    }]
  })
  await page.evaluate(mockMicrophone)
  await page.route('**/docs/book.pdf', (route) => route.fulfill({
    contentType: 'application/pdf', body: samplePdf(6, 600, 840),
  }))
  await page.locator('[data-entry-url$="/book.pdf"]').click()
  await page.getByRole('button', { name: '预览全屏', exact: true }).click()
  await page.getByLabel('页面布局', { exact: true }).selectOption('double')
  await page.locator('.pdf-page canvas[aria-label="第 1 页"]').waitFor()
  await page.getByRole('button', { name: '下一页', exact: true }).click()
  await page.locator('.pdf-page canvas[aria-label="第 3 页"]').waitFor()
  await turnBySound(page)
  await page.locator('.pdf-page canvas[aria-label="第 5 页"]').waitFor()
  assert(await page.locator('.pdf-page canvas[aria-label="第 4 页"]').isVisible())
})

test('PDF spread gap and cover settings follow the viewer while each document keeps its target page', async (t) => {
  const page = await explorer(t, () => {
    window.viewDesktop.list = async () => ['a.pdf', 'b.pdf'].map((name) => ({
      name, directory: false, url: location.origin + '/docs/' + name, fileId: name,
    }))
  })
  await page.setViewportSize({ width: 1680, height: 760 })
  await page.route('**/docs/*', (route) => route.fulfill({
    contentType: 'application/pdf', body: samplePdf(5, 400, 1000),
  }))
  const button = (name) => page.getByRole('button', { name, exact: true })
  const panel = page.getByRole('dialog', { name: '设置', exact: true })
  const gap = panel.getByRole('slider', { name: 'PDF 双页面间距' })
  const cover = panel.getByRole('switch', { name: 'PDF 封面独立显示' })
  const openSettings = async () => {
    await button('设置').click()
    await openViewerSettings(page, 'PDF')
  }
  const expectSpread = (pages, gap = 0) => page.waitForFunction(({ pages, gap }) => {
    const canvases = document.querySelectorAll('.pdf-page canvas')
    if (canvases.length !== pages.length ||
        pages.some((n, i) => canvases[i].getAttribute('aria-label') !== '第 ' + n + ' 页')) return false
    if (pages.length === 1) return true
    const [left, right] = Array.from(canvases, (canvas) => canvas.getBoundingClientRect())
    return Math.abs(right.left - left.right - gap) < 0.1
  }, { pages, gap })

  await page.locator('[data-entry-url]').filter({ hasText: 'a.pdf' }).click()
  await page.getByLabel('页面布局', { exact: true }).selectOption('double')
  await expectSpread([1])
  await button('下一页').click()
  await expectSpread([2, 3])
  await openSettings()
  assert.equal(await gap.inputValue(), '0')
  assert.equal(await cover.getAttribute('aria-checked'), 'true')
  await gap.fill('12')
  await cover.click()
  await button('保存设置').click()
  // The current target is still page 2, now on the right side of the first spread.
  await expectSpread([1, 2], 12)
  await button('下一页').click()
  await expectSpread([3, 4], 12)
  await button('下一页').click()
  await expectSpread([5])
  assert(await button('下一页').isDisabled())
  await button('上一页').click()
  await expectSpread([3, 4], 12)
  await button('下一个').click()
  await expectSpread([1, 2], 12)
  await button('上一个').click()
  await expectSpread([3, 4], 12)

  await openSettings()
  assert.equal(await gap.inputValue(), '12')
  assert.equal(await cover.getAttribute('aria-checked'), 'false')
  await button('恢复本页默认值').click()
  await button('保存设置').click()
  // Turning back from page 5 saved page 4 for a.pdf. The default pairs it with 5.
  await expectSpread([4, 5])
  await button('下一个').click()
  await expectSpread([1])
})

test('PDF white-margin cropping follows each rotated page and full-bleed spreads have no seam', async (t) => {
  const page = await explorer(t, () => {
    window.viewDesktop.list = async () => [{
      name: 'margins.pdf', directory: false, url: location.origin + '/docs/margins.pdf', fileId: 'margins',
    }]
  })
  await page.setViewportSize({ width: 2048, height: 840 })
  const sizes = [[600, 800, 0, [60, 220, 300, 500]], [800, 600, 90, [230, 100, 450, 270]],
    [600, 800], [600, 800]]
  await page.route('**/docs/*', (route) => route.fulfill({
    contentType: 'application/pdf', body: samplePdf(4, 600, 800, sizes),
  }))
  const button = (name) => page.getByRole('button', { name, exact: true })
  const panel = page.getByRole('dialog', { name: '设置', exact: true })
  const toggle = panel.getByRole('switch', { name: 'PDF 自动裁剪白边' })
  const settings = async () => {
    await button('设置').click()
    await openViewerSettings(page, 'PDF')
  }
  // Use pixel samples as well as canvas dimensions. The two illustrations
  // have different asymmetric margins and the second PDF page is pre-rotated.
  const expectPages = (first, count, ratio, filled) => page.waitForFunction(({ first, count, ratio, filled }) => {
    const pages = [...document.querySelectorAll('.pdf-page canvas')]
    if (pages.length !== count) return false
    return pages.every((canvas, index) => {
      const n = first + index
      if (canvas.getAttribute('aria-label') !== '第 ' + n + ' 页' ||
          Math.abs(canvas.width / canvas.height - ratio) > 0.025) return false
      const ctx = canvas.getContext('2d')
      const pixel = (x, y) => ctx.getImageData(x * canvas.width, y * canvas.height, 1, 1).data[0]
      const ink = (x, y) => Math.abs(pixel(x, y) - 25.5 * n) < 2
      if (!filled) return pixel(0.03, 0.03) === 255
      return ink(0.04, 0.04) && ink(0.96, 0.04) && ink(0.04, 0.96) && ink(0.96, 0.96)
    })
  }, { first, count, ratio, filled })

  async function expectSeamless(first) {
    const [left, right] = await page.locator('.pdf-page canvas').evaluateAll((canvases) => canvases.map((el, i) => {
      const x = i ? 0 : el.width - 1
      const color = el.getContext('2d').getImageData(x, el.height / 2, 1, 1).data[0]
      return { edge: i ? el.getBoundingClientRect().left : el.getBoundingClientRect().right,
        color, shadow: getComputedStyle(el).boxShadow }
    }))
    assert.equal(left.edge, right.edge)
    assert.equal(left.shadow, 'none')
    assert.equal(right.shadow, 'none')
    assert(Math.abs(left.color - 25.5 * first) < 2 && Math.abs(right.color - 25.5 * (first + 1)) < 2)
  }
  await page.locator('[data-entry-url]').filter({ hasText: 'margins.pdf' }).click()
  await expectPages(1, 1, 0.75, false)
  await settings()
  assert.equal(await toggle.getAttribute('aria-checked'), 'false')
  await panel.getByLabel('PDF 页面布局').selectOption('double')
  await panel.getByRole('switch', { name: 'PDF 封面独立显示' }).click()
  await toggle.click()
  await button('保存设置').click()
  await expectPages(1, 2, 0.6, true)
  await expectSeamless(1)
  for (const ratio of [1 / 0.6, 0.6, 1 / 0.6, 0.6]) {
    await button('旋转 PDF').click()
    await expectPages(1, 2, ratio, true)
  }
  await button('下一页').click()
  await expectPages(3, 2, 0.75, true)
  await expectSeamless(3)
  await button('上一页').click()
  await expectPages(1, 2, 0.6, true)
  await settings()
  assert.equal(await toggle.getAttribute('aria-checked'), 'true')
  await toggle.click()
  await button('保存设置').click()
  await expectPages(1, 2, 0.75, false)
})

test('mixed PDF pages preserve pairing, target, fit and layout across resizes and reloads', async (t) => {
  const page = await explorer(t, () => {
    window.viewDesktop.list = async () =>
      ['marked.pdf', 'independent.pdf'].map((name) => ({
        name, directory: false, url: location.origin + '/docs/' + name, fileId: name,
      }))
  })
  const sizes = [[800, 450], [400, 600], [600, 400, 90], [800, 450], [400, 600],
    [400, 600], [400, 600], [500, 500], [200, 1800]]
  await page.route('**/docs/*', (route) => route.fulfill({
    contentType: 'application/pdf', body: samplePdf(sizes.length, 400, 600, sizes),
  }))
  const choose = (name) => page.locator('[data-entry-url]').filter({ hasText: name }).click()
  const button = (name) => page.getByRole('button', { name, exact: true })
  const layout = page.getByLabel('页面布局', { exact: true })
  const area = page.locator('.pdf-page')
  const expectSpread = (...pages) => page.waitForFunction(({ pages, sizes }) => {
    const pane = document.querySelector('.pdf-page')?.getBoundingClientRect()
    const canvases = document.querySelectorAll('.pdf-page canvas')
    if (!pane || pages.length !== canvases.length) return false
    return pages.every((n, i) => {
      const canvas = canvases[i]
      const box = canvas.getBoundingClientRect()
      const [width, height, rotation] = sizes[n - 1]
      const ratio = rotation === 90 ? height / width : width / height
      const red = canvas.getContext('2d').getImageData(canvas.width / 2, canvas.height / 2, 1, 1).data[0]
      return canvas.getAttribute('aria-label') === '第 ' + n + ' 页' &&
        Math.abs(red - 25.5 * n) < 2 && Math.abs(box.width / box.height - ratio) < 0.01 &&
        box.left >= pane.left - 1 && box.right <= pane.right + 1 &&
        box.top >= pane.top - 1 && box.bottom <= pane.bottom + 1
    })
  }, { pages, sizes })
  await choose('marked.pdf')
  await expectSpread(1)
  await page.getByLabel('缩放方式', { exact: true }).selectOption('page')
  await button('预览全屏').click()
  await expectSpread(1)
  for (const pages of [[2, 3], [4], [5], [6, 7]]) {
    await button('下一页').click()
    await expectSpread(...pages)
  }
  for (const pages of [[5], [4], [2, 3]]) {
    await page.keyboard.press('ArrowLeft')
    await expectSpread(...pages)
  }
  await page.getByTitle('跳转到页码').click()
  await page.getByLabel('跳转到页码').fill('5')
  await page.keyboard.press('Enter')
  await expectSpread(5)
  await page.setViewportSize({ width: 2160, height: 800 })
  await expectSpread(4, 5)
  await page.setViewportSize({ width: 390, height: 780 })
  await expectSpread(5)
  await layout.selectOption('double')
  await expectSpread(5)
  await page.setViewportSize({ width: 1280, height: 800 })
  await expectSpread(4, 5)
  await layout.selectOption('single')
  await expectSpread(5)
  await area.focus()
  await page.keyboard.press('End')
  await expectSpread(9)
  await button('适应宽度').click()
  await page.waitForFunction(() => document.querySelector('.pdf-page').scrollHeight > innerHeight)
  await page.getByTitle('适应整页').click()
  await expectSpread(9)
  await button('退出预览全屏').click()
  await expectSpread(9)
  await area.focus()
  await page.keyboard.press('Home')
  await expectSpread(1)
  await choose('independent.pdf')
  await expectSpread(1)
  assert.equal(await layout.inputValue(), 'single')
  assert.equal(await page.getByLabel('缩放方式', { exact: true }).inputValue(), 'page')
  await layout.selectOption('double')
  await page.reload()
  await button('浏览历史').click()
  await page.locator('.location-open').filter({ hasText: 'marked.pdf' }).click()
  await expectSpread(1)
  assert.equal(await layout.inputValue(), 'double')
  await page.locator('.pdf-pagination').getByText('整页', { exact: true }).waitFor()
  await choose('independent.pdf')
  await expectSpread(1)
  assert.equal(await layout.inputValue(), 'double')
  await button('浏览历史').click()
  await button('清除历史').click()
  await button('确认清除').click()
  assert.equal(await page.evaluate(() => localStorage.getItem('view.reading.v1')), null)
  await button('所有位置').click()
  await page.locator('.location-open').click()
  await choose('marked.pdf')
  await expectSpread(1)
  assert.equal(await layout.inputValue(), 'double')
  assert.equal(await page.getByLabel('缩放方式', { exact: true }).inputValue(), 'page')
})

test('PDF migrates reader preferences, shares zoom and rotation and restores separate pages', async (t) => {
  const page = await explorer(t, () => {
    const id = (type, name) => JSON.stringify([type, name, null, null])
    localStorage.setItem('view.reading.v1', JSON.stringify([
      { id: id('epub', 'novel'), value: 1.5, location: { node: 1, offset: 5 }, layout: 'double', flow: 'paged' },
      { id: id('pdf', 'a.pdf'), value: 3, layout: 'single', fit: 'page' },
      { id: id('pdf', 'b.pdf'), value: 2, layout: 'double', fit: 'width' },
    ]))
    window.viewDesktop.list = async () => ['a.pdf', 'b.pdf'].map((name) => ({
      name, directory: false, url: location.origin + '/docs/' + name, fileId: name,
    }))
  })
  await page.route('**/docs/*', (route) => route.fulfill({
    contentType: 'application/pdf', body: samplePdf(3, 300, 600),
  }))
  const choose = (name) => page.locator('[data-entry-url]').filter({ hasText: name }).click()
  const button = (name) => page.getByRole('button', { name, exact: true })
  await choose('b.pdf')
  await page.locator('canvas[aria-label="第 2 页"]').waitFor()
  assert.equal(await page.getByLabel('页面布局', { exact: true }).inputValue(), 'single')
  assert.equal(await page.getByLabel('缩放方式', { exact: true }).inputValue(), 'page')
  await button('旋转 PDF').click()
  await button('放大 PDF').click()
  await choose('a.pdf')
  const canvas = page.locator('canvas[aria-label="第 3 页"]')
  await canvas.waitFor()
  assert(await canvas.evaluate((el) => el.clientWidth > el.clientHeight))
  assert.equal(await page.locator('.pdf-fit > span').innerText(), '125%')
  const positions = await page.evaluate(() => JSON.parse(localStorage.getItem('view.reading.v1')))
  assert(positions.every((entry) => !('layout' in entry) && !('fit' in entry) && !('flow' in entry)))
  assert.deepEqual(positions.find((entry) => entry.id.includes('novel')).location, { node: 1, offset: 5 })
})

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
      ? route.fulfill({ contentType: 'application/pdf', body: samplePdf() })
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

test('a single row of masonry photos fits the file pane without cropping or phantom scrolling', async (t) => {
  const page = await explorer(t, () => {
    localStorage.setItem('view.explorer.v1', JSON.stringify({
      layout: 'masonry', sources: false, preview: false,
    }))
    const photos = [
      ['portrait.jpg', 2, 3],
      ['portrait-tall.jpg', 1, 3],
      ['panorama.jpg', 4, 1],
    ]
    window.viewDesktop.list = async (url) => photos.map(([name, w, h]) => ({
      name, directory: false, url: url + name,
      thumbnailUrl: 'data:image/svg+xml,' + encodeURIComponent(
        '<svg xmlns="http://www.w3.org/2000/svg" width="' + w * 100 + '" height="' + h * 100 + '"/>',
      ),
    }))
    window.viewDesktop.imageDimensions = async (urls) => urls.map((url) => {
      // This photo only gets its dimensions once the thumbnail has decoded.
      if (url.endsWith('portrait-tall.jpg')) return null
      const [, width, height] = photos.find(([name]) => url.endsWith('/' + name))
      return { width, height }
    })
  })
  const search = page.getByLabel('搜索文件', { exact: true })
  const check = async (query, ratios) => {
    await search.fill(query)
    const aspect = ratios.reduce((a, b) => a + b)
    // Already decoded images can still have the old size until ResizeObserver runs.
    await page.waitForFunction(({ count, aspect }) => {
      const pane = document.querySelector('.file-scroll')
      const block = document.querySelector('.masonry-block:not([data-pending])')
      const fitted = Math.min(pane.clientHeight, pane.clientWidth / aspect)
      return block && block.querySelectorAll('img[data-loaded]').length === count &&
        !block.querySelector('[data-fallback]') && Math.abs(block.clientHeight - fitted) < 1
    }, { count: ratios.length, aspect })
    const { width, height, scrollHeight, tiles } = await page.locator('.file-scroll').evaluate((pane) => ({
      width: pane.clientWidth,
      height: pane.clientHeight,
      scrollHeight: pane.scrollHeight,
      tiles: [...pane.querySelectorAll('.masonry-photo')].map((el) => {
        const rect = el.getBoundingClientRect()
        return { left: rect.left - pane.getBoundingClientRect().left, width: rect.width, height: rect.height }
      }),
    }))
    assert.equal(scrollHeight, height)
    const fitted = Math.min(height, width / aspect)
    let left = (width - fitted * aspect) / 2
    for (const [i, tile] of tiles.entries()) {
      assert(Math.abs(tile.left - left) < 1)
      assert(Math.abs(tile.height - fitted) < 1)
      assert(Math.abs(tile.width - fitted * ratios[i]) < 1)
      left += tile.width
    }
  }
  await check('portrait.jpg', [2 / 3])
  await page.setViewportSize({ width: 1280, height: 540 })
  await check('portrait.jpg', [2 / 3])
  await check('portrait', [1 / 3, 2 / 3])
  await page.setViewportSize({ width: 1280, height: 940 })
  await check('portrait', [1 / 3, 2 / 3])
  await check('panorama', [4])
})

test('masonry keeps the visible photo anchored when late portrait thumbnails change the group height', async (t) => {
  const page = await explorer(t, () => {
    localStorage.setItem('view.explorer.v1', JSON.stringify({
      layout: 'masonry', sources: false, preview: false, sizes: { masonry: 150 },
      viewer: { browsing: { screens: 3, warm: 'off' } },
    }))
    window.viewDesktop.list = async (url) => {
      await new Promise((resolve) => { window.releaseListing = resolve })
      return Array.from({ length: 57 }, (_, i) => ({
        name: String(i).padStart(2, '0') + '.jpg',
        directory: false,
        url: url + i,
        thumbnailUrl: location.origin + '/portrait/' + i,
      }))
    }
    window.viewDesktop.imageDimensions = async (urls) =>
      urls.map((url) => Number(new URL(url).pathname.slice(1)) < 29 ? null : { width: 2, height: 3 })
  })
  const gate = Promise.withResolvers()
  await page.route('**/portrait/*', async (route) => {
    const i = Number(new URL(route.request().url()).pathname.split('/').pop())
    if (i < 29) await gate.promise
    return route.fulfill({
      contentType: 'image/svg+xml',
      body: '<svg xmlns="http://www.w3.org/2000/svg" width="200" height="300"></svg>',
    })
  })
  await page.setViewportSize({ width: 1048, height: 660 })
  await page.waitForFunction(() => !!window.releaseListing)
  await page.evaluate(() => window.releaseListing())
  const groups = page.locator('.masonry-block:not([data-pending])')
  await groups.nth(1).waitFor()
  const first = groups.first()
  assert.equal(await first.locator('[data-fallback]').count(), 29)
  const anchor = await page.locator('.file-scroll').evaluate((scroller) => {
    scroller.scrollTop = 180
    const top = scroller.getBoundingClientRect().top
    const tile = [...scroller.querySelectorAll('.masonry-photo')].find((item) =>
      item.getBoundingClientRect().bottom > top,
    )
    const rect = tile.getBoundingClientRect()
    return { name: tile.getAttribute('aria-label'), fraction: (top - rect.top) / rect.height }
  })
  gate.resolve()
  await first.locator('[data-fallback]').first().waitFor({ state: 'detached' })
  const offset = await first.getByRole('button', { name: anchor.name, exact: true }).evaluate(
    (node, fraction) => {
      const rect = node.getBoundingClientRect()
      return rect.top + rect.height * fraction - node.closest('.file-scroll').getBoundingClientRect().top
    }, anchor.fraction,
  )
  assert(Math.abs(offset) < 1, 'the photo moved by ' + offset + 'px')
  const [a, b] = await Promise.all([first.boundingBox(), groups.nth(1).boundingBox()])
  assert(Math.abs(a.y + a.height - b.y) < 1)
  const tiles = await first.locator('.masonry-photo').evaluateAll((items) =>
    items.map((item) => {
      const { x, width, height } = item.getBoundingClientRect()
      return { x, ratio: height / width }
    }),
  )
  assert.equal(new Set(tiles.map((tile) => tile.x)).size, 7)
  assert(tiles.every((tile) => Math.abs(tile.ratio - 1.5) < 0.01))
})

test('dense masonry reveals concurrent groups in order and skips distant image headers', async (t) => {
  const page = await explorer(t, () => {
    localStorage.setItem('view.explorer.v1', JSON.stringify({
      layout: 'masonry', preview: false, sizes: { masonry: 60 },
    }))
    window.viewDesktop.list = async (url) =>
      Array.from({ length: 4800 }, (_, i) => ({
        name: String(i).padStart(4, '0') + '.png',
        directory: false,
        url: url + i,
        thumbnailUrl: 'data:image/gif;base64,R0lGODlhAQABAAD/ACwAAAAAAQABAAACADs=',
      }))
    window.reads = []
    window.viewDesktop.imageDimensions = async (urls) => {
      const first = Number(new URL(urls[0]).pathname.slice(1))
      window.reads.push(first)
      if (first === 0) await new Promise((resolve) => setTimeout(resolve, 145))
      return urls.map(() => ({ width: 1, height: first === 0 ? 2 : 1 }))
    }
    window.outOfOrder = false
    const observer = new MutationObserver(() => {
      const blocks = document.querySelectorAll('.masonry-block')
      if (blocks[0]?.hasAttribute('data-pending') && blocks[1] && !blocks[1].hasAttribute('data-pending'))
        window.outOfOrder = true
    })
    observer.observe(document, { subtree: true, childList: true, attributeFilter: ['data-pending'] })
  })
  const blocks = page.locator('.masonry-block:not([data-pending])')
  await blocks.nth(1).waitFor()
  const { outOfOrder, reads } = await page.evaluate(() => ({
    outOfOrder: window.outOfOrder,
    reads: window.reads,
  }))
  assert.equal(outOfOrder, false)
  assert(reads.includes(0) && reads.includes(48))
  assert(reads.every((first) => first < 480))
  const first = await blocks.first().boundingBox()
  const second = await blocks.nth(1).boundingBox()
  assert(Math.abs(first.y + first.height - second.y) < 1)
  assert(Math.abs(first.height / second.height - 2) < 0.01)
})
