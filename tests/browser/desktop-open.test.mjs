import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright'
import { startSharing } from '../../apps/desktop/src/sharing/server.mjs'

test('a native file opens independently of its delayed or unreadable parent directory', async (t) => {
  const server = await startSharing({
    host: '127.0.0.1',
    webRoot: fileURLToPath(new URL('../../apps/web/dist/', import.meta.url)),
    getShares: () => [],
    accessKey: randomUUID(),
  })
  t.after(() => server.stop())
  const browser = await chromium.launch({ executablePath: process.env.VIEW_CHROMIUM_PATH })
  t.after(() => browser.close())
  const page = await browser.newPage()
  await page.route('**/native-file/note.txt', (route) =>
    route.fulfill({
      contentType: 'text/plain',
      body: 'A readable document.',
    }),
  )
  await page.addInitScript(() => {
    const folder = { name: 'Documents', url: 'view-file://test/', localPath: 'D:\\Documents' }
    const file = { name: 'note.txt', url: location.origin + '/native-file/note.txt', directory: false }
    const initial = [{ folder, file }]
    window.viewDesktop = {
      state: async () => ({ favorites: [], shares: [], server: null }),
      takeOpenTarget: async () => initial.shift() ?? null,
      onOpenTarget: () => () => {},
      openFile: async () => ({ folder, file }),
      openFolder: async () => {
        window.pickerOpened = true
        return null
      },
      openFolderAddress: async (path) => {
        window.submittedPath = path
        if (path === 'd:/documents/June #1') {
          return { name: 'June #1', url: 'view-file://test/June%20%231/', localPath: path }
        }
        return { name: 'Documents-old', url: 'view-file://another/', localPath: path }
      },
      list: (url) =>
        new Promise((resolve, reject) => {
          window.listedUrl = url
          window.finishListing = (allowed) => {
            delete window.finishListing
            if (allowed) resolve([file])
            else reject(new Error('Directory listing denied'))
          }
        }),
    }
  })
  await page.goto('http://127.0.0.1:' + server.port)
  const inline = page.getByRole('region', { name: '预览 note.txt' })
  const viewer = page.getByRole('dialog', { name: '预览 note.txt' })
  const contents = inline.getByText('A readable document.')
  await contents.waitFor()
  await inline.getByRole('button', { name: '放大预览' }).click()
  await viewer.waitFor()
  await page.keyboard.press('Escape')
  await viewer.waitFor({ state: 'hidden' })

  // The list can finish after returning from the enlarged preview.
  await page.evaluate(() => window.finishListing(true))
  await page.waitForFunction(() => document.activeElement?.matches('button.entry-row.selected'))
  assert.equal(await viewer.count(), 0)
  assert.match(await page.locator('button.entry-row.selected').textContent(), /note\.txt/)

  await page.getByRole('button', { name: '预览栏', exact: true }).click()
  await inline.waitFor({ state: 'hidden' })
  await page.getByRole('button', { name: '打开文件', exact: true }).click()
  await contents.waitFor()
  await page.evaluate(() => window.finishListing(false))
  await page.locator('.empty-state').getByText('Directory listing denied').waitFor()
  assert(await contents.isVisible())
  await page.getByRole('heading', { name: '无法读取目录' }).waitFor()

  // Reuse the open root, but resolve an unrelated path directly on the desktop.
  const address = page.getByLabel('地址栏')
  assert.equal(await address.inputValue(), 'D:\\Documents')
  await address.fill('d:/documents/June #1')
  await address.press('Enter')
  await page.waitForFunction(() => window.listedUrl === 'view-file://test/June%20%231/')
  assert.equal(await address.inputValue(), 'D:\\Documents\\June #1')
  await page.evaluate(() => window.finishListing(true))
  await address.fill('D:\\Documents-old')
  await address.press('Enter')
  await page.waitForFunction(() => window.listedUrl === 'view-file://another/')
  assert.equal(await page.evaluate(() => window.submittedPath), 'D:\\Documents-old')
  assert.equal(await address.inputValue(), 'D:\\Documents-old')
  assert.equal(await page.evaluate(() => window.pickerOpened), undefined)
  await page.evaluate(() => window.finishListing(true))
  await page.getByRole('button', { name: '打开文件夹', exact: true }).click()
  assert(await page.evaluate(() => window.pickerOpened))
})
