import { _electron as electron } from 'playwright'
import { dirname, join, resolve } from 'node:path'
import { existsSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import { fixturePath, testDirectory } from './paths.mjs'
import { silentFlac, silentOpus } from './audio-fixture.mjs'
import { storeAudio, storeMovie } from './store-fixture.mjs'
import { coverFixtures, rarFixture } from './cover-fixtures.mjs'
import { createServer } from 'node:http'
import { playlistFixture } from './browser/playlist-fixture.mjs'
import { openViewerSettings } from './browser/viewer-settings.mjs'
import { mkdir, rename, rm, copyFile, readFile, writeFile } from 'node:fs/promises'
import { zipSync } from 'fflate'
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
const files = fixturePath()
const run = await testDirectory('packaged')
const profile = join(run, 'profile')
const addresses = join(run, 'addresses')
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
const nativeVideo = () => page.locator('.inspector .native-video')
const nativeAudio = () => page.locator('.inspector .native-player.audio-stage')
async function verifyReadableScan(image) {
  // A desktop image can display normally but taint the canvas used for cropping.
  assert.equal(await image.evaluate((img) => {
    const ctx = document.createElement('canvas').getContext('2d')
    ctx.drawImage(img, 0, 0, 1, 1)
    return ctx.getImageData(0, 0, 1, 1).data.length
  }), 4)
}
const waitingFor = async (locator, seconds) => page.waitForFunction(([player, t]) =>
  player.dataset.paused === 'false' && Number(player.dataset.time) > t, [await locator.elementHandle(), seconds])
async function seekNative(locator, time) {
  await locator.locator('.native-seek').fill(String(time))
  await page.waitForFunction(([el, t]) => Math.abs(Number(el.dataset.time) - t) < 0.6,
    [await locator.elementHandle(), time])
}
const menuAction = (name) => page.getByRole('menuitem', { name, exact: true })
try {
  await mkdir(profile)
  await mkdir(addresses)
  await open('sample.png')
  await page.locator('.image-frame img').waitFor()
  await verifyReadableScan(page.locator('.image-frame img'))
  await button('设置').click()
  await button('生成当前文件夹缓存').click()
  const build = page.locator('.cache-progress')
  await build.getByText(/已完成/).waitFor()
  // Six document/design previews, one PNG and three videos across three directories.
  const firstPass = await page.evaluate(() => window.viewDesktop.thumbnailBuildStatus())
  assert.equal(firstPass.folders, 3)
  assert.equal(firstPass.generated + firstPass.skipped, 10)
  assert.equal(firstPass.failed + firstPass.unreadable, 0)
  assert(firstPass.generated >= 1)
  const albums = page.locator('.cache-albums')
  await albums.getByText('10 张', { exact: true }).waitFor()
  await albums.getByRole('button', { name: /^生成缓存 / }).click()
  await build.getByText(/新生成 0 张 · 已跳过 10 张/).waitFor()
  assert.equal((await page.evaluate(() => window.viewDesktop.thumbnailCacheInfo())).writes, 10)
  console.log('OK recursive document, image and video cache build, second pass reuses all thumbnails')
  assert.equal(await albums.locator('select').inputValue(), '')
  await albums.locator('select').selectOption('512')
  await button('布局与浏览').click()
  const iconGroup = page.getByRole('radiogroup', { name: '应用图标' })
  assert(await iconGroup.getByRole('radio', { name: '文件预览' }).isChecked())
  await assert.rejects(page.evaluate(() => window.viewDesktop.setAppIcon('../some.ico')))
  await iconGroup.getByRole('radio', { name: '媒体瀑布流' }).check()
  await page.getByLabel('外观').selectOption('dark')
  await button('保存设置').click()
  await page.locator('html[data-theme=dark]').waitFor()
  const checkIcon = (id) => page.waitForFunction((key) =>
    document.querySelector('link[rel="icon"]').href.endsWith('/assets/view-' + key + '.png'), id)
  await checkIcon('d')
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
  for (const ext of ['pdf', 'epub', 'docx', 'pptx', 'xlsx', 'psd']) {
    const card = file('sample.' + ext)
    await card.scrollIntoViewIfNeeded()
    const image = card.locator('.thumbnail img[data-loaded]')
    await image.waitFor()
    assert(await image.evaluate((img) => img.naturalWidth > 30 && img.naturalHeight > 30))
  }
  console.log('OK cached PDF, EPUB, Word, slides, sheet and PSD covers appear in the desktop grid')
  await file('video.webm').locator('.video-badge').filter({ hasText: '00:03' }).first().waitFor()
  console.log('OK duration')
  const tileStars = page.locator('.file-bands .star-button')
  assert.equal(await tileStars.count(), 0)
  await file('sample.png').click({ button: 'right' })
  assert.equal(await page.getByRole('menuitem', { name: '下载原文件' }).count(), 0)
  await page.getByRole('menuitem', { name: '收藏', exact: true }).click()
  const preview = page.getByRole('region', { name: '预览 sample.png' })
  const unstar = preview.getByRole('button', { name: '取消收藏', exact: true })
  await unstar.waitFor()
  assert.equal(await tileStars.count(), 0)
  await unstar.click()
  await preview.getByRole('button', { name: '收藏文件', exact: true }).waitFor()
  console.log('OK file favorites in the context menu and preview only')
  await file('video.webm').click()
  const browserVideo = page.locator('.inspector video')
  const engine = page.getByLabel('视频播放引擎', { exact: true })
  await page.waitForFunction(() => document.querySelector('.inspector video')?.currentTime > 0)
  assert.equal(await engine.inputValue(), 'auto')
  await browserVideo.evaluate((video) => {
    video.pause()
    video.volume = 0.4
    video.muted = true
    video.currentTime = 1.25
  })
  await page.getByLabel('播放倍速').selectOption('1.5')
  await engine.selectOption('software')
  await nativeVideo().locator('canvas[data-ready]').waitFor()
  await page.waitForFunction(() => Math.abs(Number(document.querySelector('.native-video')?.dataset.time) - 1.25) < 0.15)
  assert.equal(await nativeVideo().getAttribute('data-paused'), 'true')
  await nativeVideo().locator('[title=取消静音]').waitFor()
  await page.locator('.engine-control span').getByText('mpv 软解', { exact: true }).waitFor()
  await engine.selectOption('browser')
  await page.waitForFunction(() => {
    const v = document.querySelector('.inspector video')
    return v?.readyState >= 2 && v.paused && v.muted && v.volume === 0.4 &&
      v.playbackRate === 1.5 && Math.abs(v.currentTime - 1.25) < 0.15
  })
  await page.getByLabel('播放倍速').selectOption('1')
  await browserVideo.evaluate((video) => { video.volume = 1; video.muted = false })
  console.log('OK browser-first playback and switching to mpv and back while paused')
  await button('媒体流').click()
  const feed = page.getByRole('dialog', { name: '媒体流' })
  const feedEngine = feed.getByLabel('视频播放引擎', { exact: true })
  assert.equal(await feedEngine.inputValue(), 'browser')
  await feedEngine.selectOption('software')
  await waitingFor(feed.locator('.native-video'), 0)
  await feed.getByRole('button', { name: '预览全屏', exact: true }).click()
  await feed.getByRole('toolbar', { name: '全屏操作' }).getByLabel('视频播放引擎').selectOption('auto')
  await page.waitForFunction(() => document.querySelector('.feed video')?.paused === false)
  // Both views play the same file. Set a known position after the engine
  // switch instead of relying on how fast the fullscreen transition is.
  await feed.locator('video').evaluate((video) => {
    video.pause()
    video.currentTime = 1.25
  })
  await page.waitForFunction(() => {
    const video = document.querySelector('.feed video')
    return video?.paused && !video.seeking && Math.abs(video.currentTime - 1.25) < 0.05
  })
  await feed.getByRole('button', { name: '退出预览全屏' }).click()
  await feed.getByRole('button', { name: '退出媒体流' }).click()
  await page.waitForFunction(() => document.querySelector('.inspector .engine-control select')?.value === 'auto')
  assert.equal(await engine.inputValue(), 'auto')
  assert(await browserVideo.evaluate((video) => video.paused && Math.abs(video.currentTime - 1.25) < 0.15))
  console.log('OK feed and fullscreen share the video engine and preserve the paused preview position')
  await button('预览全屏').click()
  await page.getByRole('toolbar', { name: '全屏操作' }).getByLabel('视频播放引擎').selectOption('hardware')
  await page.waitForFunction(() => /mpv (硬解|软解)|浏览器/.test(document.querySelector('.fullscreen-toolbar .engine-control span')?.textContent))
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
  await checkIcon('d')
  console.log('OK automatic restore without favorite')
  await button('设置').click()
  assert.equal(await page.locator('.cache-albums select').inputValue(), '512')
  assert.equal(await page.getByLabel('默认缓存容量上限').inputValue(), '2048')
  await button('返回浏览').click()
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
  const custom = join(run, 'view2401')
  await page.evaluate(() => localStorage.setItem('test.profile', 'original'))
  await app.evaluate(({ dialog }, folder) => {
    dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [folder] })
  }, run)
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
  await checkIcon('a')
  await button('设置').click()
  await button('应用目录').click()
  await button('恢复默认目录').click()
  await button('保存设置').click()
  await page.getByRole('dialog').waitFor({ state: 'hidden' })
  await app.close()
  app = null
  await open()
  assert.equal(await page.evaluate(() => localStorage.getItem('test.profile')), 'original')
  await checkIcon('d')
  console.log('OK application icon selection persists per profile and rejects arbitrary paths')
  console.log('OK application directory selection, restart, isolation and reset')
  await button('设置').click()
  await openViewerSettings(page, '视频')
  const videoOrder = () => page.getByRole('list', { name: '视频播放优先级' })
  const ranking = () => videoOrder().getByRole('listitem').evaluateAll((rows) => rows.map((row) => row.ariaLabel))
  assert.deepEqual(await ranking(), ['浏览器', 'mpv 硬解', 'mpv 软解'])
  await videoOrder().getByText('浏览器', { exact: true }).dragTo(videoOrder().getByText('mpv 软解', { exact: true }))
  assert.deepEqual(await ranking(), ['mpv 硬解', 'mpv 软解', '浏览器'])
  await button('保存设置').click()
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
  // Keep the real preload, IPC and path resolution. Don't open native file manager windows in tests.
  await app.evaluate(({ shell }) => {
    shell.locations = []
    shell.openPath = async (path) => {
      shell.locations.push(['open', path])
      return ''
    }
    shell.showItemInFolder = (path) => { shell.locations.push(['select', path]) }
  })
  await file('first.txt').click({ button: 'right' })
  await menuAction('在文件管理器中显示').click()
  await page.locator('.file-scroll').click({ button: 'right' })
  await menuAction('在文件管理器中打开').click()
  await assert.rejects(
    file('first.txt').evaluate((node) => window.viewDesktop.reveal(node.dataset.entryUrl, 'openFolder')),
    /文件夹/,
  )
  await rename(join(album, 'first.txt'), join(album, 'changed.txt'))
  await mkdir(join(album, 'created'))
  await file('first.txt').click({ button: 'right' })
  await menuAction('刷新').click()
  await file('changed.txt').waitFor()
  await file('created/').waitFor()
  assert.equal(await file('first.txt').count(), 0)
  await rename(join(album, 'changed.txt'), join(album, 'first.txt'))
  await rename(join(album, 'created'), join(addresses, 'moved-child'))
  await page.locator('.file-scroll').click({ button: 'right' })
  await menuAction('刷新').click()
  await file('first.txt').waitFor()
  assert.equal(await file('created/').count(), 0)
  assert.deepEqual(await app.evaluate(({ shell }) => shell.locations), [
    ['select', join(album, 'first.txt')], ['open', album],
  ])
  console.log('OK right-click reveals a file, opens the current folder and refreshes external changes')
  await button('设置').click()
  await button('关于与许可').click()
  const about = page.getByRole('region', { name: '关于 View' })
  const runtime = await app.evaluate(({ app }) => ({ version: app.getVersion(), electron: process.versions.electron }))
  await about.getByText('v' + runtime.version, { exact: true }).waitFor()
  assert((await about.locator('.about-identity').innerText()).includes('Electron ' + runtime.electron))
  await about.getByLabel('搜索第三方组件').fill('sharp')
  await about.getByText('sharp', { exact: true }).click()
  assert.match(await about.locator('pre:visible').innerText(), /Apache License/)
  const notices = join(dirname(executablePath), 'LICENSES.chromium.html')
  if (existsSync(notices)) {
    await button('Chromium 许可').click()
    assert.deepEqual(await app.evaluate(({ shell }) => shell.locations.at(-1)), ['open', notices])
  }
  await button('返回浏览').click()
  console.log('OK about includes runtime versions, local library licenses and Chromium notices')
  const reportFile = join(run, 'report.json')
  await app.evaluate(({ app, dialog, crashReporter }, [folder, target]) => {
    if (crashReporter.getUploadToServer() || app.getPath('crashDumps') !== folder)
      throw new Error('Expected local-only Crashpad in the active profile')
    dialog.showSaveDialog = async () => ({ canceled: false, filePath: target })
  }, [join(profile, 'Crashpad'), reportFile])
  await page.evaluate(() => window.viewDesktop.diagnostics.report('error', 37, 11))
  await button('设置').click()
  await button('诊断与日志').click()
  const diagnostics = page.getByRole('region', { name: '本地诊断' })
  await diagnostics.getByText('应用启动', { exact: true }).first().waitFor()
  await diagnostics.getByLabel('筛选日志').selectOption('errors')
  await diagnostics.getByText('第 37 行，第 11 列').waitFor()
  assert.equal(await diagnostics.getByText('应用启动', { exact: true }).count(), 0)
  await button('打开日志目录').click()
  assert.deepEqual(await app.evaluate(({ shell }) => shell.locations.at(-1)), ['open', join(profile, 'Logs')])
  await assert.rejects(page.evaluate(() => window.viewDesktop.diagnostics.open('../')))
  await button('导出诊断信息').click()
  await diagnostics.getByText('诊断报告已保存。').waitFor()
  const saved = JSON.parse(await readFile(reportFile, 'utf8'))
  assert.equal(saved.runtime.version, runtime.version)
  assert.ok(saved.crashReporter && saved.writable)
  assert.ok(saved.events.some((row) => row.event === 'renderer-error' && row.line === 37 && row.abnormal))
  assert.ok(saved.events.some((row) => row.event === 'start' && row.session === saved.session))
  assert.doesNotMatch(JSON.stringify(saved), /packaged-|first\.txt|view-file:|\.dmp|\.png|\.jsonl/)
  await button('返回浏览').click()
  console.log('OK local crash reporting, diagnostic filter, restricted folders and sanitized JSON export')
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
    const video = page.getByRole('dialog', { name: '预览 ' + name }).locator('.native-video')
    await video.hover()
    await waitingFor(video, 0)
  }
  await expectPlaying('01a.webm')
  assert.equal(await page.getByLabel('视频播放引擎').inputValue(), 'auto')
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
  await openViewerSettings(page, '视频')
  const autoplay = page.getByRole('switch', { name: '视频自动播放' })
  const audioAutoplay = page.getByRole('switch', { name: '音频自动播放' })
  assert.equal(await autoplay.getAttribute('aria-checked'), 'true')
  await autoplay.click()
  await openViewerSettings(page, '音频')
  assert.equal(await audioAutoplay.getAttribute('aria-checked'), 'true')
  await button('保存设置').click()
  await file('01b.webm').dblclick()
  await nativeVideo().locator('canvas[data-ready]').waitFor()
  assert.equal(await nativeVideo().getAttribute('data-paused'), 'true')
  console.log('OK double-click video autoplay and manual playback when disabled')
  await expanded.getByRole('button', { name: '返回列表' }).click()
  await button('设置').click()
  await openViewerSettings(page, '压缩包和漫画')
  const comicCover = page.getByRole('switch', { name: '漫画 封面独立显示' })
  assert.equal(await comicCover.getAttribute('aria-checked'), 'true')
  await comicCover.click()
  await button('保存设置').click()
  const sample = await readFile(join(files, 'sample.png'))
  const volumes = { cbz: 'CBZ（ZIP）', zip: 'ZIP', rar: 'RAR', cbr: 'CBR（RAR）', '7z': '7z' }
  for (const [ext, label] of Object.entries(volumes)) {
    const series = join(addresses, 'Example!.' + ext)
    await mkdir(series)
    const volume = '1.' + ext
    const pages = { '10.png': sample, '2.png': sample, '1.png': sample, '3.png': sample }
    const contents = ext === '7z' ? await readFile(join(import.meta.dirname, 'native-fixtures/reading.7z'))
      : ext === 'rar' || ext === 'cbr' ? rarFixture(pages)
      : zipSync(pages, { level: ext === 'zip' ? 0 : 6 })
    await writeFile(join(series, volume), contents)
    await page.keyboard.press('Control+l')
    await address.fill(series)
    await address.press('Enter')
    await file(volume).waitFor()
    await button('瀑布流视图').click()
    const cover = file(volume).locator('.folder-art img').first()
    await cover.waitFor()
    await page.waitForFunction((node) => node.naturalWidth > 0, await cover.elementHandle())
    assert.match(await cover.getAttribute('src'), /\/1\.png\?thumbnail=1/)
    await file(volume).click()
    const quick = page.locator('.inspector .package-view')
    if (ext === 'cbz' || ext === 'cbr') {
      await quick.locator('.image-frame img[alt="1.png"]').waitFor()
      if (ext === 'cbz') await button('下一页').click()
      else assert.equal(await button('双页阅读').getAttribute('aria-pressed'), 'true')
      await quick.locator('.image-frame img[alt="2.png"]').waitFor()
    } else {
      const cached = quick.locator('.package-list img[src*="/1.png?thumbnail=1&cached=1"]')
      await cached.waitFor()
      await page.waitForFunction((node) => node.naturalWidth > 0, await cached.elementHandle())
      await quick.getByText('2.png', { exact: true }).click()
      await quick.locator('.image-frame img[alt="2.png"]').waitFor()
    }
    await button('文件信息').click()
    const details = page.locator('.archive-details')
    await details.getByText(label, { exact: true }).waitFor()
    if (ext === 'zip' || ext === 'cbz') await details.getByText(ext === 'zip' ? '存储（Store）' : 'Deflate').waitFor()
    await details.getByText('4 个文件').waitFor()
    await details.getByText(/% · (节省|增加)/).waitFor()
    await button('文件信息').click()
    await file(volume).dblclick()
    await file('1.png').locator('img').first().waitFor()
    assert.equal(await page.locator('.masonry-photo').count(), 4)
    await file('1.png').click({ button: 'right' })
    await menuAction('提取文件').waitFor()
    await menuAction('定位所在压缩包').click()
    await file('1.png').dblclick()
    const spread = expanded.getByRole('button', { name: '双页阅读' })
    if (ext === 'cbz') await spread.click()
    assert.equal(await spread.getAttribute('aria-pressed'), 'true')
    await expanded.locator('.image-frame img[alt="2.png"]').waitFor()
    await verifyReadableScan(expanded.locator('.image-frame img[alt="2.png"]'))
    await expanded.locator('.image-frame img[alt="2.png"]').hover()
    await page.mouse.wheel(0, 120)
    await expanded.locator('.image-frame img[alt="10.png"]').waitFor()
    await expanded.getByRole('button', { name: '返回列表' }).click()
    await button('返回上一级').click()
    await file(volume).waitFor()
    assert.equal(await file(volume).getAttribute('aria-pressed'), 'true')
    assert.deepEqual(await app.evaluate(({ shell }) => shell.locations.at(-1)), ['select', join(series, volume)])
    console.log('OK', ext, 'volume covers, quick preview, folder navigation, masonry and two-page reading')
  }
  const store = join(addresses, 'Store')
  await mkdir(store)
  await storeMovie(join(store, 'videos.zip'), { 'track.flac': silentFlac(sample) })
  await storeAudio(join(store, 'audio.cbz'))
  await page.keyboard.press('Control+l')
  await address.fill(store)
  await address.press('Enter')
  await file('videos.zip').click()
  await page.locator('.package-list').getByText('movie.mov').click()
  const movie = nativeVideo()
  await movie.locator('canvas[data-ready]').waitFor()
  await page.getByLabel('视频播放引擎').waitFor()
  assert.equal(await movie.getAttribute('data-paused'), 'true')
  assert.equal(await movie.locator('canvas').evaluate((c) => c.width), 160)
  await button('文件信息').click()
  await page.locator('.file-details').getByText('H.264 (avc1)', { exact: true }).waitFor()
  await button('文件信息').click()
  await seekNative(movie, 2)
  await movie.locator('[title=播放]').click()
  await waitingFor(movie, 2.1)
  await movie.hover()
  await page.mouse.wheel(0, 120)
  await page.locator('.audio-track strong').filter({ hasText: 'Demo' }).waitFor()
  await waitingFor(nativeAudio(), 0)
  await button('返回目录').click()
  await page.locator('.package-list').getByText('movie.mov').waitFor()
  await button('设置').click()
  await openViewerSettings(page, '视频')
  await autoplay.click()
  await button('保存设置').click()
  await file('videos.zip').dblclick()
  await file('movie.mov').waitFor()
  assert.deepEqual(await page.locator('.status-media').allTextContents(), ['1 个视频', '1 个音频'])
  await file('movie.mov').dblclick()
  await expectPlaying('movie.mov')
  await expanded.getByRole('button', { name: '返回列表' }).click()
  await button('返回上一级').click()
  await file('audio.cbz').click()
  await page.locator('.package-list').getByText('sound.wav').click()
  const sound = nativeAudio()
  await waitingFor(sound, 0)
  assert(Number(await sound.getAttribute('data-duration')) > 350)
  await seekNative(sound, 351)
  await waitingFor(sound, 351.1)
  await button('返回目录').click()
  await button('设置').click()
  await openViewerSettings(page, '视频')
  await autoplay.click()
  await button('保存设置').click()
  await file('audio.cbz').dblclick()
  await file('sound.wav').click()
  await waitingFor(sound, 351)
  console.log('OK large Store MOV and WAV, tail metadata, autoplay settings, wheel, seeking and resume')
  const shelf = join(addresses, 'cover-rules')
  await mkdir(join(shelf, 'Album'), { recursive: true })
  const names = ['01.png', '02.png', '03.png', '04.png', 'P-cover.jpeg', '封面.png']
  for (const name of names) await writeFile(join(shelf, 'Album', name), sample)
  await writeFile(join(shelf, 'volume.cbz'), zipSync(Object.fromEntries(names.map((name) => ['p/' + name, sample]))))
  await page.keyboard.press('Control+l')
  await address.fill(shelf)
  await address.press('Enter')
  await file('volume.cbz').waitFor()
  const checkCovers = (name) => page.waitForFunction((name) => {
    const images = [...document.querySelectorAll('.entry-card .folder-art img')]
    return images.length === 2 && images.every((img) =>
      img.naturalWidth > 0 && decodeURIComponent(new URL(img.src).pathname).endsWith('/' + name))
  }, name)
  await checkCovers('P-cover.jpeg')
  await button('设置').click()
  await button('布局与浏览').click()
  await page.getByLabel('封面匹配规则').fill('封面')
  await button('保存设置').click()
  await checkCovers('封面.png')
  await button('设置').click()
  await button('布局与浏览').click()
  await button('恢复默认规则').click()
  await button('保存设置').click()
  await checkCovers('P-cover.jpeg')
  console.log('OK custom cover names in desktop folders and nested CBZ pages')
  const streams = join(addresses, 'Transport streams')
  await mkdir(streams)
  await copyFile(fixturePath('media/sub/片段 1.ts'), join(streams, 'clip.ts'))
  await writeFile(join(streams, 'code.ts'), 'const answer: number = 42')
  await page.keyboard.press('Control+l')
  await address.fill(streams)
  await address.press('Enter')
  await file('clip.ts').waitFor()
  assert.deepEqual(await page.locator('.status-media').allTextContents(), ['1 个视频'])
  await button('网格视图').click()
  await file('clip.ts').locator('.video-badge').filter({ hasText: '00:04' }).waitFor()
  assert.equal(await file('code.ts').locator('.video-badge').count(), 0)
  await file('clip.ts').click()
  await nativeVideo().locator('canvas[data-ready]').waitFor()
  assert.equal(await nativeVideo().getAttribute('data-paused'), 'true')
  await nativeVideo().locator('[title=播放]').click()
  await waitingFor(nativeVideo(), 0.1)
  const stream = page.locator('.inspector video')
  await file('code.ts').click()
  await page.locator('.source-code .hljs-keyword').first().waitFor()
  console.log('OK MPEG-TS preview and thumbnail alongside TypeScript source')
  const music = join(addresses, 'Music')
  await mkdir(music)
  await writeFile(join(music, '04.opus'), silentOpus)
  const artwork = await readFile(fixturePath('sample.png'))
  await writeFile(join(music, '01.flac'), silentFlac(artwork))
  await writeFile(join(music, '02.flac'), silentFlac())
  await writeFile(join(music, '03.flac'), silentFlac())
  await writeFile(join(music, 'CoVeR.png'), artwork)
  await writeFile(join(music, '02.png'), artwork)
  await page.keyboard.press('Control+l')
  await address.fill(music)
  await address.press('Enter')
  await file('04.opus').click()
  await button('文件信息').click()
  const audioDetails = page.locator('.file-details')
  for (const text of ['Opus', 'Ogg', '48 kHz', '音乐人', '3 / 12', '2026']) {
    await audioDetails.getByText(text, { exact: true }).waitFor()
  }
  assert.equal(await audioDetails.locator('.original-file').count(), 0)
  await file('02.flac').click()
  await audioDetails.getByText('8 kHz').waitFor()
  await audioDetails.getByText('16 bit').waitFor()
  assert.doesNotMatch(await audioDetails.innerText(), /Opus|音乐人/)
  await button('文件信息').click()
  console.log('OK Ogg Opus and FLAC technical metadata and tags without a cover')
  const art = page.locator('.album-sleeve img')
  for (const layout of ['网格视图', '瀑布流视图']) {
    await button(layout).click()
    for (const [name, src] of [['01.flac', /^blob:/], ['02.flac', /\/02.png\?/], ['03.flac', /\/CoVeR.png\?/]]) {
      const row = file(name)
      await row.locator('.audio-badge').filter({ hasText: '00:02' }).waitFor()
      const thumb = row.locator('img[data-loaded]')
      await thumb.waitFor()
      assert.match(await thumb.getAttribute('src'), src)
      await row.click()
      await page.locator('.audio-track strong').filter({ hasText: 'Demo' }).waitFor()
      assert.equal(await page.locator('.audio-track span').innerText(), '演奏者 · 试音')
      await page.waitForFunction(() => document.querySelector('.album-sleeve img')?.naturalWidth === 960)
      assert.match(await art.getAttribute('src'), src)
    }
  }
  console.log('OK embedded FLAC, same-name and album artwork, duration, tags and masonry')
  const audioTrack = async (name) => {
    const audio = page.locator('.inspector').getByLabel('预览 ' + name, { exact: true }).locator('.native-player')
    await audio.locator('.native-seek:enabled').waitFor()
    return audio
  }
  await art.hover()
  await page.mouse.wheel(0, -120)
  const secondTrack = await audioTrack('02.flac')
  await waitingFor(secondTrack, 0)
  assert.equal(await secondTrack.locator('[title=静音]').count(), 1)
  await page.keyboard.press('ArrowUp')
  const firstTrack = await audioTrack('01.flac')
  await waitingFor(firstTrack, 0)
  assert.equal(await secondTrack.count(), 0)
  await firstTrack.locator('[title=暂停]').click()
  await button('预览全屏').click()
  await button('退出预览全屏').waitFor()
  assert.equal(await firstTrack.getAttribute('data-paused'), 'true')
  await art.hover()
  await page.mouse.wheel(0, 120)
  await waitingFor(await audioTrack('02.flac'), 0)
  await page.keyboard.press('ArrowRight')
  await audioTrack('03.flac')
  await button('退出预览全屏').click()
  await button('设置').click()
  await openViewerSettings(page, '视频')
  assert.equal(await autoplay.getAttribute('aria-checked'), 'false')
  await openViewerSettings(page, '音频')
  await audioAutoplay.click()
  await button('保存设置').click()
  await file('01.flac').click()
  assert.equal(await (await audioTrack('01.flac')).getAttribute('data-paused'), 'true')
  console.log('OK independent FLAC autoplay, wheel and arrow navigation in side and fullscreen preview')
  const media = fixturePath('media')
  const { serve, requests } = await playlistFixture()
  // This server sends no CORS headers. Relative paths must use the redirect target.
  const server = createServer((req, res) => {
    if (req.url.startsWith('/alias/'))
      return res.writeHead(302, { Location: req.url.slice('/alias'.length) }).end()
    serve(req, res)
  })
  await new Promise((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve))
  try {
    const origin = 'http://127.0.0.1:' + server.address().port
    const signature = '?token=sample%2Bsig'
    await assert.rejects(page.evaluate((url) => window.viewDesktop.openPlaylistAddress(url), origin + '/main.m3u8'))
    for (const online of [false, true]) {
      for (const name of ['main.m3u8', 'video.mov']) {
        await page.keyboard.press('Control+l')
        const path = name.endsWith('.m3u8') ? '/alias/' + name : '/' + name
        await address.fill(online ? origin + path + signature : join(media, name))
        await address.press('Enter')
        if (!online && name === 'video.mov') {
          await nativeVideo().locator('canvas[data-ready]').waitFor()
          await seekNative(nativeVideo(), 2)
          await nativeVideo().locator('[title=播放]').click()
          await waitingFor(nativeVideo(), 2.1)
          continue
        }
        await page.waitForFunction((name) => {
          const player = document.querySelector('.inspector video')
          return player?.closest('.inspector').innerText.includes(name) && player.videoWidth === 160
        }, name)
        assert(await stream.evaluate((video) => video.paused))
        assert.equal(await page.getByLabel('视频播放引擎').count(), 0)
        await stream.evaluate((video) => {
          video.currentTime = 2
          return video.play()
        })
        await page.waitForFunction(() => document.querySelector('.inspector video')?.currentTime > 2.1)
        if (online) assert(requests.some(([path, search]) => path === name && search === signature))
      }
    }
    assert(requests.some(([path]) => path === 'sub/片段 1.ts'))
    assert(!requests.some(([, , range]) => range === 'bytes=0-4095'))
    console.log('OK local and signed HTTP M3U8/MOV playback and seeking without CORS')
  } finally {
    server.close()
    server.closeAllConnections()
  }
  {
    const clips = join(addresses, 'ProRes')
    await mkdir(clips)
    for (const name of ['proxy.mov', 'silent.mov'])
      await copyFile(join(import.meta.dirname, 'native-fixtures', name), join(clips, name))
    await page.keyboard.press('Control+l')
    await address.fill(clips)
    await address.press('Enter')
    await button('网格视图').click()
    await file('proxy.mov').locator('.video-badge').filter({ hasText: '00:18' }).waitFor()
    await file('proxy.mov').hover()
    await file('proxy.mov').locator('.hover-clip[data-ready]').waitFor()
    await button('设置').click()
    await openViewerSettings(page, '视频')
    await button('左移 浏览器').click()
    await button('左移 浏览器').click()
    await button('右移 mpv 硬解').click()
    assert.deepEqual(await ranking(), ['浏览器', 'mpv 软解', 'mpv 硬解'])
    await button('保存设置').click()
    await file('proxy.mov').click()
    const video = nativeVideo()
    await video.locator('canvas[data-ready]').waitFor()
    assert.equal(await video.getAttribute('data-paused'), 'true')
    assert(Number(await video.getAttribute('data-duration')) > 17)
    await button('文件信息').click()
    await page.locator('.file-details').getByText('Apple ProRes 422 Proxy (apco)').waitFor()
    await button('文件信息').click()
    await seekNative(video, 17)
    await seekNative(video, 1)
    await video.locator('[title=播放]').click()
    await waitingFor(video, 1.25)
    await file('silent.mov').click()
    await video.locator('canvas[data-ready]').waitFor()
    assert.equal(await video.getAttribute('data-paused'), 'true')
    assert(Number(await video.getAttribute('data-duration')) < 4)
    console.log('OK automatic fallback from browser to mpv for ProRes MOV with and without audio')
  }
  await page.keyboard.press('Control+l')
  await address.fill(album)
  await address.press('Enter')
  await file('first.txt').waitFor()
  await button('收藏当前文件夹').click()
  await button('取消收藏当前文件夹').waitFor()
  await app.close()
  app = null
  const moved = join(addresses, 'moved')
  await rename(album, moved)
  await open('sample.png')
  await button('设置').click()
  await openViewerSettings(page, '音频')
  assert.equal(await page.getByRole('switch', { name: '音频自动播放' }).getAttribute('aria-checked'), 'false')
  await openViewerSettings(page, '视频')
  assert.deepEqual(await ranking(), ['浏览器', 'mpv 软解', 'mpv 硬解'])
  console.log('OK audio autoplay and video engine priority survive restart')
  await page.keyboard.press('Escape')
  const missing = page.locator('.sidebar-place').filter({ hasText: '旅行 #1 100%' })
  await missing.click()
  await page.getByText('找不到该文件夹，请检查路径或磁盘连接。').waitFor()
  await missing.click({ button: 'right' })
  await page.getByRole('menuitem', { name: '取消收藏' }).click()
  await page.getByRole('heading', { name: '还没有收藏的文件夹' }).waitFor()
  assert.equal(await missing.count(), 0)
  assert.equal(await readFile(join(moved, 'first.txt'), 'utf8'), 'first')
  await app.close()
  app = null
  await open('sample.png')
  assert.deepEqual(await page.evaluate(async () => (await window.viewDesktop.state()).favorites), [])
  console.log('OK moved folder can be unpinned from the sidebar and stays unpinned on restart')
  const photos = join(run, 'cameras')
  await mkdir(photos)
  const covers = await coverFixtures()
  // A larger corrupt image can only be rejected during decoding. Ensure
  // that path also falls back, independently of the tiny CBR/RAR entries.
  covers['decode.cbz'] = zipSync({
    '01.jpg': Buffer.alloc(512),
    'book/p-cover.png': await readFile(join(files, 'sample.png')),
  })
  const coverRequests = []
  const coverFailures = []
  page.on('request', (request) => {
    const url = new URL(request.url())
    if (url.searchParams.has('thumbnail')) coverRequests.push(url.pathname)
  })
  page.on('response', (response) => {
    const url = new URL(response.url())
    if (url.searchParams.has('thumbnail') && response.status() >= 400)
      coverFailures.push([url.pathname, response.status()])
  })
  for (const [name, contents] of Object.entries(covers)) await writeFile(join(photos, name), contents)
  await page.keyboard.press('Control+l')
  await page.keyboard.insertText(photos)
  await page.getByLabel('地址栏', { exact: true }).press('Enter')
  await file('book.7z').waitFor()
  await button('网格视图').click()
  for (const name of Object.keys(covers)) {
    const image = file(name).locator(/\.(?:rar|cbr|cbz|7z)$/.test(name) ? '.folder-art img' : '.thumbnail img[data-loaded]').first()
    await image.waitFor()
    await page.waitForFunction((img) => img.naturalWidth > 0, await image.elementHandle())
    const [w, h] = await image.evaluate((img) => [img.naturalWidth, img.naturalHeight])
    assert(w > 30 && h > 30 && (name === 'nikon.nef' ? h > w : w > h), name)
    if (name === 'book.7z') assert.equal(w, 288)
  }
  await button('设置').click()
  await button('布局与浏览').click()
  await page.getByLabel('封面匹配规则').fill('001')
  const undecodable = page.waitForResponse((response) =>
    new URL(response.url()).pathname.endsWith('/decode.cbz/01.jpg'))
  await button('保存设置').click()
  assert.equal((await undecodable).status(), 204)
  await page.waitForFunction(() => document.querySelector('[data-entry-url$="/book.7z"] .folder-art img')?.naturalWidth === 112)
  for (const name of ['comic.cbr', 'pages.rar', 'decode.cbz']) {
    await page.waitForFunction((name) => {
      const img = document.querySelector('[data-entry-url$="/' + name + '"] .folder-art img')
      return img?.naturalWidth > 0 && img.src.includes('/book/p-cover.')
    }, name)
  }
  assert.deepEqual(coverRequests.filter((path) => /\.(?:cbr|rar)\/01\.jpg$/.test(path)), [])
  assert.deepEqual(coverFailures, [])
  console.log('OK native RAR / CBR / 7Z covers, cover rule change, RAW orientation and both HEIF paths')
  assert.deepEqual(errors, [])
} catch (e) {
  console.error(e)
  if (page && !page.isClosed()) console.log((await page.locator('body').innerText()).slice(0, 600))
  process.exitCode = 1
} finally {
  try {
    if (app) await app.close()
  } finally {
    await rm(run, { recursive: true, force: true, maxRetries: 6 })
  }
}
