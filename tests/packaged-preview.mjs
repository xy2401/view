import { _electron as electron } from 'playwright'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { tmpdir } from 'node:os'
import { mkdir, mkdtemp, rm, copyFile, writeFile } from 'node:fs/promises'
import { zipSync, strToU8 } from 'fflate'
import { strict as assert } from 'node:assert'
const platform = process.platform
const binary =
  platform === 'darwin'
    ? 'View.app/Contents/MacOS/View'
    : platform === 'win32'
      ? 'View.exe'
      : 'View'
const executablePath = resolve(
  process.argv[2] || `dist/preview/View-${platform}-${process.arch}/${binary}`,
)
const profile = await mkdtemp(join(tmpdir(), 'view-e2e-profile-'))
const files = await mkdtemp(join(tmpdir(), 'view-e2e-files-'))
const addresses = await mkdtemp(join(tmpdir(), 'view-e2e-address-'))
const errors = []
// Always start with the same isolated bootstrap directory, even after switching profiles.
let app, page
const open = async (name, expected = profile) => {
  app = await electron.launch({
    executablePath,
    env: { ...process.env, LOCALAPPDATA: profile, XDG_CACHE_HOME: profile, HOME: profile },
    args: ['--user-data-dir=' + profile, ...(name ? [join(files, name)] : [])],
    timeout: 14000,
  })
  page = await app.firstWindow()
  page.setDefaultTimeout(7000)
  page.on('pageerror', (err) => {
    errors.push(err.message)
    console.log('page error', err.message)
  })
  page.on('console', (m) => {
    if (m.type() === 'error') console.log('Error', m.text().slice(0, 200))
  })
  await page.waitForLoadState('domcontentloaded')
  assert.equal(resolve(await app.evaluate(({ app }) => app.getPath('userData'))), expected)
  assert.equal(
    resolve(await app.evaluate(({ session }) => session.defaultSession.storagePath)),
    join(expected, 'Session'),
  )
  assert.equal(
    await page.evaluate(async () => (await window.viewDesktop.thumbnailCacheInfo()).directory),
    join(expected, 'Cache', 'thumbnails'),
  )
}
const button = (name) => page.getByRole('button', { name, exact: true })
const file = (name) => page.locator('[data-entry-url$="/' + name + '"]')
try {
  for (const ext of ['png', 'docx', 'pptx', 'xlsx', 'psd', 'epub'])
    await copyFile(
      resolve(
        'tests/browser/fixtures/magika/' +
          (ext === 'psd' ? 'MagikaTest.psd' : 'magika_test.' + ext),
      ),
      join(files, 'sample.' + ext),
    )
  await copyFile(resolve('tests/browser/fixtures/seek.webm'), join(files, 'video.webm'))
  const scans = join(files, 'collection', 'scans')
  await mkdir(scans, { recursive: true })
  await copyFile(join(files, 'sample.png'), join(scans, 'page.png'))
  await writeFile(join(files, 'notes.zip'), zipSync({ 'note.txt': strToU8('Inside') }))
  await open('sample.png')
  await page.locator('.image-frame img').waitFor()
  await button('设置').click()
  await button('生成当前文件夹缓存').click()
  const build = page.locator('.cache-progress')
  await build.getByText(/已完成/).waitFor()
  // The opening preview can already have requested sample.png as its placeholder.
  const firstPass = await page.evaluate(() => window.viewDesktop.thumbnailBuildStatus())
  assert.equal(firstPass.folders, 3)
  assert.equal(firstPass.generated + firstPass.skipped, 3)
  assert.equal(firstPass.failed + firstPass.unreadable, 0)
  assert(firstPass.generated >= 1)
  const albums = page.locator('.cache-albums')
  await albums.getByText(/3 张 ·/).waitFor()
  await albums.getByRole('button', { name: /^生成缓存 / }).click()
  await build.getByText(/新生成 0 张 · 已跳过 3 张/).waitFor()
  assert.equal((await page.evaluate(() => window.viewDesktop.thumbnailCacheInfo())).writes, 3)
  console.log('OK recursive image and video cache build, second pass reuses all thumbnails')
  assert.equal(await albums.locator('select').inputValue(), '')
  await albums.locator('select').selectOption('512')
  await button('布局与浏览').click()
  await page.getByLabel('外观').selectOption('dark')
  await button('保存设置').click()
  await page.locator('html[data-theme=dark]').waitFor()
  for (const [name, item] of [
    ['sample.docx', 'Introduction'],
    ['sample.pptx', 'This is a test for Magika!'],
  ]) {
    await file(name).click()
    await page.frameLocator('iframe').getByText(item).first().waitFor()
    console.log('OK', name)
  }
  for (const [name, selector] of [
    ['sample.xlsx', '.sheet-view tbody'],
    ['sample.psd', '.psd-view canvas[width="1080"]'],
    ['sample.epub', '.reader article'],
    ['notes.zip', '.package-list button'],
  ]) {
    await file(name).click()
    await page.locator(selector).first().waitFor()
    console.log('OK', name)
  }
  await file('sample.png').click()
  await page.locator('.image-frame img').waitFor()
  await page.getByRole('button', { name: '网格视图', exact: true }).click()
  await file('video.webm').locator('.video-badge').filter({ hasText: '00:03' }).first().waitFor()
  console.log('OK duration')
  const tileStars = (name) => file(name).locator('..').locator('.star-button')
  assert.equal(await tileStars('video.webm').count(), 1)
  assert.equal(await tileStars('sample.psd').count(), 0)
  await file('sample.png').click({ button: 'right' })
  await page.getByRole('menuitem', { name: '收藏', exact: true }).click()
  const preview = page.getByRole('region', { name: '预览 sample.png' })
  const unstar = preview.getByRole('button', { name: '取消收藏', exact: true })
  await unstar.waitFor()
  assert.equal(await tileStars('sample.png').count(), 0)
  await unstar.click()
  await preview.getByRole('button', { name: '收藏文件', exact: true }).waitFor()
  console.log('OK image favorites in the context menu and preview only')
  await file('video.webm').click()
  await page.waitForFunction(() => {
    const video = document.querySelector('.inspector video')
    return video && !video.paused && video.currentTime > 0
  })
  console.log('OK automatic playback in the side preview')
  await button('预览全屏').click()
  await button('跳到 sample.png').click()
  const controls = page.getByRole('toolbar', { name: '全屏操作' })
  await controls.getByRole('button', { name: '放大', exact: true }).waitFor()
  await controls.getByLabel('全屏胶卷栏').selectOption('left')
  await controls.getByLabel('全屏工具栏').selectOption('top')
  await controls.getByRole('button', { name: '退出预览全屏' }).click()
  await page.waitForFunction(
    () =>
      JSON.parse(localStorage.getItem('view.workspace.v1.desktop') ?? '{}').name === 'sample.png',
  )
  await app.close()
  app = null
  await open()
  await page.locator('html[data-theme=dark] .image-frame img[alt="sample.png"]').waitFor()
  console.log('OK automatic restore without favorite')
  await button('设置').click()
  assert.equal(await page.locator('.cache-albums select').inputValue(), '512')
  assert.equal(await page.getByLabel('默认缓存容量上限').inputValue(), '2048')
  await button('关闭设置').click()
  console.log('OK separate per-file cache limit survives restart without changing the default')
  await button('预览全屏').click()
  const toolbar = page.getByRole('toolbar', { name: '全屏操作' })
  assert.equal(await toolbar.getByLabel('全屏胶卷栏').inputValue(), 'left')
  assert.equal(await toolbar.getByLabel('全屏工具栏').inputValue(), 'top')
  await toolbar.getByRole('button', { name: '退出预览全屏' }).click()
  console.log('OK fullscreen toolbar and filmstrip positions after restart')
  await app.close()
  app = null
  await open('sample.epub')
  await page.locator('.reader article').waitFor()
  console.log('OK native launch has precedence')
  const custom = join(files, 'view2401')
  await page.evaluate(() => localStorage.setItem('test.profile', 'original'))
  await app.evaluate(({ dialog }, folder) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [folder] })
  }, files)
  for (const action of ['取消', '保存设置']) {
    await button('设置').click()
    await button('应用目录').click()
    await button('更改目录').click()
    await page.getByText(custom, { exact: true }).waitFor()
    await page.getByRole('dialog').getByRole('button', { name: action, exact: true }).click()
    await page.getByRole('dialog').waitFor({ state: 'hidden' })
    const { current, next } = await page.evaluate(async () => (await window.viewDesktop.state()).appDirectory)
    assert.equal(current, profile)
    assert.equal(next, action === '取消' ? profile : custom)
  }
  await app.close()
  app = null
  await open(undefined, custom)
  assert.equal(await page.evaluate(() => localStorage.getItem('test.profile')), null)
  await button('设置').click()
  await button('应用目录').click()
  await button('恢复默认目录').click()
  await button('保存设置').click()
  await page.getByRole('dialog').waitFor({ state: 'hidden' })
  await app.close()
  app = null
  await open()
  assert.equal(await page.evaluate(() => localStorage.getItem('test.profile')), 'original')
  console.log('OK application directory selection, restart, isolation and reset')
  const album = join(addresses, '旅行 #1 100%')
  const other = join(addresses, 'other')
  await mkdir(album)
  await mkdir(other)
  await writeFile(join(album, 'first.txt'), 'first')
  await writeFile(join(other, 'second.txt'), 'second')
  for (const name of ['01.png', '02.png']) await copyFile(join(files, 'sample.png'), join(other, name))
  for (const name of ['01a.webm', '01b.webm']) await copyFile(join(files, 'video.webm'), join(other, name))
  await app.evaluate(({ dialog }) => {
    dialog.pickerCount = 0
    dialog.showOpenDialog = async () => {
      dialog.pickerCount++
      return { canceled: true, filePaths: [] }
    }
  })
  const address = page.getByLabel('地址栏', { exact: true })
  await button('打开文件夹').waitFor()
  await assert.rejects(page.evaluate((path) => window.viewDesktop.openFolderAddress(path), album))
  await page.keyboard.press('Control+l')
  await page.keyboard.insertText('"' + album + '"')
  await address.press('Enter')
  await file('first.txt').waitFor()
  assert.equal(await address.inputValue(), album)
  await page.keyboard.press('Control+l')
  for (const parent of [addresses, album]) {
    const missing = join(parent, 'missing')
    await address.fill(missing)
    await address.press('Enter')
    await page.getByText('找不到该文件夹，请检查路径。', { exact: true }).waitFor()
    assert.equal(await address.inputValue(), missing)
    assert(await file('first.txt').isVisible())
  }
  await address.fill(pathToFileURL(other).href)
  await button('前往').click()
  await file('second.txt').waitFor()
  assert.equal(await app.evaluate(({ dialog }) => dialog.pickerCount), 0)
  await button('打开文件夹').click()
  assert.equal(await app.evaluate(({ dialog }) => dialog.pickerCount), 1)
  console.log('OK address submissions open new roots directly, only the picker button opens a dialog')
  assert.equal(await page.getByLabel('排序依据').inputValue(), 'type')
  await file('01.png').dblclick()
  const expanded = page.getByRole('dialog', { name: /^预览 / })
  await expanded.getByRole('img', { name: '01.png' }).hover()
  await page.mouse.wheel(0, 120)
  await expanded.getByRole('img', { name: '02.png' }).hover()
  await page.mouse.wheel(0, -120)
  await expanded.getByRole('img', { name: '01.png' }).waitFor()
  assert.equal(await page.evaluate(() => !!document.fullscreenElement), false)
  console.log('OK wheel navigation in the expanded image preview')
  await expanded.getByRole('img', { name: '01.png' }).hover()
  await page.mouse.wheel(0, 120)
  await expanded.getByRole('img', { name: '02.png' }).hover()
  await page.waitForTimeout(250)
  await page.mouse.wheel(0, 120)
  const expectPlaying = async (name) => {
    const video = page.getByRole('dialog', { name: '预览 ' + name }).locator('video')
    await video.hover()
    await page.waitForFunction((node) => !node.paused && node.currentTime > 0, await video.elementHandle())
  }
  await expectPlaying('01a.webm')
  await page.waitForTimeout(250)
  await page.mouse.wheel(0, 120)
  await expectPlaying('01b.webm')
  await page.mouse.wheel(0, -120)
  await expectPlaying('01a.webm')
  console.log('OK default extension grouping and wheel autoplay in both directions')
  await expanded.getByRole('button', { name: '返回列表' }).click()
  await file('01.png').click()
  await file('01a.webm').dblclick()
  await expectPlaying('01a.webm')
  await expanded.getByRole('button', { name: '返回列表' }).click()
  await button('设置').click()
  await button('媒体流与字幕').click()
  const autoplay = page.getByRole('switch', { name: '视频自动播放' })
  assert.equal(await autoplay.getAttribute('aria-checked'), 'true')
  await autoplay.click()
  await button('保存设置').click()
  await file('01b.webm').dblclick()
  await page.waitForFunction(() => document.querySelector('.inspector video')?.readyState >= 2)
  assert(await expanded.locator('video').evaluate((video) => video.paused))
  console.log('OK double-click video autoplay and manual playback when disabled')
  assert.deepEqual(errors, [])
} catch (e) {
  console.error(e)
  if (page && !page.isClosed()) console.log((await page.locator('body').innerText()).slice(0, 600))
  process.exitCode = 1
} finally {
  if (app) await app.close()
  for (const p of [profile, files, addresses]) await rm(p, { recursive: true, force: true, maxRetries: 6 })
}
