import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { readFile, writeFile } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright'
import { startSharing } from '../../apps/desktop/src/sharing/server.mjs'
import { fixturePath, testDirectory } from '../paths.mjs'

const webRoot = fileURLToPath(new URL('../../apps/web/dist/', import.meta.url))
const original = fixturePath('sample.png')
const thumbnail = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGNwSxEBAAGyAL8qPndSAAAAAElFTkSuQmCC',
  'base64',
)

test('hosted grid loads only nearby advertised thumbnails; a failed thumbnail can still open the original', async (t) => {
  const folder = await testDirectory('thumbnails', t)
  const png = await readFile(original)
  const files = Array.from({ length: 72 }, (_, i) => String(i + 1).padStart(3, '0') + '.png')
  files[0] = '001 unavailable.png'
  files[1] = '002 photo #1.png'
  files[2] = '003 movie.webm'
  await Promise.all(files.map((name) => writeFile(join(folder, name), png)))
  const note = '000 notes.txt'
  await writeFile(join(folder, note), 'An entry without a thumbnail.')

  const key = randomUUID()
  const generated = []
  const shares = [{ id: 'photos', name: '相册', path: folder }]
  const server = await startSharing({
    host: '127.0.0.1',
    webRoot,
    accessKey: key,
    getShares: () => shares,
    getThumbnail: async (file) => {
      const name = basename(file)
      generated.push(name)
      return name === files[0] ? null : { data: thumbnail, mime: 'image/png', duration: name === files[2] ? 3671 : undefined }
    },
  })
  t.after(() => server.stop())
  const browser = await chromium.launch({ executablePath: process.env.VIEW_CHROMIUM_PATH })
  t.after(() => browser.close())
  const context = await browser.newContext({ viewport: { width: 960, height: 640 } })
  t.after(() => context.close())
  const page = await context.newPage()
  const origin = 'http://127.0.0.1:' + server.port
  const requests = []
  page.on('request', (request) => {
    const url = new URL(request.url())
    if (url.pathname.startsWith('/files/photos/') && !url.pathname.endsWith('/')) requests.push(url)
  })
  await page.goto(origin)
  await page.getByLabel('访问密钥', { exact: true }).fill(key)
  await page.getByRole('button', { name: '打开共享位置' }).click()
  const indexUrl = origin + '/files/photos/'
  const [index] = await Promise.all([
    page.waitForResponse(indexUrl),
    page.getByRole('main').getByRole('button', { name: /相册/ }).click(),
  ])
  const advertised = await page.evaluate(
    ({ markup, base }) => {
      const document = new DOMParser().parseFromString(markup, 'text/html')
      return Object.fromEntries(
        [...document.querySelectorAll('a[data-thumbnail]')].map((a) => [
          a.dataset.name,
          new URL(a.dataset.thumbnail, base).href,
        ]),
      )
    },
    { markup: await index.text(), base: indexUrl },
  )
  await page.getByRole('button', { name: /072\.png/ }).waitFor()
  assert.equal(Object.keys(advertised).length, files.length)
  assert.equal(advertised[note], undefined)
  assert.deepEqual(requests, [], 'List view should only read the directory index')
  assert.deepEqual(generated, [])

  // Keep the mixed image/video fixtures in the first viewport for the lazy-loading checks.
  await page.getByLabel('排序依据').selectOption('name')
  const failed = page.waitForResponse(
    (res) => res.url().startsWith(advertised[files[0]]) && res.status() === 404,
  )
  await page.getByRole('button', { name: '网格视图' }).click()
  // Use the actual grid geometry so the test works with different column counts and fonts.
  const rows = await page.locator('button[data-entry-url]').evaluateAll((cards) =>
    cards.map((card) => ({
      name: decodeURIComponent(new URL(card.dataset.entryUrl).pathname.split('/').pop()),
      screens: card.querySelector('.thumbnail').getBoundingClientRect().top / innerHeight,
    })),
  )
  const next = rows.find((row) => row.screens > 1.05 && row.screens < 1.95)
  const distant = rows.filter((row) => row.screens > 2.5)
  assert(next && distant.length, 'Fixture must extend beyond two viewports')
  async function expectThumbnail(name) {
    const card = page.locator('button[data-entry-url]').filter({ hasText: name })
    const img = card.locator('.thumbnail img')
    await img.waitFor({ state: 'attached' })
    assert.deepEqual(
      await img.evaluate(async (node) => {
        await node.decode()
        return [node.naturalWidth, node.naturalHeight]
      }),
      [1, 1],
    )
  }
  await expectThumbnail(files[1])
  await expectThumbnail(files[2])
  await page.locator('.entry-card').filter({ hasText: files[2] }).locator('.video-badge').waitFor()
  await page.locator('.video-badge').filter({ hasText: '1:01:11' }).first().waitFor()
  await expectThumbnail(next.name)
  await failed
  const failedCard = page.getByRole('button', { name: /001 unavailable/ })
  await failedCard.locator('.thumbnail img').waitFor({ state: 'detached' })
  await failedCard.locator('.thumbnail .file-icon').waitFor()
  await page
    .getByRole('button', { name: /000 notes/ })
    .locator('.thumbnail .file-icon')
    .waitFor()
  assert(
    distant.every(({ name }) => !generated.includes(name)),
    'Offscreen files were generated before scrolling',
  )

  const last = files.at(-1)
  await page.getByRole('button', { name: '瀑布流视图' }).click()
  await page.getByRole('button', { name: files[1] }).locator('img').waitFor()
  await page.getByRole('button', { name: files[0] }).locator('.file-icon').waitFor()
  assert(!generated.includes(last), 'Masonry loaded the entire directory')
  await page.getByRole('button', { name: last }).scrollIntoViewIfNeeded()
  await page.getByRole('button', { name: last }).locator('img').waitFor()
  await page.getByRole('button', { name: '网格视图' }).click()
  await page.getByRole('button', { name: /072\.png/ }).scrollIntoViewIfNeeded()
  await expectThumbnail(last)
  assert(generated.includes(last))
  assert(!generated.includes(note))
  for (const url of requests) {
    const name = decodeURIComponent(url.pathname.split('/').pop())
    const supplied = new URL(advertised[name])
    assert.equal(url.origin + url.pathname, supplied.origin + supplied.pathname)
    assert.equal(
      url.searchParams.get('thumbnail'),
      '1',
      'Grid read the original instead of its advertised thumbnail',
    )
  }

  const fullUrl = indexUrl + encodeURIComponent(files[0])
  const readOriginal = page.waitForResponse((res) => res.url() === fullUrl && res.status() === 200)
  await failedCard.click()
  await readOriginal
  const preview = page.getByRole('region', { name: '预览 ' + files[0] })
  assert.deepEqual(
    await preview.getByRole('img', { name: files[0] }).evaluate(async (node) => {
      await node.decode()
      return [node.naturalWidth, node.naturalHeight]
    }),
    [960, 540],
  )
})

