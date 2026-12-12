import type { Place, Entry } from './types'
import { boundedFile, MiB } from './boundedFile'
import { database, result, committed } from './database'
import { isSafeDavPath } from './remote'

type CatalogNode = {
  type: 'directory' | 'file' | 'reference' | 'package'
  path: string
  name: string
  resource?: { url: string }
  targetPath?: string
  format?: string
  entryUrl?: string
}
type Site = { title: string; folders: Map<string, Entry[]> }
type RecordData = Record<string, unknown>
const string = (value: unknown) => (typeof value === 'string' ? value.trim() : '')
const record = (item: unknown): RecordData =>
  item && typeof item === 'object' && !Array.isArray(item) ? (item as RecordData) : {}
const sites = new Map<string, Promise<Site>>()

function http(raw: string, base?: string) {
  const url = new URL(raw, base)
  if (
    !/^https?:$/.test(url.protocol) ||
    url.username ||
    url.password ||
    !isSafeDavPath(url.pathname)
  )
    throw new Error('书架地址必须为不含用户名或密码的 HTTP 或 HTTPS 地址。')
  return url
}
export function siteAddress(raw: string) {
  if (!/^https?:\/\//i.test(raw)) return
  const source = new URL(raw)
  if (source.hostname === 'libr.2401.xyz' && source.pathname === '/')
    source.pathname = '/subject_top.json'
  if (!/\/(site|subject_top)\.json$/i.test(source.pathname)) return
  if (source.search || source.hash) throw new Error('请使用不含访问密钥的公开书架地址。')
  return http(source.href).href
}

function libr(data: RecordData, source: string) {
  if (
    data.schema_version !== 2 ||
    !Array.isArray(data.books) ||
    !Array.isArray(data.subjects) ||
    data.books.length > 10000
  )
    throw new Error('不支持的 libr 目录版本。')
  const base = new URL('/', source)
  const title = 'libr · 电子书架'
  const nodes: CatalogNode[] = [
    { type: 'directory', path: '/', name: title },
    { type: 'directory', path: '/books', name: '全部书籍' },
    { type: 'directory', path: '/subjects', name: '分类' },
  ]
  const valid = /^[a-z0-9][a-z0-9._-]*$/i
  const subjects = new Set<string>()
  const books = new Set<string>()
  for (const value of data.subjects) {
    const subject = record(value)
    const slug = string(subject.slug)
    if (!valid.test(slug) || subjects.has(slug)) continue
    subjects.add(slug)
    nodes.push({
      type: 'directory',
      path: '/subjects/' + slug,
      name: string(subject.name_zh) || string(subject.name) || slug,
    })
  }
  for (const value of data.books) {
    const book = record(value)
    const id = string(book.repo_name)
    const folder = string(book.asset_path).replace(/^\.\//, '').replace(/\/+$/, '')
    if (
      !valid.test(id) ||
      !folder ||
      !isSafeDavPath(folder) ||
      /[:\\?#]|^\//.test(folder) ||
      books.has(id)
    )
      continue
    books.add(id)
    const entryUrl = new URL(folder + '/content.opf', base).href
    const name = [string(book.title) || id, string(book.author)].filter(Boolean).join(' — ')
    const path = '/books/' + id
    nodes.push({ type: 'package', format: 'epub-directory', path, name, entryUrl })
    const links = Array.isArray(book.subjects) ? book.subjects : []
    const slugs = new Set(links.map((link) => string(link) || string(record(link).slug)))
    for (const slug of slugs)
      if (subjects.has(slug)) {
        if (nodes.length >= 50000) throw new Error('书架条目过多。')
        nodes.push({
          type: 'reference',
          path: '/subjects/' + slug + '/' + id,
          name,
          targetPath: path,
        })
      }
  }
  return {
    schemaVersion: 1,
    name: title,
    baseUrl: base.href,
    rootPath: '/',
    readOnly: true,
    nodes,
    allowedOrigins: [base.origin],
  }
}

function normalize(data: unknown, source: string): Site {
  const input = record(data)
  const json = source.endsWith('/subject_top.json') ? libr(input, source) : input
  if (
    json.schemaVersion !== 1 ||
    json.readOnly !== true ||
    json.rootPath !== '/' ||
    !Array.isArray(json.nodes) ||
    json.nodes.length > 50000 ||
    !Array.isArray(json.allowedOrigins)
  )
    throw new Error('不是有效的 site.json v1 只读目录。')
  const origins = new Set(json.allowedOrigins.map((origin) => http(string(origin)).origin))
  const base = http(string(json.baseUrl) || './', source)
  const nodes = new Map<string, CatalogNode>()
  const folders = new Map<string, Entry[]>()
  const dir = (path: string) => (path === '/' ? source : source + '#' + encodeURIComponent(path))
  for (const node of json.nodes as CatalogNode[]) {
    if (
      !node ||
      typeof node.path !== 'string' ||
      !string(node.name) ||
      nodes.has(node.path) ||
      !['reference', 'directory', 'package', 'file'].includes(node.type)
    )
      throw new Error('书架节点重复或无效。')
    const parts = node.path.slice(1).split('/')
    if (
      !node.path.startsWith('/') ||
      parts.length > 64 ||
      (node.path !== '/' && parts.some((p) => !p)) ||
      !isSafeDavPath(node.path)
    )
      throw new Error('书架路径无效。')
    nodes.set(node.path, node)
    if (node.type === 'directory') folders.set(dir(node.path), [])
  }
  if (!folders.has(source)) throw new Error('书架缺少根目录。')
  for (const item of nodes.values()) {
    if (item.path === '/') continue
    const list = folders.get(dir(item.path.slice(0, item.path.lastIndexOf('/')) || '/'))
    if (!list) throw new Error('书架缺少父目录。')
    let node = item
    const seen = new Set<string>()
    while (node.type === 'reference') {
      const target = nodes.get(node.targetPath ?? '')
      if (!target || seen.has(node.path) || seen.size > 64) throw new Error('书架引用无效或循环。')
      seen.add(node.path)
      node = target
    }
    const name = item.name
    if (node.type === 'directory') {
      if (node !== item && (node.path === '/' || item.path.startsWith(node.path + '/')))
        throw new Error('书架目录不能引用父目录。')
      list.push({ name, directory: true, url: dir(node.path) })
      continue
    }
    const raw = string(node.type === 'package' ? node.entryUrl : node.resource?.url)
    if (!raw) throw new Error('书架缺少资源地址。')
    const url = http(raw, base.href)
    if (!origins.has(url.origin)) throw new Error('书架资源不在 allowedOrigins 内。')
    const unpacked = node.type === 'package' && node.format === 'epub-directory'
    const extension = url.pathname
      .split('/')
      .at(-1)
      ?.match(/\.[a-z0-9]{1,8}$/i)?.[0]
    const display =
      !unpacked && extension && !name.toLowerCase().endsWith(extension.toLowerCase())
        ? name + extension
        : name
    list.push({
      name: display,
      url: url.href,
      directory: false,
      isolated: true,
      bookRoot: unpacked ? new URL('.', url).href : undefined,
    })
  }
  // A pair of cross-folder references can form a cycle without referencing an ancestor directly.
  const done = new Set<string>()
  function walk(id: string, trail: Set<string>) {
    if (done.has(id)) return
    if (trail.has(id) || trail.size > 64) throw new Error('书架目录循环或过深。')
    trail.add(id)
    for (const child of folders.get(id) ?? []) if (child.directory) walk(child.url, trail)
    trail.delete(id)
    done.add(id)
  }
  walk(source, new Set())
  return { folders, title: string(json.name) || base.hostname }
}

async function load(source: string) {
  let cached: string | undefined
  try {
    cached = await result((await database()).transaction('sites').objectStore('sites').get(source))
  } catch {
    /* Cache is optional. */
  }
  async function update() {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), 15000)
    try {
      const file = await boundedFile(
        { name: 'site.json', url: source, directory: false, isolated: true },
        controller.signal,
        10 * MiB,
      )
      const raw = await file.text()
      if (raw === cached && saved) return saved
      const next = normalize(JSON.parse(raw), source)
      try {
        const tx = (await database()).transaction('sites', 'readwrite')
        tx.objectStore('sites').put(raw, source)
        await committed(tx)
      } catch {
        /* Current session only. */
      }
      return next
    } finally {
      clearTimeout(timer)
    }
  }
  let saved: Site | undefined
  if (cached) {
    try {
      saved = normalize(JSON.parse(cached), source)
    } catch {
      /* Ignore a damaged entry. */
    }
  }
  if (!saved) return update()
  void update()
    .then((next) => {
      if (sites.has(source) && next !== saved) sites.set(source, Promise.resolve(next))
    })
    .catch(() => {})
  return saved
}

function getSite(url: string) {
  let site = sites.get(url)
  if (!site) {
    site = load(url)
    sites.set(url, site)
    site.catch(() => sites.delete(url))
  }
  return site
}
export async function sitePlace(url: string): Promise<Place> {
  return { url, name: (await getSite(url)).title, kind: 'site' }
}
export function forgetSite(url: string, clear = false) {
  sites.delete(url)
  if (clear)
    void database()
      .then((db) => db.transaction('sites', 'readwrite').objectStore('sites').delete(url))
      .catch(() => {})
}

export async function listSite(place: Place, url: string, signal?: AbortSignal) {
  const site = await getSite(place.url)
  signal?.throwIfAborted()
  const entries = site.folders.get(url)
  if (!entries) throw new Error('该书架目录不存在。')
  return [...entries]
}

export async function packageFolder(place: Place, book: Entry) {
  const site = await getSite(place.url)
  const root = place.url + '#opf=' + encodeURIComponent(book.url) + '/'
  const base = { name: book.name, url: root, directory: true }
  if (site.folders.has(root)) return base
  const controller = new AbortController()
  const { openBook, resource } = await import('../viewers/book')
  const file = await boundedFile(book, controller.signal, 6 * MiB)
  const data = await openBook(book, file, controller.signal)
  site.folders.set(root, [])
  for (const path of data.files) {
    let parent = root
    const parts = path.split('/')
    for (const name of parts.slice(0, -1)) {
      const url = parent + encodeURIComponent(name) + '/'
      if (!site.folders.has(url)) {
        site.folders.set(url, [])
        site.folders.get(parent)!.push({ name, url, directory: true })
      }
      parent = url
    }
    site.folders
      .get(parent)!
      .push({
        name: parts.at(-1)!,
        url: resource(book.bookRoot!, path),
        directory: false,
        isolated: true,
      })
  }
  data.close()
  return base
}
