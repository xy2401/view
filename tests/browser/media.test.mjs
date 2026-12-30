import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { copyFile, mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright'
import { startSharing } from '../../apps/desktop/src/sharing/server.mjs'
import { fixturePath, testDirectory } from '../paths.mjs'
import { openViewerSettings } from './viewer-settings.mjs'

const button = (parent, name) => parent.getByRole('button', { name, exact: true })

async function open(t, prepare) {
  const folder = await testDirectory('media', t)
  await mkdir(join(folder, 'album'))
  await prepare?.(folder)
  for (const name of ['first.png', 'second.png']) {
    await copyFile(fixturePath('sample.png'), join(folder, name))
  }
  await copyFile(fixturePath('video.webm'), join(folder, 'album', 'clip.webm'))
  const srt = '1\n00:00:00,000 --> 00:00:03,000\n'
  await writeFile(join(folder, 'clip.srt'), srt + 'Wrong folder')
  await writeFile(join(folder, 'album', 'clip.zh.srt'), srt + '中文字幕')
  await writeFile(
    join(folder, 'album', 'clip.en.vtt'),
    'WEBVTT\n\n00:00.000 --> 00:03.000\nEnglish',
  )
  const key = randomUUID()
  const server = await startSharing({
    host: '127.0.0.1',
    accessKey: key,
    webRoot: fileURLToPath(new URL('../../apps/web/dist/', import.meta.url)),
    getShares: () => [{ id: 'samples', name: '媒体样本', path: folder }],
  })
  t.after(() => server.stop())
  const browser = await chromium.launch({ executablePath: process.env.VIEW_CHROMIUM_PATH })
  t.after(() => browser.close())
  const page = await browser.newPage({ viewport: { width: 1180, height: 780 } })
  page.setDefaultTimeout(6000)
  const errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  t.after(() => assert.deepEqual(errors, []))
  await page.goto('http://127.0.0.1:' + server.port)
  await page.getByLabel('访问密钥', { exact: true }).fill(key)
  await button(page, '打开共享位置').click()
  await page
    .getByRole('main')
    .getByRole('button', { name: /媒体样本/ })
    .click()
  await button(page, '展开 album').waitFor()
  return page
}

function silentWav() {
  // Two seconds of silent 8-bit mono PCM at 8 kHz.
  const wav = Buffer.alloc(16044, 128)
  wav.write('RIFF', 0)
  wav.writeUInt32LE(wav.length - 8, 4)
  wav.write('WAVEfmt ', 8)
  wav.writeUInt32LE(16, 16)
  wav.writeUInt16LE(1, 20)
  wav.writeUInt16LE(1, 22)
  wav.writeUInt32LE(8000, 24)
  wav.writeUInt32LE(8000, 28)
  wav.writeUInt16LE(1, 32)
  wav.writeUInt16LE(8, 34)
  wav.write('data', 36)
  wav.writeUInt32LE(wav.length - 44, 40)
  return wav
}

test('file favorites use the context menu and preview without stars in any file layout', async (t) => {
  const page = await open(t, async (folder) => {
    await copyFile(fixturePath('video.webm'), join(folder, 'video.webm'))
    await writeFile(join(folder, 'song.wav'), silentWav())
    await writeFile(join(folder, 'notes.txt'), 'Notes')
  })
  const stars = page.locator('.file-bands .star-button')
  for (const layout of ['列表视图', '网格视图', '瀑布流视图']) {
    await button(page, layout).click()
    for (const name of ['first.png', 'video.webm', 'song.wav', 'notes.txt']) {
      const file = page.locator('[data-entry-url$="/' + name + '"]')
      const preview = page.getByRole('region', { name: '预览 ' + name })
      const menu = page.getByRole('menu', { name, exact: true })
      await file.click()
      await button(preview, '收藏文件').waitFor()
      await file.hover()
      assert.equal(await stars.count(), 0, layout + ' ' + name)
      await file.click({ button: 'right' })
      await menu.getByRole('menuitem', { name: '收藏', exact: true }).click()
      await button(preview, '取消收藏').waitFor()
      assert.equal(await stars.count(), 0, layout + ' ' + name)
      await file.click({ button: 'right' })
      await menu.getByRole('menuitem', { name: '取消收藏', exact: true }).click()
      await button(preview, '收藏文件').waitFor()
    }
  }
})

test('MPEG-TS plays and seeks while TypeScript with the same suffix stays in the code viewer', async (t) => {
  const page = await open(t, async (folder) => {
    await copyFile(fixturePath('media/sub/片段 1.ts'), join(folder, 'video.ts'))
    await writeFile(join(folder, 'code.ts'), 'const x: number = 1'.padEnd(188 * 3))
  })
  const clip = page.locator('[data-entry-url$="/video.ts"]')
  const code = page.locator('[data-entry-url$="/code.ts"]')
  const filter = page.getByLabel('筛选文件类型')
  await filter.selectOption('video')
  await clip.waitFor()
  assert.equal(await code.count(), 0)
  await filter.selectOption('all')
  await code.click()
  await page.locator('.source-code .hljs-keyword').first().waitFor()
  if (!await page.evaluate(() => MediaSource.isTypeSupported('video/mp2t; codecs="avc1.42E01E, mp4a.40.2"'))) return
  await clip.click()
  const video = page.locator('.inspector video')
  await page.waitForFunction(() => document.querySelector('.inspector video')?.currentTime > 0)
  const node = await video.elementHandle()
  assert.deepEqual(await video.evaluate((v) => [v.videoWidth, v.videoHeight, Math.round(v.duration)]), [160, 90, 4])
  await video.evaluate((v) => { v.currentTime = 2 })
  await page.waitForFunction((v) => !v.seeking && v.currentTime > 2.1, node)
  await code.click()
  await page.locator('.source-code .hljs-keyword').first().waitFor()
  assert(await node.evaluate((v) => v.paused && !v.hasAttribute('src')))
})

test('expanded and fullscreen wheel navigation autoplays each video and stops the previous one', async (t) => {
  const page = await open(t, async (folder) => {
    for (const name of ['middle.webm', 'next.webm'])
      await copyFile(fixturePath('video.webm'), join(folder, name))
  })
  const sort = page.getByLabel('排序依据')
  const file = (name) => page.locator('[data-entry-url$="/' + name + '"]')
  const image = (name) => page.locator('.image-frame:not(.holding) img[alt="' + name + '"]')
  const video = (name) => page.getByRole('dialog', { name: '预览 ' + name }).locator('video')
  const roll = async (target, delta) => {
    await target.hover()
    await page.mouse.wheel(0, delta)
  }
  const playing = async (name) => {
    const node = await video(name).elementHandle()
    await page.waitForFunction((v) => !v.paused && v.currentTime > 0, node)
    return node
  }
  await sort.selectOption('name')
  await file('first.png').dblclick()
  await roll(image('first.png'), 120)
  const first = await playing('middle.webm')
  // Distinct wheel notches, beyond the trackpad inertia guard.
  await page.waitForTimeout(250)
  await roll(video('middle.webm'), 120)
  const second = await playing('next.webm')
  assert(await first.evaluate((v) => v.paused))
  await second.evaluate((v) => v.pause())
  await page.waitForTimeout(250)
  await roll(video('next.webm'), 120)
  await image('second.png').waitFor()
  await button(page, '预览全屏').click()
  await button(page, '退出预览全屏').waitFor()
  await roll(image('second.png'), -120)
  const back = await playing('next.webm')
  await back.evaluate((v) => v.pause())
  await page.waitForTimeout(250)
  await roll(video('next.webm'), -120)
  const last = await playing('middle.webm')
  await page.waitForTimeout(250)
  await roll(video('middle.webm'), -120)
  await image('first.png').waitFor()
  assert(await last.evaluate((v) => v.paused))
  await button(page, '退出预览全屏').click()
  await button(page, '返回列表').click()
  await file('middle.webm').click()
  await page.waitForFunction(() => {
    const video = document.querySelector('.inspector video')
    return video && !video.paused && video.currentTime > 0
  })
})

test('media navigation follows the displayed order across images, audio and video in every preview size', async (t) => {
  const page = await open(t, async (folder) => {
    await writeFile(join(folder, 'left.wav'), silentWav())
    await writeFile(join(folder, 'left.txt'), 'not media')
    await copyFile(fixturePath('video.webm'), join(folder, 'middle.webm'))
    await writeFile(join(folder, 'next.wav'), silentWav())
  })
  const preview = page.locator('.preview-content')
  const show = async (name, selector) => {
    const item = preview.locator(selector)
    await item.waitFor()
    assert.equal(await preview.getAttribute('aria-label'), '预览 ' + name)
    return item
  }
  const roll = async (target, delta) => {
    await target.hover()
    await page.mouse.wheel(0, delta)
  }
  await page.getByLabel('排序依据').selectOption('name')
  await page.locator('[data-entry-url$="/first.png"]').click()
  await roll(await show('first.png', '.image-frame img'), 120)
  await show('left.wav', '.album-sleeve')
  assert.equal(await preview.locator('.steps span').innerText(), '2 / 5')
  await page.keyboard.press('ArrowRight')
  const video = await show('middle.webm', 'video')
  await video.focus()
  await page.keyboard.press('ArrowDown')
  await show('next.wav', 'audio')
  await button(preview, '放大预览').click()
  await page.waitForTimeout(250)
  await roll(preview.locator('.album-sleeve'), 120)
  await show('second.png', '.image-frame:not(.holding) img')
  await page.keyboard.press('ArrowLeft')
  await show('next.wav', '.audio-track')
  await button(preview, '预览全屏').click()
  await button(preview, '退出预览全屏').waitFor()
  await roll(preview.locator('.audio-track'), -120)
  await show('middle.webm', 'video')
  await page.keyboard.press('PageUp')
  await show('left.wav', 'audio')
  await page.keyboard.press('ArrowUp')
  await show('first.png', '.image-frame:not(.holding) img')
  await page.keyboard.press('PageDown')
  await show('left.wav', 'audio')
  assert(await page.evaluate(() => document.fullscreenElement?.classList.contains('inspector')))
})

test('audio autoplays on first open and track changes without stealing the player seek keys', async (t) => {
  const page = await open(t, async (folder) => {
    for (const name of ['a.wav', 'b.wav', 'c.wav']) await writeFile(join(folder, name), silentWav())
  })
  await page.getByLabel('筛选文件类型').selectOption('audio')
  await page.locator('[data-entry-url$="/a.wav"]').dblclick()
  const track = async (name) => {
    const audio = page.getByRole('dialog', { name: '预览 ' + name }).locator('audio')
    const node = await audio.elementHandle()
    await page.waitForFunction((el) => el.readyState >= 2, node)
    return node
  }
  const a = await track('a.wav')
  await page.waitForFunction((el) => !el.paused && !el.muted && el.currentTime > 0, a)
  await a.evaluate((el) => el.pause())
  await a.focus()
  await a.evaluate((el) => { el.currentTime = 1 })
  await page.keyboard.press('ArrowLeft')
  assert.equal(await a.evaluate((el) => el.currentTime), 0)
  // Click Chromium's internal play button: audio.focus() alone hides this focus trap.
  await a.click({ position: { x: 28, y: (await a.boundingBox()).height / 2 } })
  await page.waitForFunction((el) => !el.paused && el.currentTime > 0 && el.matches(':focus'), a)
  await page.keyboard.press('ArrowDown')
  const b = await track('b.wav')
  await page.waitForFunction((el) => !el.paused && el.currentTime > 0, b)
  assert(await a.evaluate((el) => el.paused))
  await b.click({ position: { x: 28, y: (await b.boundingBox()).height / 2 } })
  // The paused flag changes before the native pause event returns focus to the player.
  await page.waitForFunction((el) => el.paused && el.matches(':focus'), b)
  await page.keyboard.press('ArrowDown')
  const c = await track('c.wav')
  await page.waitForFunction((el) => !el.paused && el.currentTime > 0, c)
  assert(await button(page, '下一个').isDisabled())
  await page.locator('.audio-stage').hover()
  await page.mouse.wheel(0, -120)
  await page.waitForFunction((el) => !el.paused && el.currentTime > 0, await track('b.wav'))
  assert(await c.evaluate((el) => el.paused))
  const rate = page.getByRole('combobox', { name: '播放倍速' })
  await rate.press('ArrowDown')
  assert(await page.getByRole('dialog', { name: '预览 b.wav' }).isVisible())
})

async function checkPlayback(page, name, playing) {
  const media = page.locator('.inspector audio, .inspector video')
  await page.waitForFunction((name) => {
    const el = document.querySelector('.inspector audio, .inspector video')
    return el?.src.endsWith('/' + name) && el.readyState >= 2
  }, name)
  if (playing) await page.waitForFunction((el) => el.currentTime > 0, await media.elementHandle())
  assert.equal(await media.evaluate((el) => el.paused), !playing)
}

test('audio autoplay is independent of video and persists across reloads and manual track changes', async (t) => {
  const page = await open(t, async (folder) => {
    for (const name of ['a.wav', 'b.wav']) await writeFile(join(folder, name), silentWav())
    await copyFile(fixturePath('video.webm'), join(folder, 'clip.webm'))
  })
  const file = (name) => page.locator('[data-entry-url$="/' + name + '"]')
  const settings = page.getByRole('dialog', { name: '设置' })
  const toggle = settings.getByRole('switch', { name: '音频自动播放' })
  const audio = page.locator('.inspector audio')
  await file('a.wav').click()
  await checkPlayback(page, 'a.wav', true)
  await audio.evaluate((el) => el.pause())
  await button(page, '放大预览').click()
  await checkPlayback(page, 'a.wav', false)
  await button(page, '返回列表').click()
  await button(page, '设置').click()
  await openViewerSettings(page, '音频')
  assert.equal(await toggle.getAttribute('aria-checked'), 'true')
  await toggle.click()
  await button(settings, '保存设置').click()
  await settings.waitFor({ state: 'hidden' })
  await file('b.wav').click()
  await checkPlayback(page, 'b.wav', false)
  await file('clip.webm').click()
  await checkPlayback(page, 'clip.webm', true)
  await page.reload()
  await page.getByRole('main').getByRole('button', { name: /媒体样本/ }).click()
  await file('a.wav').dblclick()
  await checkPlayback(page, 'a.wav', false)
  await audio.evaluate((el) => el.play())
  await checkPlayback(page, 'a.wav', true)
  await page.locator('.audio-stage').hover()
  await page.mouse.wheel(0, 120)
  await checkPlayback(page, 'b.wav', false)
  await button(page, '返回列表').click()
  await button(page, '设置').click()
  await openViewerSettings(page, '音频')
  assert.equal(await toggle.getAttribute('aria-checked'), 'false')
  await button(settings, '恢复本页默认值').click()
  assert.equal(await toggle.getAttribute('aria-checked'), 'true')
  await button(settings, '保存设置').click()
  await file('a.wav').click()
  await checkPlayback(page, 'a.wav', true)
})

test('video autoplay covers first open, persists when disabled and respects manual pause', async (t) => {
  const page = await open(t, async (folder) => {
    for (const name of ['a.webm', 'b.webm'])
      await copyFile(fixturePath('video.webm'), join(folder, name))
  })
  const file = (name) => page.locator('[data-entry-url$="/' + name + '"]')
  const inspector = page.locator('.inspector')
  const video = inspector.locator('video')
  const check = (name, playing) => checkPlayback(page, name, playing)
  const settings = page.getByRole('dialog', { name: '设置' })
  const toggle = settings.getByRole('switch', { name: '视频自动播放' })
  const openSettings = async () => {
    await button(page, '设置').click()
    await openViewerSettings(page, '视频')
  }
  await file('a.webm').dblclick()
  await button(inspector, '返回列表').waitFor()
  await check('a.webm', true)
  await video.evaluate((node) => node.pause())
  await button(inspector, '返回列表').click()
  await check('a.webm', false)
  const visitFeed = async () => {
    await button(page, '媒体流').click()
    const feed = page.getByRole('dialog', { name: '媒体流' })
    await feed.locator('video').waitFor()
    assert(await video.evaluate((v) => v.paused))
    await button(feed, '退出媒体流').click()
    await feed.waitFor({ state: 'hidden' })
  }
  await visitFeed()
  await check('a.webm', false)
  await openSettings()
  await button(settings, '返回浏览').click()
  await check('a.webm', false)
  await file('b.webm').click()
  await check('b.webm', true)
  await visitFeed()
  await check('b.webm', true)
  await openSettings()
  const player = await video.elementHandle()
  const at = await player.evaluate((node) => node.currentTime)
  assert(await player.evaluate((node) => node.paused))
  await button(settings, '返回浏览').click()
  await page.waitForFunction(({ node, at }) => node.isConnected && !node.paused && node.currentTime > at, { node: player, at })
  await openSettings()
  assert.equal(await toggle.getAttribute('aria-checked'), 'true')
  await toggle.click()
  await button(settings, '保存设置').click()
  await settings.waitFor({ state: 'hidden' })
  await file('a.webm').click()
  await check('a.webm', false)
  await page.reload()
  await page.getByRole('main').getByRole('button', { name: /媒体样本/ }).click()
  await file('a.webm').dblclick()
  await check('a.webm', false)
  await video.hover()
  await page.mouse.wheel(0, 120)
  await check('b.webm', false)
  await video.evaluate((node) => node.play())
  await check('b.webm', true)
  await button(inspector, '返回列表').click()
  await openSettings()
  assert.equal(await toggle.getAttribute('aria-checked'), 'false')
  await button(settings, '恢复本页默认值').click()
  assert.equal(await toggle.getAttribute('aria-checked'), 'true')
  await button(settings, '保存设置').click()
  await button(inspector, '关闭预览栏').click()
  await file('a.webm').dblclick()
  await check('a.webm', true)
})

test('app fullscreen keeps the explorer usable and Escape unwinds one layer at a time', async (t) => {
  const page = await open(t)
  await button(page, '应用全屏').click()
  await page.waitForFunction(() => document.fullscreenElement === document.documentElement)
  assert(await page.locator('.sidebar').isVisible())
  await page.getByRole('button', { name: /first\.png/ }).click()
  await page.locator('.image-frame img').waitFor()
  await page.keyboard.press('Control+,')
  const settings = page.locator('dialog[open]')
  await settings.waitFor()
  await page.keyboard.press('Escape')
  await settings.waitFor({ state: 'hidden' })
  await button(page, '退出应用全屏').waitFor()

  await button(page, '放大预览').click()
  await page.keyboard.press('f')
  await button(page, '退出预览全屏').waitFor()
  assert(await page.locator('.preview-heading').isHidden())
  assert(await page.locator('.preview-footer').isHidden())
  await page.keyboard.press('ArrowRight')
  await page.getByRole('img', { name: 'second.png' }).waitFor()
  await page.keyboard.press('Escape')
  await page.waitForFunction(() => document.fullscreenElement === document.documentElement)
  await button(page, '返回列表').waitFor()
  await page.keyboard.press('Escape')
  await button(page, '放大预览').waitFor()
  await page.keyboard.press('Escape')
  await page.waitForFunction(() => !document.fullscreenElement)
  assert(await page.getByRole('img', { name: 'second.png' }).isVisible())
  await page.keyboard.press('F11')
  await button(page, '退出应用全屏').waitFor()
  await page.keyboard.press('F11')
  await page.waitForFunction(() => !document.fullscreenElement)
})

test('temporary fullscreen works with a closed pane and leaves text input alone', async (t) => {
  const page = await open(t)
  await page.getByRole('button', { name: /first\.png/ }).click()
  await button(page, '关闭预览栏').click()
  assert.equal(await page.locator('.inspector img').count(), 0)
  const address = page.getByLabel('地址栏', { exact: true })
  await address.focus()
  await page.keyboard.press('f')
  assert.equal(await page.evaluate(() => document.fullscreenElement), null)
  await page.keyboard.press('Escape')
  await button(page.locator('.topbar'), '预览全屏').click()
  await button(page, '退出预览全屏').waitFor()
  await page.keyboard.press('ArrowRight')
  await page.getByRole('img', { name: 'second.png' }).waitFor()
  await page.keyboard.press('Escape')
  await page.locator('.inspector').waitFor({ state: 'hidden' })
  // The browser removes the fullscreen layout before React unmounts the image and filmstrip.
  await page.waitForFunction(() => !document.querySelector('.inspector img'))
  assert.equal(await page.locator('.inspector img').count(), 0)
  await page.keyboard.press('f')
  await page.getByRole('img', { name: 'second.png' }).waitFor()
  await button(page, '退出预览全屏').click()
  await page.locator('.inspector').waitFor({ state: 'hidden' })
})

test('zoom, checkerboard and native fullscreen are independent of the thumbnail layout', async (t) => {
  const page = await open(t)
  await page.getByRole('button', { name: /first\.png/ }).click()
  const frame = page.locator('.image-frame')
  await page.locator('.image-frame img').evaluate((img) => img.decode())
  const scale = button(page, '原始尺寸')
  const initial = await scale.innerText()
  assert(
    await frame.evaluate(
      (node) =>
        !node.dispatchEvent(
          new WheelEvent('wheel', {
            deltaY: -100,
            ctrlKey: true,
            cancelable: true,
            clientX: 900,
            clientY: 400,
          }),
        ),
    ),
  )
  await page.waitForFunction(
    (before) => document.querySelector('[aria-label="原始尺寸"]').innerText !== before,
    initial,
  )
  assert(parseInt(await scale.innerText()) > parseInt(initial))
  await button(page, '透明背景棋盘格').click()
  await page.locator('.image-canvas.checkerboard').waitFor()
  const paneScale = await scale.innerText()
  await button(page, '预览全屏').click()
  await page.waitForFunction(() => document.fullscreenElement?.classList.contains('inspector'))
  await page.waitForFunction(() => {
    const image = document.querySelector('.image-frame img').getBoundingClientRect()
    return (
      image.width <= innerWidth &&
      image.height <= innerHeight &&
      (Math.abs(image.width - innerWidth) < 1 || Math.abs(image.height - innerHeight) < 1)
    )
  })
  assert.deepEqual(await frame.boundingBox(), { x: 0, y: 0, ...page.viewportSize() })
  await button(page, '退出预览全屏').click()
  await page.waitForFunction(() => !document.fullscreenElement)
  await button(page, '预览全屏').waitFor()
  assert.equal(await scale.innerText(), paneScale)
  await button(page, '预览全屏').click()
  await button(page, '退出预览全屏').waitFor()
  await button(page, '下一个').click()
  await page.getByRole('img', { name: 'second.png' }).waitFor()
  await page.keyboard.press('Escape')
  await page.waitForFunction(() => !document.fullscreenElement)
  assert(await page.locator('.image-canvas.checkerboard').isVisible())
})

test('feed scans collapsed folders, filters, steps, stars and restores the closed preview', async (t) => {
  const page = await open(t)
  await page.getByRole('button', { name: /second\.png/ }).click()
  await button(page, '关闭预览栏').click()
  await button(page, '媒体流').click()
  const feed = page.getByRole('dialog', { name: '媒体流' })
  await button(feed, '视频 1').waitFor()
  await feed.getByRole('img', { name: 'second.png' }).waitFor()
  await page.setViewportSize({ width: 1200, height: 780 })
  const top = await feed.locator('header').boundingBox()
  const controls = await feed.locator('footer').boundingBox()
  assert.equal(controls.y, top.y)
  assert(controls.x + controls.width <= top.x)
  const body = await feed.locator('.feed-body').boundingBox()
  assert.equal(body.y + body.height, 780)
  async function dismissPicker(name) {
    const select = feed.getByRole('combobox', { name, exact: true })
    await select.click()
    const option = select.locator('option:checked')
    await option.waitFor()
    const box = await option.boundingBox()
    assert(box.width > (await select.boundingBox()).width)
    assert(box.x >= 0 && box.x + box.width <= page.viewportSize().width)
    await page.keyboard.press('Escape')
    await option.waitFor({ state: 'hidden' })
    assert(await select.isVisible())
  }
  await dismissPicker('播放模式')
  await button(feed, '预览全屏').click()
  await page.waitForFunction(() => document.fullscreenElement?.classList.contains('feed'))
  await button(feed, '退出预览全屏').waitFor()
  assert(await feed.locator('.feed-bar').first().isHidden())
  await dismissPicker('全屏工具栏')
  assert(await page.evaluate(() => document.fullscreenElement?.classList.contains('feed')))
  await page.keyboard.press('Escape')
  await page.waitForFunction(() => !document.fullscreenElement)
  assert(await feed.isVisible())
  await button(feed, '含子目录').click()
  await button(feed, '视频 0').waitFor()
  await button(feed, '含子目录').click()
  await button(feed, '视频 1').waitFor()
  await button(feed, '图片 2').click()
  await feed.locator('video').waitFor()
  await page.waitForFunction(() => {
    const video = document.querySelector('dialog video')
    return !video.paused && video.textTracks[0]?.cues?.[0]?.text === '中文字幕'
  })
  const captions = button(feed, '字幕')
  const rate = feed.getByRole('combobox', { name: '播放倍速' })
  await rate.selectOption('1.25')
  assert.equal(await captions.getAttribute('aria-expanded'), 'false')
  await captions.click()
  assert.equal(await feed.locator('.caption-tools .playback-rate').count(), 0)
  await page.keyboard.press('Escape')
  assert.equal(await captions.getAttribute('aria-expanded'), 'false')
  assert.equal(await feed.locator('video').evaluate((el) => el.playbackRate), 1.25)
  await button(feed, '收藏文件').click()
  await button(feed, '取消收藏').waitFor()
  await button(feed, '图片 2').click()
  await button(feed, '播放列表').click()
  await feed.getByRole('button', { name: /first\.png/ }).click()
  await feed.getByRole('img', { name: 'first.png' }).hover()
  await page.mouse.wheel(0, 120)
  await feed.getByRole('img', { name: 'second.png' }).waitFor()
  await page.keyboard.press('z')
  await button(feed, '显示工具栏').waitFor()
  await page.keyboard.press('z')
  await button(feed, '视频 1').click()
  await button(feed, '幻灯片间隔').click()
  await button(page, '1 秒').click()
  await feed.getByRole('img', { name: 'first.png' }).waitFor()
  await page.keyboard.press('Escape')
  await feed.waitFor({ state: 'hidden' })
  assert(await page.locator('.inspector').isHidden())
  assert.equal(await button(page, '展开 album').getAttribute('aria-expanded'), 'false')
  await page.reload()
  await button(page, '我的收藏').click()
  await page
    .getByRole('main')
    .getByRole('button', { name: /clip\.webm/ })
    .click()
  const preview = page.getByRole('region', { name: '预览 clip.webm' })
  await preview.locator('video').waitFor()
  await button(preview, '取消收藏').click()
  await button(page, '我的收藏').click()
  await page.getByRole('heading', { name: '还没有收藏' }).waitFor()
})

test('audio and video each inherit legacy playback values and remember their changes independently', async (t) => {
  const page = await open(t, async (folder) => {
    for (const name of ['first', 'second']) {
      await writeFile(join(folder, name + '.wav'), silentWav())
      await copyFile(fixturePath('video.webm'), join(folder, name + '.webm'))
    }
  })
  await page.evaluate(() => {
    localStorage.setItem('view.playback.v1', JSON.stringify({ volume: 0.6, rate: 1.25, previewMode: 'repeat' }))
    const prefs = JSON.parse(localStorage.getItem('view.explorer.v1') ?? '{}')
    prefs.viewer = { ...prefs.viewer, autoplayAudio: false, autoplayVideo: false }
    localStorage.setItem('view.explorer.v1', JSON.stringify(prefs))
  })
  const reopen = async () => {
    await page.reload()
    await page.getByRole('main').getByRole('button', { name: /媒体样本/ }).click()
  }
  const preview = page.locator('.inspector')
  const player = preview.locator('audio, video')
  const mode = preview.getByLabel('播放模式')
  const check = async (name, volume, rate, playbackMode, muted = false) => {
    await page.locator('[data-entry-url$="/' + name + '"]').click()
    await checkPlayback(page, name, false)
    assert.deepEqual(await player.evaluate((el) => [el.volume, el.playbackRate, el.muted]), [volume, rate, muted])
    assert.equal(await mode.inputValue(), playbackMode)
  }
  const configure = async (volume, rate, playbackMode) => {
    await player.evaluate((el, value) => { el.volume = value }, volume)
    await preview.getByLabel('播放倍速').selectOption(String(rate))
    await mode.selectOption(playbackMode)
  }
  await reopen()
  await check('first.wav', 0.6, 1.25, 'repeat')
  await player.evaluate((el) => { el.muted = true })
  await configure(0.25, 0.75, 'loop')
  await check('first.webm', 0.6, 1.25, 'repeat')
  await configure(0.8, 1.5, 'sequence')
  await check('second.wav', 0.25, 0.75, 'loop', true)
  await check('second.webm', 0.8, 1.5, 'sequence')
  await reopen()
  await check('first.wav', 0.25, 0.75, 'loop', true)
  await check('first.webm', 0.8, 1.5, 'sequence')
})

test('viewer settings update a paused video in place and reset only video without losing progress', async (t) => {
  const page = await open(t, (folder) => writeFile(join(folder, 'album', 'song.wav'), silentWav()))
  const preview = page.locator('.inspector')
  const settings = page.getByRole('dialog', { name: '设置', exact: true })
  const save = async () => {
    await button(settings, '保存设置').click()
    await settings.waitFor({ state: 'hidden' })
  }
  await button(page, '展开 album').click()
  await page.locator('[data-entry-url$="/clip.webm"]').click()
  await checkPlayback(page, 'clip.webm', true)
  const video = await preview.locator('video').elementHandle()
  await video.evaluate((el) => { el.pause(); el.currentTime = 1.25 })
  const checkVideo = async (rate, volume, mode) => {
    await page.waitForFunction((el) => !el.seeking, video)
    assert.deepEqual(await video.evaluate((el) => [el.isConnected, el.paused, el.playbackRate, el.volume]),
      [true, true, rate, volume])
    assert(Math.abs(await video.evaluate((el) => el.currentTime) - 1.25) < 0.1)
    assert.equal(await preview.getByLabel('播放倍速').inputValue(), String(rate))
    assert.equal(await preview.getByLabel('播放模式').inputValue(), mode)
  }
  await checkVideo(1, 1, 'stop')
  await button(page, '设置').click()
  await openViewerSettings(page, '视频')
  await settings.getByLabel('视频播放倍速').selectOption('1.75')
  await settings.getByLabel('视频音量').fill('40')
  await settings.getByLabel('视频播放模式').selectOption('repeat')
  await openViewerSettings(page, '音频')
  assert.equal(await settings.getByLabel('音频播放倍速').inputValue(), '1')
  await settings.getByLabel('音频播放倍速').selectOption('0.75')
  await settings.getByLabel('音频音量').fill('65')
  await save()
  await checkVideo(1.75, 0.4, 'repeat')
  await button(page, '设置').click()
  await openViewerSettings(page, '视频')
  await button(settings, '恢复本页默认值').click()
  await save()
  await checkVideo(1, 1, 'stop')
  await page.locator('[data-entry-url$="/song.wav"]').click()
  await checkPlayback(page, 'song.wav', true)
  assert.deepEqual(await preview.locator('audio').evaluate((el) => [el.playbackRate, el.volume]), [0.75, 0.65])
})

test('subtitle preferences remember the language without reusing a path or affecting lyrics', async (t) => {
  const page = await open(t, async (folder) => {
    for (const name of ['next', 'without']) {
      await copyFile(fixturePath('video.webm'), join(folder, 'album', name + '.webm'))
      await writeFile(join(folder, 'album', name + '.zh.srt'), '1\n00:00:00,000 --> 00:00:03,000\n中文')
    }
    await writeFile(join(folder, 'album', 'next.en.vtt'), 'WEBVTT\n\n00:00.000 --> 00:03.000\nNext')
    await writeFile(join(folder, 'album', 'song.wav'), silentWav())
    await writeFile(join(folder, 'album', 'song.lrc'), '[00:00]歌词内容')
  })
  const show = async (file, label = '字幕') => {
    await page.locator('[data-entry-url$="/' + file + '"]').click()
    await button(page, label).click()
    return page.getByRole('combobox', { name: label, exact: true })
  }
  await button(page, '展开 album').click()
  const first = await show('clip.webm')
  await first.selectOption({ label: 'English · clip.en.vtt' })
  assert.match(await (await show('next.webm')).inputValue(), /next\.en\.vtt$/)
  const fallback = await show('without.webm')
  assert.match(await fallback.inputValue(), /without\.zh\.srt$/)
  await fallback.selectOption('')
  assert.match(await (await show('song.wav', '歌词')).inputValue(), /song\.lrc$/)
  await page.reload()
  await page.getByRole('main').getByRole('button', { name: /媒体样本/ }).click()
  await button(page, '展开 album').click()
  assert.equal(await (await show('clip.webm')).inputValue(), '')
  assert(!await page.evaluate(() => localStorage.getItem('view.viewer.v1.video')?.includes('.vtt')))
})

test('volume, speed and disabled subtitles follow preview and feed without overriding feed mute', async (t) => {
  const page = await open(t, async (folder) => {
    await copyFile(
      fixturePath('video.webm'),
      join(folder, 'album', 'next.webm'),
    )
  })
  await button(page, '展开 album').click()
  const choose = async (name) => {
    await page.locator('button.entry-row').filter({ hasText: name }).click()
    await page.waitForFunction((x) => {
      const player = document.querySelector('.inspector video')
      return player?.src.includes(x) && player.readyState >= 2
    }, name)
  }
  await choose('clip.webm')
  const preview = page.locator('.inspector')
  await button(preview, '字幕').click()
  await preview.getByRole('combobox', { name: '字幕', exact: true }).selectOption('')
  await preview.locator('.preview-heading h2').click()
  await preview.getByLabel('播放倍速').selectOption('1.75')
  await preview.locator('video').evaluate((el) => {
    el.volume = 0.4
  })
  await button(page, '媒体流').click()
  const feed = page.getByRole('dialog', { name: '媒体流' })
  await feed.locator('video').evaluate((el) => el.pause())
  const state = (parent) =>
    parent
      .locator('video')
      .evaluate((el) => [
        el.playbackRate,
        el.volume,
        el.muted,
        el.textTracks[0]?.mode === 'showing',
      ])
  assert.deepEqual(await state(feed), [1.75, 0.4, true, false])
  await feed.getByLabel('播放倍速').selectOption('1.5')
  await button(feed, '退出媒体流').click()
  await preview.getByLabel('播放倍速').waitFor()
  assert.deepEqual(await state(preview), [1.5, 0.4, false, false])
  await choose('next.webm')
  assert.deepEqual(await state(preview), [1.5, 0.4, false, false])
  await choose('clip.webm')
  assert.deepEqual(await state(preview), [1.5, 0.4, false, false])
})

test('media metadata, hold to accelerate, fullscreen, playback modes and retry', async (t) => {
  const page = await open(t, async (folder) => {
    await copyFile(
      fixturePath('video.webm'),
      join(folder, 'album', 'next.webm'),
    )
  })
  await button(page, '展开 album').click()
  await page.getByRole('button', { name: /clip\.webm/ }).click()
  const preview = page.locator('.inspector')
  await preview
    .locator('.preview-heading small')
    .filter({ hasText: /48 × 32.*00:03/ })
    .waitFor()
  const video = preview.locator('video')
  await video.evaluate(async (el) => {
    el.muted = true
    await el.play()
  })
  await video.hover()
  await page.mouse.down()
  await preview.locator('.speed-hint').waitFor()
  assert.equal(await video.evaluate((el) => el.playbackRate), 2)
  await page.mouse.up()
  await page.waitForFunction(() => {
    const el = document.querySelector('video')
    return el.playbackRate === 1 && !el.paused
  })
  await video.dblclick()
  await page.waitForFunction(() => document.fullscreenElement?.classList.contains('inspector'))
  const filmstrip = preview.getByRole('combobox', { name: '全屏胶卷栏' })
  await page.waitForFunction(
    () => typeof document.querySelector('video').textTracks[0]?.cues?.[0]?.line === 'number',
  )
  const toolbar = preview.getByRole('combobox', { name: '全屏工具栏' })
  const captionLine = () => video.evaluate((el) => el.textTracks[0].cues[0].line)
  const stacked = await captionLine()
  await filmstrip.selectOption('right')
  assert((await captionLine()) > stacked)
  await toolbar.selectOption('top')
  assert.equal(await captionLine(), 'auto')
  await filmstrip.selectOption('bottom')
  assert.equal(typeof (await captionLine()), 'number')
  await button(page, '退出预览全屏').click()
  const mode = preview.getByLabel('播放模式')
  await mode.selectOption('repeat')
  await video.evaluate((el) => {
    el.currentTime = el.duration - 0.1
    return el.play()
  })
  await page.waitForFunction(() => document.querySelector('video').currentTime < 1)
  await mode.selectOption('sequence')
  await video.evaluate((el) => {
    el.currentTime = el.duration - 0.1
  })
  await page.waitForFunction(() => {
    const el = document.querySelector('video')
    return el?.src.includes('next.webm') && !el.paused
  })
  await mode.selectOption('shuffle')
  await video.evaluate((el) => {
    el.currentTime = el.duration - 0.1
  })
  await page.waitForFunction(() => document.querySelector('video')?.src.includes('clip.webm'))
  await video.evaluate((el) => {
    el.src = 'data:video/webm,invalid'
  })
  await preview
    .getByRole('alert')
    .filter({ hasText: /媒体来源|解码失败/ })
    .waitFor()
  assert(await button(preview, '识别格式').isVisible())
  await button(preview, '重新加载').click()
  await page.waitForFunction(() => document.querySelector('video')?.readyState >= 2)
  assert.equal(await button(preview, '识别格式').count(), 0)
})

test('preview subtitles stay inside the real parent, can switch language, load a local file and turn off', async (t) => {
  const page = await open(t)
  await button(page, '展开 album').click()
  await page.getByRole('button', { name: /clip\.webm/ }).click()
  const select = page.getByRole('combobox', { name: '字幕', exact: true })
  const cue = (text) =>
    page.waitForFunction((expected) => {
      const track = document.querySelector('video')?.textTracks[0]
      return track?.mode === 'showing' && track.cues.length === 1 && track.cues[0].text === expected
    }, text)
  await cue('中文字幕')
  const video = page.locator('video')
  const toggle = button(page, '字幕')
  const rate = page.getByRole('combobox', { name: '播放倍速' })
  const label = page.getByText('倍速', { exact: true })
  assert(await label.locator('svg').isVisible())
  assert.equal(await rate.evaluate((el) => getComputedStyle(el, '::picker-icon').display), 'none')
  assert(await select.isHidden())
  assert.equal(await page.locator('.preview-footer .view-controls').count(), 0)
  const size = await video.boundingBox()
  assert.deepEqual(size, await page.locator('.preview-stage').boundingBox())
  assert.equal(await rate.inputValue(), '1')
  const rateBox = await rate.boundingBox()
  await rate.click({ position: { x: 12, y: 16 } })
  const activeRate = rate.locator('option:checked')
  await activeRate.waitFor()
  assert((await activeRate.boundingBox()).width > rateBox.width)
  await page.keyboard.press('ArrowDown')
  await page.keyboard.press('Escape')
  await activeRate.waitFor({ state: 'hidden' })
  assert.equal(await rate.inputValue(), '1')
  await rate.press('Enter')
  await activeRate.waitFor()
  await page.keyboard.press('ArrowDown')
  await page.keyboard.press('Enter')
  assert.equal(await rate.inputValue(), '1.25')
  await rate.selectOption('1.75')
  await rate.press('ArrowUp')
  assert.equal(await rate.inputValue(), '1.5')
  assert(await activeRate.isHidden())
  assert.deepEqual(await rate.boundingBox(), rateBox)
  assert.equal(await toggle.getAttribute('aria-expanded'), 'false')
  assert.equal(await video.evaluate((el) => el.playbackRate), 1.5)
  await cue('中文字幕')
  await toggle.click()
  assert.equal(await toggle.getAttribute('aria-expanded'), 'true')
  assert.equal(await page.locator('.caption-tools select').count(), 1)
  assert.deepEqual(await video.boundingBox(), size)
  assert.equal(await select.locator('option').count(), 3)
  await select.click()
  await select.locator('option:checked').waitFor()
  await page.keyboard.press('Escape')
  await select.locator('option:checked').waitFor({ state: 'hidden' })
  assert(await select.isVisible())
  await select.selectOption({ label: 'English · clip.en.vtt' })
  await cue('English')
  assert.equal(await rate.inputValue(), '1.5')
  await page.keyboard.press('Escape')
  assert(await select.isHidden())
  assert(await toggle.evaluate((el) => el === document.activeElement))
  assert.deepEqual(await video.boundingBox(), size)
  await video.evaluate((element) => {
    element.pause()
    element.currentTime = 1
  })
  await page.waitForFunction(() => !document.querySelector('video').seeking)
  await button(page, '预览全屏').click()
  await button(page, '退出预览全屏').waitFor()
  assert.deepEqual(await video.boundingBox(), { x: 0, y: 0, ...page.viewportSize() })
  assert(await select.isHidden())
  assert(await video.evaluate((element) => element.controls && element.currentTime === 1))
  await cue('English')
  await page.waitForFunction(
    () => typeof document.querySelector('video').textTracks[0].cues[0].line === 'number',
  )
  await page.keyboard.press('f')
  await toggle.waitFor()
  assert(await select.isHidden())
  assert(await video.evaluate((el) => el.paused && el.currentTime === 1 && el.playbackRate === 1.5))
  await cue('English')
  await toggle.click()
  const chooser = page.waitForEvent('filechooser')
  await button(page, '加载字幕').click()
  await (
    await chooser
  ).setFiles({
    name: 'custom.ass',
    mimeType: 'text/plain',
    buffer: Buffer.from('[Events]\nFormat: Start, End, Text\nDialogue: 0:00:00.00,0:00:02.00,本地'),
  })
  await cue('本地')
  await select.selectOption('')
  await page.waitForFunction(
    () => document.querySelector('video').textTracks[0].mode === 'disabled',
  )
  await page.locator('.preview-heading h2').click()
  assert(await select.isHidden())
  assert.equal(await rate.inputValue(), '1.5')
  // A speed selected in the browser's native player may fall outside the presets.
  await video.evaluate((el) => {
    el.playbackRate = 0.25
  })
  await page.waitForFunction(() => document.querySelector('.playback-rate').value === '0.25')
  assert.equal(await toggle.getAttribute('aria-expanded'), 'false')
})

test('visual previews ignore saved hex defaults and keep playback tools compact on phones', async (t) => {
  const page = await open(t)
  await page.evaluate(() => {
    localStorage.setItem(
      'view.explorer.v1',
      JSON.stringify({
        viewer: { openAs: { image: 'hex', video: 'hex', text: 'hex' }, subtitles: false },
      }),
    )
  })
  await page.setViewportSize({ width: 320, height: 640 })
  await page.reload()
  await page
    .getByRole('main')
    .getByRole('button', { name: /媒体样本/ })
    .click()
  await page.getByRole('button', { name: /first\.png/ }).click()
  const preview = page.locator('.inspector')
  await preview.locator('.image-frame img').waitFor()
  assert.equal(await preview.locator('.view-controls').count(), 0)
  await button(preview, '关闭预览栏').click()
  await button(page, '展开 album').click()
  await page.getByRole('button', { name: /clip\.webm/ }).click()
  const toggle = button(preview, '字幕')
  await toggle.waitFor()
  assert.equal(await preview.locator('.view-controls').count(), 0)
  const video = preview.locator('video')
  const before = await video.boundingBox()
  const info = preview.locator('.preview-heading small').filter({ hasText: /48 × 32.*00:03/ })
  await info.waitFor()
  assert(
    await info.evaluate(
      (node) => node.clientHeight <= Math.ceil(parseFloat(getComputedStyle(node).lineHeight)),
    ),
  )
  const rate = preview.getByRole('combobox', { name: '播放倍速' })
  await rate.selectOption('1.75')
  assert(await preview.getByText('倍速', { exact: true }).isVisible())
  assert.equal((await rate.boundingBox()).y, (await toggle.boundingBox()).y)
  assert.equal((await rate.boundingBox()).y, (await button(preview, '下一个').boundingBox()).y)
  await toggle.click()
  assert.equal(await preview.getByRole('combobox', { name: '字幕', exact: true }).inputValue(), '')
  assert.deepEqual(await video.boundingBox(), before)
  assert(await preview.evaluate((el) => el.scrollWidth <= el.clientWidth))
  const panel = await preview.locator('.caption-tools').boundingBox()
  assert(panel.x >= 0 && panel.x + panel.width <= 320)
  await page.keyboard.press('Escape')
  assert(await video.isVisible())
  assert.equal(await toggle.getAttribute('aria-expanded'), 'false')
  await page.setViewportSize({ width: 268, height: 640 })
  assert.equal((await rate.boundingBox()).y, (await button(preview, '下一个').boundingBox()).y)
  assert.deepEqual(
    await page.evaluate(() => JSON.parse(localStorage.getItem('view.explorer.v1')).viewer.openAs),
    { text: 'hex' },
  )
})

test('a narrow feed can jump beyond the mounted slides and navigate back with the keyboard', async (t) => {
  const page = await open(t, async (folder) => {
    for (let i = 0; i < 15; i++) {
      await copyFile(
        fixturePath('sample.png'),
        join(folder, i + '.png'),
      )
    }
  })
  await page.setViewportSize({ width: 350, height: 720 })
  await button(page, '媒体流').click()
  const feed = page.getByRole('dialog', { name: '媒体流' })
  await button(feed, '图片 17').waitFor()
  await button(feed, '播放列表').click()
  await feed.getByRole('button', { name: /^14\.png/ }).click()
  await feed.getByRole('img', { name: '14.png' }).waitFor()
  await page.keyboard.press('ArrowUp')
  await feed.getByRole('img', { name: '13.png' }).waitFor()
  assert(await feed.evaluate((node) => node.scrollWidth <= node.clientWidth))
  assert((await feed.locator('.feed-slide').count()) <= 5)
  await page.waitForFunction(() => {
    const rail = document.querySelector('.feed-rail')
    const active = rail.querySelector('.feed-slide[aria-hidden=false]')
    return Math.abs(rail.getBoundingClientRect().top - active.getBoundingClientRect().top) <= 1
  })
})

test('audio displays synchronized LRC lyrics and clears them when switched off', async (t) => {
  const page = await open(t, async (folder) => {
    await writeFile(join(folder, 'song.wav'), silentWav())
    await copyFile(fixturePath('sample.png'), join(folder, 'FoLDer.png'))
    await writeFile(join(folder, 'song.lrc'), '[00:00]第一行\n[00:01]第二行')
  })
  await page.getByRole('button', { name: /song\.wav/ }).click()
  await page.locator('audio').evaluate((audio) => audio.pause())
  await page.locator('.album-sleeve img[src$="/FoLDer.png"]').waitFor()
  await page.getByText('第一行').waitFor()
  await page.locator('audio').evaluate((audio) => {
    audio.currentTime = 1.25
  })
  await page.getByText('第二行').waitFor()
  await page.getByRole('combobox', { name: '播放倍速' }).selectOption('0.75')
  await button(page, '歌词').click()
  await page.getByRole('combobox', { name: '歌词', exact: true }).selectOption('')
  await page.getByText('第二行').waitFor({ state: 'hidden' })
  assert.equal(await page.locator('audio').evaluate((el) => el.playbackRate), 0.75)
})

test('video resumes from the stored time and reaching the end clears progress', async (t) => {
  const page = await open(t)
  await button(page, '展开 album').click()
  const clip = page.locator('button.entry-row').filter({ hasText: 'clip.webm' })
  await clip.click()
  await page.waitForFunction(() => document.querySelector('video')?.readyState >= 2)
  await page.locator('video').evaluate((el) => {
    el.pause()
    el.currentTime = 1.2
  })
  await page.waitForFunction(() =>
    JSON.parse(localStorage.getItem('view.reading.v1') ?? '[]').some(
      (r) => Math.abs(r.value - 1.2) < 0.05,
    ),
  )
  await page.reload()
  await button(page, '浏览历史').click()
  await page.locator('.location-open').filter({ hasText: 'clip.webm' }).click()
  await page.waitForFunction(
    () => Math.abs(document.querySelector('video')?.currentTime - 1.2) < 0.05,
  )
  await page.locator('video').evaluate(async (el) => {
    el.muted = true
    el.currentTime = el.duration - 0.2
    await el.play()
  })
  await page.waitForFunction(
    () =>
      document.querySelector('video')?.ended &&
      !JSON.parse(localStorage.getItem('view.reading.v1')).length,
  )
})