test('masonry fills the pane without captions, preserves proportions and follows pane resizing', async (t) => {
  const folder = await testDirectory('masonry', t)
  const sizes = [
    [180, 100],
    [90, 150],
    [120, 120],
    [180, 110],
    [85, 140],
    [160, 90],
    [140, 120],
    [100, 165],
  ]
  const png = await readFile(original)
  await Promise.all(sizes.map((_, i) => writeFile(join(folder, i + '.png'), png)))
  await writeFile(join(folder, 'notes.txt'), 'Still accessible')
  const key = randomUUID()
  const batches = []
  const server = await startSharing({
    host: '127.0.0.1',
    webRoot,
    accessKey: key,
    getShares: () => [{ id: 'mixed', name: '混合相册', path: folder }],
    getDimensions: async (files) => {
      batches.push(files)
      return files.map((file) => {
        const [width, height] = sizes[Number(basename(file, '.png'))]
        return { width, height }
      })
    },
    getThumbnail: async (file) => {
      const [w, h] = sizes[Number(basename(file, '.png'))]
      const data = Buffer.from(
        '<svg xmlns="http://www.w3.org/2000/svg" width="' +
          w +
          '" height="' +
          h +
          '"><rect width="100%" height="100%" fill="teal"/></svg>',
      )
      return { data, mime: 'image/svg+xml' }
    },
  })
  t.after(() => server.stop())
  const browser = await chromium.launch({ executablePath: process.env.VIEW_CHROMIUM_PATH })
  t.after(() => browser.close())
  const page = await browser.newPage({ viewport: { width: 1240, height: 920 } })
  await page.goto('http://127.0.0.1:' + server.port)
  await page.getByLabel('访问密钥', { exact: true }).fill(key)
  await page.getByRole('button', { name: '打开共享位置' }).click()
  const main = page.getByRole('main')
  const album = main.getByRole('button', { name: /混合相册/ })
  await album.waitFor()
  await page.evaluate(() =>
    localStorage.setItem('view.explorer.v1', JSON.stringify({ grid: true })),
  )
  await page.reload()
  await album.click()
  const grid = main.getByRole('button', { name: '网格视图' })
  const masonry = main.getByRole('button', { name: '瀑布流视图' })
  assert.equal(await grid.getAttribute('aria-pressed'), 'true', 'Legacy grid choice was lost')
  assert.equal(batches.length, 0)
  await masonry.click()
  const first = main.getByRole('button', { name: '0.png' })
  const wall = main.locator('.masonry-block')
  await page.waitForFunction((count) => {
    const images = [...document.querySelectorAll('.masonry-photo img')]
    return !document.querySelector('.masonry-block[data-pending]') &&
      images.length === count && images.every((img) => img.naturalWidth > 0)
  }, sizes.length)
  assert.equal(batches.length, 1)
  async function checkGeometry() {
    const { bounds, tiles } = await wall.evaluate((node) => ({
      bounds: node.getBoundingClientRect().toJSON(),
      tiles: [...node.querySelectorAll('button[data-entry-url]')].map((button) => ({
        ...button.getBoundingClientRect().toJSON(),
        image: button.querySelector('img').getBoundingClientRect().toJSON(),
        text: button.innerText,
      })),
    }))
    assert.equal(tiles.length, sizes.length)
    let area = 0
    for (const [i, tile] of tiles.entries()) {
      assert.equal(tile.text, '')
      assert(Math.abs(tile.width / tile.height - sizes[i][0] / sizes[i][1]) < 0.01)
      assert(
        Math.abs(tile.image.width - tile.width) < 0.1 &&
          Math.abs(tile.image.height - tile.height) < 0.1,
      )
      assert(tile.left >= bounds.left - 0.1 && tile.right <= bounds.right + 0.1)
      assert(tile.top >= bounds.top - 0.1 && tile.bottom <= bounds.bottom + 0.1)
      for (const other of tiles.slice(0, i)) {
        assert(
          tile.right <= other.left + 0.1 ||
            tile.left >= other.right - 0.1 ||
            tile.bottom <= other.top + 0.1 ||
            tile.top >= other.bottom - 0.1,
          'Overlapping photos',
        )
      }
      area += tile.width * tile.height
    }
    assert(Math.abs(area / (bounds.width * bounds.height) - 1) < 0.001, 'Unfilled space')
    return new Set(tiles.map((tile) => tile.left)).size
  }
  const columns = await checkGeometry()
  assert(columns >= 2)
  await page.getByRole('button', { name: '预览栏', exact: true }).click()
  await page.waitForFunction(
    (n) =>
      new Set(
        [...document.querySelectorAll('.masonry-photo')].map(
          (node) => node.getBoundingClientRect().left,
        ),
      ).size > n,
    columns,
  )
  assert((await checkGeometry()) > columns)
  assert.equal(
    await main.getByRole('slider', { name: '缩略图大小' }).getAttribute('max'),
    String(sizes.length),
  )
  await page.getByRole('button', { name: '预览栏', exact: true }).click()
  await first.click()
  await page.getByRole('region', { name: '预览 0.png' }).waitFor()
  await first.press('ArrowDown')
  assert.equal(await first.getAttribute('aria-pressed'), 'false')
  await first.dblclick()
  await page.getByRole('dialog', { name: '预览 0.png' }).waitFor()
  await page.keyboard.press('Escape')
  await grid.click()
  assert.equal(await first.getAttribute('aria-pressed'), 'true')
  assert.equal(await first.locator('.entry-name').innerText(), '0.png')
  await masonry.click()
  await main.getByRole('button', { name: 'notes.txt' }).click()
  await page.getByText('Still accessible').waitFor()
  await page.reload()
  await album.click()
  assert.equal(await masonry.getAttribute('aria-pressed'), 'true')
  await first.waitFor()
})

