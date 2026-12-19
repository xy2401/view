import { useEffect, useRef, useState } from 'react'
import { CloudCheck, CloudDownload, X } from 'lucide-react'
import { database, result, committed } from '../sources/database'
import { boundedFile, MiB } from '../sources/boundedFile'
import { forgetBrowser, mountFiles } from '../sources/browserFiles'
import type { Entry, Place } from '../sources'
import type { FavoriteRow } from './Favorites'
import { readableSize } from './Files'
import { prepareWorker } from '../sources/davSession'
import { appIcons } from '../settings/appIcons'

type Saved = { id: string; name: string; size: number; time: number; fileId?: string }

function identity(entry: Entry) {
  const url = new URL(entry.sourceUrl ?? entry.url)
  return entry.fileId || JSON.stringify([url.origin, url.pathname, entry.name])
}

async function cacheApplication() {
  if (!window.isSecureContext || !('caches' in window) || !navigator.serviceWorker) return
  await prepareWorker()
  const root = new URL('./', document.baseURI)
  const response = await fetch(new URL('offline-assets.json', root))
  if (!response.ok) return
  const assets = (await response.json()) as string[]
  if (!Array.isArray(assets) || !assets.every((name) => /^assets\/[\w.\-]+$/.test(name))) return
  const cache = await caches.open('view-app:' + root.href)
  const model = ['config.min.json', 'model.json', 'group1-shard1of1.bin'].map(
    (name) => 'models/standard_v3_3/' + name,
  )
  const icons = Object.values(appIcons).map(({ src }) => src)
  const urls = [...assets, ...model, ...icons, 'index.html', 'view-runtime.json'].map(
    (name) => new URL(name, root).href,
  )
  const previous = new Set((await cache.keys()).map((request) => request.url))
  const missing = urls.filter(
    (url) =>
      !previous.has(url) ||
      url === root.href + 'index.html' ||
      url === root.href + 'view-runtime.json',
  )
  await cache.addAll(missing.map((url) => new Request(url, { cache: 'reload' })))
  for (const old of await cache.keys()) if (!urls.includes(old.url)) await cache.delete(old)
}

export function useOffline(
  mode: string | null,
  open: (place: Place, entry?: Entry) => void,
  fail: (error: string) => void,
) {
  const mounted = useRef(new Map<string, ReturnType<typeof mountFiles>>())
  const [items, setItems] = useState<Saved[]>([])
  const [busy, setBusy] = useState('')
  const current = useRef<AbortController | null>(null)
  useEffect(() => {
    let active = true
    void database()
      .then((db) => result(db.transaction('index').objectStore('index').getAll()))
      .then((rows) => {
        if (active) setItems(rows.sort((a, b) => b.time - a.time))
      })
      .catch(() => {})
    return () => {
      active = false
      current.current?.abort()
    }
  }, [])
  async function save(entry: Entry) {
    const id = identity(entry)
    if (busy === id) return current.current?.abort()
    if (busy || items.some((i) => i.id === id)) return
    const controller = new AbortController()
    current.current = controller
    setBusy(id)
    try {
      const file = entry.bookRoot
        ? await (await import('../viewers/saveBook')).saveBook(entry, controller.signal)
        : await boundedFile(entry, controller.signal, 256 * MiB)
      const db = await database()
      controller.signal.throwIfAborted()
      const row = { id, name: file.name, size: file.size, time: Date.now(), fileId: entry.fileId }
      const write = db.transaction(['files', 'index'], 'readwrite')
      write.objectStore('index').put(row, id)
      write.objectStore('files').put(file, id)
      await committed(write)
      if (mode === 'static')
        await cacheApplication().catch(() => fail('文件已保存，应用离线启动资源未能缓存。'))
      setItems((old) => [row, ...old.filter((i) => i.id !== id)])
    } catch (err) {
      if (!controller.signal.aborted)
        fail(err instanceof Error ? err.message : '当前环境无法保存离线副本。')
    } finally {
      setBusy('')
      current.current = null
    }
  }
  async function remove(id: string) {
    const write = (await database()).transaction(['files', 'index'], 'readwrite')
    write.objectStore('index').delete(id)
    write.objectStore('files').delete(id)
    await committed(write)
    const prior = mounted.current.get(id)
    if (prior) {
      forgetBrowser(prior.root)
      mounted.current.delete(id)
    }
    setItems((old) => old.filter((i) => i.id !== id))
  }
  async function view(row: Saved) {
    const prior = mounted.current.get(row.id)
    if (prior) return open(prior.root, prior.target)
    const file: File = await result(
      (await database()).transaction('files').objectStore('files').get(row.id),
    )
    if (!file) throw new Error('找不到离线文件')
    const { root, target } = mountFiles([{ file, path: row.name }], row.fileId || row.id)
    mounted.current.set(row.id, { root, target })
    open(root, target)
  }
  const rows: FavoriteRow[] = items.map((row) => ({
    id: 'offline:' + row.id,
    directory: false,
    name: row.name,
    offline: true,
    path: '离线副本 · ' + readableSize(row.size) + ' · ' + new Date(row.time).toLocaleDateString(),
    open: () => void view(row).catch(() => fail('无法打开离线副本。')),
    remove: () => void remove(row.id).catch(() => fail('无法移除离线副本。')),
  }))
  function button(entry: Entry) {
    if (entry.directory) return null
    const id = identity(entry)
    const saved = items.some((i) => i.id === id)
    const saving = id === busy
    const title = saved ? '已保存到离线收藏' : saving ? '取消离线保存' : '保存到离线收藏'
    return (
      <button
        className="icon-btn"
        aria-label={title}
        title={title}
        disabled={saved || (!!busy && !saving)}
        onClick={() => void save(entry)}
      >
        {saved ? <CloudCheck /> : saving ? <X /> : <CloudDownload />}
      </button>
    )
  }
  return {
    rows,
    button,
    save,
    saved: (entry: Entry) => items.some((i) => i.id === identity(entry)),
  }
}
