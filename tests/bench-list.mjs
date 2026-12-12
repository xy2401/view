// 从 View 仓库根目录运行。先执行 pnpm build。
// 使用项目自带的 Playwright 和共享服务。只监听回环地址，目录内容完全在内存中生成。
import { randomUUID } from 'node:crypto'
import { access } from 'node:fs/promises'
import { resolve } from 'node:path'
import { chromium } from 'playwright'
import { startSharing } from '../apps/desktop/src/sharing/server.mjs'
const webRoot = resolve('apps/web/dist')
await access(resolve(webRoot, 'index.html'))

function setup(length) {
  localStorage.setItem('view.explorer.v1', JSON.stringify({ preview: false, layout: 'list' }))
  const root = { name: 'Documents', url: 'view-file://test/', localPath: 'D:/Documents' }
  const entries = Array.from({ length }, (_, i) => {
    const name = 'IMG_' + i + '.jpg'
    return {
      name,
      directory: false,
      url: root.url + name,
      thumbnailUrl: root.url + name + '?thumbnail=1',
      size: 2345678,
      modified: '2026-01-01T00:00:00.000Z',
    }
  })
  window.viewDesktop = {
    state: async () => ({ favorites: [root], shares: [], server: null }),
    takeOpenTarget: async () => null,
    onOpenTarget: () => () => {},
    list: async () => {
      window.listStart = performance.now()
      return entries
    },
  }
}

async function measure() {
  const afterFrames = () =>
    new Promise((done) =>
      requestAnimationFrame(() => requestAnimationFrame(() => done(performance.now()))),
    )
  const ready = new Promise((done, fail) => {
    const observer = new MutationObserver(() => {
      if (!document.querySelector('.entry-list button[data-entry-url]')) return
      observer.disconnect()
      clearTimeout(timer)
      done(performance.now())
    })
    const timer = setTimeout(() => {
      observer.disconnect()
      fail(new Error('列表在 30 秒内没有挂载，请检查构建产物及列表选择器。'))
    }, 30000)
    observer.observe(document.body, { childList: true, subtree: true })
  })
  document.querySelector('.location-open').click()
  const readyAt = await ready
  const shownAt = await afterFrames()
  const list = document.querySelector('.entry-list')
  const mounted = list.querySelectorAll('button[data-entry-url]').length
  const elements = list.querySelectorAll('*').length
  const selections = []
  for (const i of [2, 3, 4]) {
    await afterFrames()
    const row = list.querySelector('[data-entry-url="view-file://test/IMG_' + i + '.jpg"]')
    if (!row) throw new Error('文件行没有出现在列表中。')
    const start = performance.now()
    row.click()
    const end = await afterFrames()
    if (
      !list.querySelector(
        '[data-entry-url="view-file://test/IMG_' + i + '.jpg"][aria-pressed=true]',
      )
    )
      throw new Error('第二帧时选中项还未更新。')
    selections.push(Math.round(end - start))
  }
  return {
    mounted,
    elements,
    domMs: Math.round(readyAt - window.listStart),
    showMs: Math.round(shownAt - window.listStart),
    selections,
  }
}

function median(numbers) {
  const sorted = [...numbers].sort((a, b) => a - b)
  return sorted[Math.floor(sorted.length / 2)]
}

const server = await startSharing({
  host: '127.0.0.1',
  webRoot,
  getShares: () => [],
  accessKey: randomUUID(),
})
let browser
try {
  browser = await chromium.launch({ executablePath: process.env.VIEW_CHROMIUM_PATH })
  console.log('Chromium', browser.version(), '· Node', process.version, '· 1280 × 800')
  const summary = []
  for (const records of [100, 1000, 5000, 10000]) {
    const runs = []
    for (let pass = 1; pass <= 3; pass++) {
      const page = await browser.newPage({ viewport: { width: 1280, height: 800 } })
      try {
        await page.addInitScript(setup, records)
        await page.goto('http://127.0.0.1:' + server.port)
        await page.locator('.location-open').waitFor()
        const row = await page.evaluate(measure)
        runs.push(row)
        console.log(JSON.stringify({ records, pass, ...row }))
      } finally {
        await page.close()
      }
    }
    summary.push({
      records,
      mounted: median(runs.map((r) => r.mounted)),
      elements: median(runs.map((r) => r.elements)),
      domMs: median(runs.map((r) => r.domMs)),
      showMs: median(runs.map((r) => r.showMs)),
      selectMs: median(runs.flatMap((r) => r.selections)),
    })
  }
  console.table(summary)
  console.log('showMs 与 selectMs 使用两次 requestAnimationFrame 近似衡量，含浏览器帧间隔。')
} finally {
  try {
    await browser?.close()
  } finally {
    await server.stop()
  }
}