test('desktop thumbnail settings validate, refresh visible images and retain the folder and layout', async (t) => {
  const server = await startSharing({
    host: '127.0.0.1', webRoot, accessKey: randomUUID(), getShares: () => [],
  })
  t.after(() => server.stop())
  const browser = await chromium.launch({ executablePath: process.env.VIEW_CHROMIUM_PATH })
  t.after(() => browser.close())
  const page = await browser.newPage()
  page.setDefaultTimeout(6000)
  await page.route('**/photo.png*', (route) => route.fulfill({ contentType: 'image/png', body: thumbnail }))
  await page.addInitScript(() => {
    const folder = { name: 'Album', url: 'view-file://album/' }
    const defaults = { format: 'avif', size: 320, quality: 78, cacheLimitMB: 2048 }
    let roots = ['Album', 'Videos'].map(name => ({ name, id: name.toLowerCase(), bytes: 1024, count: 2 }))
    const info = () => ({
      roots, count: roots.length * 2, bytes: roots.length * 1024, directory: '/cache',
      hits: 3, misses: 1, writes: 1, writeMs: 3,
    })
    window.viewDesktop = {
      state: async () => ({
        favorites: [folder], shares: [], fileFavorites: [], server: null,
        thumbnailSettings: window.saved ?? defaults,
        thumbnailPolicy: { defaults, minSize: 64, maxSize: 2048, minQuality: 40, maxQuality: 100,
          cacheLimitsMB: [256, 512, 2048, 0] },
      }),
      thumbnailCacheInfo: async () => info(),
      openThumbnailCache: async () => { window.openedCache = true },
      clearThumbnailCache: async (id) => {
        roots = id === undefined ? [] : roots.filter(r => r.id !== id)
        return info()
      },
      takeOpenTarget: async () => null,
      onOpenTarget: () => () => {},
      list: async () => [{
        name: 'photo.png', directory: false, url: location.origin + '/photo.png',
        thumbnailUrl: location.origin + '/photo.png?thumbnail=1',
      }],
      setThumbnailSettings: async (settings) => {
        if (window.failSave) throw new Error('无法写入设置')
        window.saved = settings
        return settings
      },
    }
  })
  await page.goto('http://127.0.0.1:' + server.port)
  const main = page.getByRole('main')
  await main.getByRole('button', { name: /Album/ }).click()
  await main.getByRole('button', { name: '网格视图' }).click()
  const image = main.locator('.thumbnail img')
  assert.match(await image.getAttribute('src'), /profile=avif-320-78/)
  await page.getByRole('button', { name: '设置', exact: true }).click()
  const dialog = page.getByRole('dialog', { name: '设置' })
  const save = dialog.getByRole('button', { name: '保存设置' })
  const size = dialog.getByLabel('缩略图最长边')
  const avif = dialog.getByRole('button', { name: 'AVIF', exact: true })
  assert.equal(await avif.getAttribute('aria-pressed'), 'true')
  await dialog.getByRole('button', { name: 'WebP', exact: true }).click()
  await save.click()
  await dialog.waitFor({ state: 'hidden' })
  assert.match(await image.getAttribute('src'), /profile=webp-320-78/)
  await page.getByRole('button', { name: '设置', exact: true }).click()
  assert.equal(await avif.getAttribute('aria-pressed'), 'false')
  await size.fill('2049')
  assert(await save.isDisabled())
  await dialog.getByRole('button', { name: '512', exact: true }).click()
  assert.equal(await size.inputValue(), '512')
  await size.fill('640')
  await dialog.getByLabel('压缩质量').fill('90')
  await page.evaluate(() => { window.failSave = true })
  await save.click()
  await dialog.getByText('无法写入设置').waitFor()
  await page.evaluate(() => { window.failSave = false })
  await save.click()
  await dialog.waitFor({ state: 'hidden' })
  assert.deepEqual(await page.evaluate(() => window.saved), { format: 'webp', size: 640, quality: 90, cacheLimitMB: 2048 })
  assert.match(await image.getAttribute('src'), /profile=webp-640-90/)
  await page.getByRole('button', { name: '设置', exact: true }).click()
  const capacity = dialog.getByLabel('默认缓存容量上限')
  const albumLimit = dialog.getByLabel('Album 的缓存上限')
  const videoLimit = dialog.getByLabel('Videos 的缓存上限')
  assert.equal(await capacity.inputValue(), '2048')
  assert.equal(await albumLimit.inputValue(), '')
  await albumLimit.selectOption('0')
  await videoLimit.selectOption('256')
  await save.click()
  await dialog.waitFor({ state: 'hidden' })
  assert.deepEqual(await page.evaluate(() => window.saved.rootLimitsMB), { album: 0, videos: 256 })
  await page.getByRole('button', { name: '设置', exact: true }).click()
  assert.equal(await albumLimit.inputValue(), '0')
  assert.equal(await videoLimit.inputValue(), '256')
  await capacity.selectOption('512')
  await videoLimit.selectOption('')
  assert.equal(await videoLimit.locator('option:checked').textContent(), '默认 · 512 MB')
  assert.equal(await albumLimit.locator('option:checked').textContent(), '不限')
  await albumLimit.selectOption('')
  const stats = dialog.locator('.cache-stats')
  await stats.getByText('2.0 KB', { exact: true }).waitFor()
  await stats.getByText('4 张', { exact: true }).waitFor()
  await stats.getByText('75%', { exact: true }).waitFor()
  const table = dialog.getByRole('table', { name: '目录缓存' })
  const names = table.getByRole('rowheader')
  await table.getByRole('button', { name: '目录名称' }).click()
  assert.deepEqual(await names.allTextContents(), ['Album', 'Videos'])
  await table.getByRole('button', { name: '目录名称' }).click()
  assert.deepEqual(await names.allTextContents(), ['Videos', 'Album'])
  const filter = dialog.getByLabel('筛选缓存目录')
  await filter.fill('aLb')
  assert.deepEqual(await names.allTextContents(), ['Album'])
  await filter.fill('missing')
  await dialog.getByText('没有匹配的缓存目录').waitFor()
  await filter.clear()
  const confirm = page.getByRole('dialog', { name: '确认清理缓存' })
  await dialog.getByRole('button', { name: '清理 Album' }).click()
  await confirm.getByRole('button', { name: '取消清理' }).click()
  await dialog.getByRole('button', { name: '清理 Album' }).click()
  await confirm.getByRole('button', { name: '确认清理', exact: true }).click()
  await stats.getByText('1.0 KB').waitFor()
  await stats.getByText('2 张').waitFor()
  await dialog.getByRole('button', { name: '清理 Videos' }).waitFor()
  await dialog.getByRole('button', { name: '清空缓存' }).click()
  await confirm.getByRole('button', { name: '确认清理', exact: true }).click()
  await stats.getByText('0 B').waitFor()
  await stats.getByText('0 张').waitFor()
  await dialog.getByRole('button', { name: '打开缓存文件夹' }).click()
  assert(await page.evaluate(() => window.openedCache))
  await save.click()
  await dialog.waitFor({ state: 'hidden' })
  assert.equal(await page.evaluate(() => window.saved.cacheLimitMB), 512)
  assert.equal(await page.evaluate(() => window.saved.rootLimitsMB), undefined)
  assert.match(await image.getAttribute('src'), /profile=webp-640-90/)
  await page.getByRole('button', { name: '设置', exact: true }).click()
  await dialog.getByRole('button', { name: '恢复本页默认值' }).click()
  assert.equal(await capacity.inputValue(), '2048')
  assert.equal(await avif.getAttribute('aria-pressed'), 'true')
  await save.click()
  await dialog.waitFor({ state: 'hidden' })
  assert.match(await image.getAttribute('src'), /profile=avif-320-78/)
  assert.equal(await main.getByRole('slider', { name: '缩略图大小' }).inputValue(), '100')
})

