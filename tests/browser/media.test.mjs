import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { copyFile, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright'
import { startSharing } from '../../apps/desktop/src/sharing/server.mjs'

const button = (parent, name) => parent.getByRole('button', { name, exact: true })

async function open(t, prepare) {
  const folder = await mkdtemp(join(tmpdir(), 'view-media-'))
  t.after(() => rm(folder, { recursive: true, force: true }))
  await mkdir(join(folder, 'album'))
  await prepare?.(folder)
  for (const name of ['first.png', 'second.png']) {
    await copyFile(
      new URL('./fixtures/magika/magika_test.png', import.meta.url),
      join(folder, name),
    )
  }
  await copyFile(
    new URL('./fixtures/seek.webm', import.meta.url),
    join(folder, 'album', 'clip.webm'),
  )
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
  await button(page.locator('.titlebar'), '预览全屏').click()
  await button(page, '退出预览全屏').waitFor()
  await page.keyboard.press('ArrowRight')
  await page.getByRole('img', { name: 'second.png' }).waitFor()
  await page.keyboard.press('Escape')
  await page.locator('.inspector').waitFor({ state: 'hidden' })
  // The browser removes the fullscreen layout before React unmounts the image.
  await page.locator('.inspector img').waitFor({ state: 'detached' })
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
  await button(feed, '预览全屏').click()
  await page.waitForFunction(() => document.fullscreenElement?.classList.contains('feed'))
  await button(feed, '退出预览全屏').waitFor()
  assert(await feed.locator('.feed-bar').first().isHidden())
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
  await feed.getByLabel('幻灯片间隔').selectOption('1')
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

test('preview subtitles stay inside the real parent, can switch language, load a local file and turn off', async (t) => {
  const page = await open(t)
  await button(page, '展开 album').click()
  await page.getByRole('button', { name: /clip\.webm/ }).click()
  const select = page.getByLabel('字幕', { exact: true })
  const cue = (text) =>
    page.waitForFunction((expected) => {
      const track = document.querySelector('video')?.textTracks[0]
      return track?.mode === 'showing' && track.cues.length === 1 && track.cues[0].text === expected
    }, text)
  await cue('中文字幕')
  assert.equal(await select.locator('option').count(), 3)
  await select.selectOption({ label: 'English · clip.en.vtt' })
  await cue('English')
  const video = page.locator('video')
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
  await page.keyboard.press('f')
  await select.waitFor()
  assert(await video.evaluate((element) => element.paused && element.currentTime === 1))
  await cue('English')
  await page.locator('input[type=file]').setInputFiles({
    name: 'custom.ass',
    mimeType: 'text/plain',
    buffer: Buffer.from('[Events]\nFormat: Start, End, Text\nDialogue: 0:00:00.00,0:00:02.00,本地'),
  })
  await cue('本地')
  await select.selectOption('')
  await page.waitForFunction(
    () => document.querySelector('video').textTracks[0].mode === 'disabled',
  )
})

test('a narrow feed can jump beyond the mounted slides and navigate back with the keyboard', async (t) => {
  const page = await open(t, async (folder) => {
    for (let i = 0; i < 15; i++) {
      await copyFile(
        new URL('./fixtures/magika/magika_test.png', import.meta.url),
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
    await writeFile(join(folder, 'song.wav'), wav)
    await writeFile(join(folder, 'song.lrc'), '[00:00]第一行\n[00:01]第二行')
  })
  await page.getByRole('button', { name: /song\.wav/ }).click()
  await page.getByText('第一行').waitFor()
  await page.locator('audio').evaluate((audio) => {
    audio.currentTime = 1.25
  })
  await page.getByText('第二行').waitFor()
  await page.getByLabel('字幕', { exact: true }).selectOption('')
  await page.getByText('第二行').waitFor({ state: 'hidden' })
})

test('video resumes from the stored time and reaching the end clears progress', async (t) => {
  const page = await open(t)
  await button(page, '展开 album').click()
  const clip = page.locator('button.entry-row').filter({ hasText: 'clip.webm' })
  await clip.click()
  await page.waitForFunction(() => document.querySelector('video')?.readyState >= 2)
  await page.locator('video').evaluate((el) => {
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