test('slider and Ctrl+wheel resize only thumbnails and remember each view independently', async (t) => {
  const server = await startSharing({
    host: '127.0.0.1',
    webRoot,
    accessKey: randomUUID(),
    getShares: () => [],
  })
  t.after(() => server.stop())
  const browser = await chromium.launch({ executablePath: process.env.VIEW_CHROMIUM_PATH })
  t.after(() => browser.close())
  const page = await browser.newPage({ viewport: { width: 1240, height: 800 } })
  page.setDefaultTimeout(6000)
  const png = await readFile(original)
  await page.route('**/album/**', (route) =>
    route.fulfill({
      contentType: 'image/png',
      body: route.request().url().includes('thumb') ? thumbnail : png,
    }),
  )
  await page.addInitScript(() => {
    const folder = { name: 'Album', url: 'view-file://album/' }
    window.viewDesktop = {
      state: async () => ({ favorites: [folder], shares: [], server: null }),
      takeOpenTarget: async () => null,
      onOpenTarget: () => () => {},
      list: async () =>
        Array.from({ length: 90 }, (_, i) => ({
          name: i + '.png',
          directory: false,
          url: location.origin + '/album/' + i,
          thumbnailUrl: location.origin + '/album/' + i + '?thumb',
        })),
    }
  })
  await page.goto('http://127.0.0.1:' + server.port)
  const main = page.getByRole('main')
  const album = main.getByRole('button', { name: /Album/ })
  await album.click()
  const slider = main.getByRole('slider', { name: '缩略图大小' })
  const grid = main.getByRole('button', { name: '网格视图' })
  const masonry = main.getByRole('button', { name: '瀑布流视图' })
  const reset = main.getByRole('button', { name: '恢复默认缩略图大小' })
  const photo = main.getByRole('button', { name: '42.png', exact: true })
  await grid.waitFor()
  assert(await slider.isHidden())
  await grid.click()
  assert.equal(await slider.inputValue(), '100')
  const track = await slider.boundingBox()
  await page.mouse.move(track.x + track.width * 0.2, track.y + track.height / 2)
  await page.mouse.down()
  await page.mouse.move(track.x + track.width * 0.7, track.y + track.height / 2, { steps: 5 })
  await page.mouse.up()
  assert(Number(await slider.inputValue()) > 200)
  await reset.click()
  await photo.click()
  const preview = page.getByRole('region', { name: '预览 42.png' })
  const image = preview.getByRole('img')
  await image.waitFor()
  const previewBounds = await preview.boundingBox()
  const startHeight = (await photo.locator('.thumbnail').boundingBox()).height
  await slider.fill('150')
  assert.equal((await photo.locator('.thumbnail').boundingBox()).height, startHeight * 1.5)
  assert.equal(await reset.innerText(), '150%')
  const wheel = async (delta) => {
    await photo.hover()
    await page.keyboard.down('Control')
    try {
      await page.mouse.wheel(0, delta)
    } finally {
      await page.keyboard.up('Control')
    }
  }
  await wheel(-100)
  await page.waitForFunction(() => document.querySelector('input[type=range]')?.value === '160')
  assert.deepEqual(await preview.boundingBox(), previewBounds)
  assert(
    await photo.evaluate((node) => {
      const bounds = node.getBoundingClientRect()
      const pane = node.closest('.file-scroll').getBoundingClientRect()
      return bounds.bottom > pane.top && bounds.top < pane.bottom
    }),
    'Zoom scrolled the pointed photo out of view',
  )
  await wheel(100)
  await page.waitForFunction(() => document.querySelector('input[type=range]')?.value === '150')
  const canceled = (locator, ctrlKey) =>
    locator.evaluate(
      (node, ctrl) =>
        !node.dispatchEvent(
          new WheelEvent('wheel', { ctrlKey: ctrl, deltaY: -100, cancelable: true, bubbles: true }),
        ),
      ctrlKey,
    )
  assert.equal(await canceled(photo, false), false)
  assert.equal(await canceled(preview, true), false)
  assert.equal(await slider.inputValue(), '150')

  await masonry.click()
  const initial = Number(await slider.inputValue())
  const before = (await photo.boundingBox()).width
  await wheel(-100)
  await page.waitForFunction(
    (n) => Number(document.querySelector('input[type=range]')?.value) === n,
    initial + 1,
  )
  assert((await photo.boundingBox()).width > before)
  await slider.press('End')
  assert.equal(await reset.innerText(), '1 列')
  assert.equal(await canceled(photo, true), true, 'The page must not zoom at the upper limit')
  assert(await main.getByRole('button', { name: '放大缩略图' }).isDisabled())
  await main.getByRole('button', { name: '缩小缩略图' }).click()
  assert.equal(await reset.innerText(), '2 列')
  assert.equal(await photo.getAttribute('aria-pressed'), 'true')
  assert.deepEqual(await preview.boundingBox(), previewBounds)

  await page.reload()
  await album.click()
  await photo.waitFor()
  assert.equal(await reset.innerText(), '2 列')
  await reset.click()
  assert.equal(Number(await slider.inputValue()), initial)
  await grid.click()
  assert.equal(await slider.inputValue(), '150')
  await reset.click()
  assert.equal(await slider.inputValue(), '100')
  await page.setViewportSize({ width: 350, height: 760 })
  await slider.press('End')
  assert.equal(await slider.inputValue(), '300')
  assert(await main.evaluate((node) => node.scrollWidth <= node.clientWidth))
  await main.getByRole('button', { name: '列表视图' }).click()
  assert(await slider.isHidden())
  assert.equal(await canceled(main, true), false)
})

test('desktop masonry keeps measured positions stable and repacks late sizes as a batch', async (t) => {
  const server = await startSharing({ host: '127.0.0.1', webRoot, accessKey: randomUUID(), getShares: () => [] })
  t.after(() => server.stop())
  const browser = await chromium.launch({ executablePath: process.env.VIEW_CHROMIUM_PATH })
  t.after(() => browser.close())
  const page = await browser.newPage({ viewport: { width: 1920, height: 1080 } })
  page.setDefaultTimeout(6000)
  const sizes = [[16, 9], [9, 16], [1, 1], [4, 3], [3, 4], [2, 3], [3, 2], [5, 4]]
  await page.addInitScript((sizes) => {
    localStorage.setItem('view.explorer.v1', JSON.stringify({ layout: 'masonry' }))
    const root = { name: 'Mixed', url: 'view-file://mixed/' }
    window.batches = []
    window.viewDesktop = {
      state: async () => ({ favorites: [root], shares: [], fileFavorites: [], server: null }),
      takeOpenTarget: async () => null,
      onOpenTarget: () => () => {},
      list: async () => Array.from({ length: 24 }, (_, i) => ({
        name: String(i).padStart(2, '0') + '.jpg',
        directory: false,
        url: root.url + i,
        thumbnailUrl: location.origin + '/thumb/' + i,
      })),
      imageDimensions: async (urls) => {
        window.batches.push(urls.length)
        if (location.search === '?metadata')
          await new Promise((resolve) => { window.releaseMetadata = resolve })
        return urls.map((url) => {
          const i = Number(new URL(url).pathname.slice(1))
          if (i >= 8 && location.search === '?late') return null
          const [width, height] = sizes[i % sizes.length]
          return { width, height }
        })
      },
    }
  }, sizes)
  const wall = page.locator('.masonry-block:not([data-pending])')
  const positions = () => wall.locator('.masonry-photo').evaluateAll((nodes) =>
    nodes.map((node) => {
      const { x, y, width, height } = node.getBoundingClientRect()
      return [x, y, width, height]
    }),
  )
  for (const suffix of ['', '?late', '?metadata']) {
    const gates = Array.from({length: 12}, () => Promise.withResolvers())
    await page.route('**/thumb/*', async (route) => {
      const i = Number(new URL(route.request().url()).pathname.split('/').pop())
      const [w, h] = sizes[i % sizes.length]
      await gates[Math.floor(i / 2)].promise
      return route.fulfill({ contentType: 'image/svg+xml', body:
        '<svg xmlns="http://www.w3.org/2000/svg" width="' + w * 12 + '" height="' + h * 12 + '"/>' })
    })
    await page.goto('http://127.0.0.1:' + server.port + '/' + suffix)
    await page.locator('.location-open').click()
    await wall.waitFor()
    assert.deepEqual(await page.evaluate(() => window.batches), [24])
    const initial = await positions()
    assert.equal(initial.length, 24)
    for (const [i, [, , width, height]] of initial.entries()) {
      const [w, h] = sizes[i % sizes.length]
      const missing = suffix === '?metadata' || (suffix === '?late' && i >= 8)
      assert(Math.abs(width / height - (missing ? 1 : w / h)) < 0.01)
    }
    const unresolved = wall.locator('[data-fallback]')
    if (suffix === '?metadata') {
      assert.equal(await unresolved.count(), 24)
      await page.evaluate(() => window.releaseMetadata())
      await unresolved.first().waitFor({ state: 'detached' })
    }
    const beforeThumbnails = await positions()
    for (const [i, gate] of gates.entries()) {
      gate.resolve()
      await page.waitForFunction((count) =>
        document.querySelectorAll('.masonry-photo img[data-loaded]').length >= count,
        (i + 1) * 2,
      )
      if (suffix !== '?late' || i < gates.length - 1)
        assert.deepEqual(await positions(), beforeThumbnails)
    }
    await unresolved.first().waitFor({ state: 'detached' })
    const final = await positions()
    if (suffix) assert.notDeepEqual(final, initial)
    for (const [i, [, , width, height]] of final.entries()) {
      const [w, h] = sizes[i % sizes.length]
      assert(Math.abs(width / height - w / h) < 0.01)
    }
    assert.deepEqual(await page.evaluate(() => window.batches), [24])
    await page.unroute('**/thumb/*')
  }
})
