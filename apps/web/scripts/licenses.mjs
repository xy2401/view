import { existsSync, readFileSync, readdirSync, realpathSync } from 'node:fs'
import { dirname, join } from 'node:path'

const read = (file) => readFileSync(file, 'utf8')
const manifest = (dir) => JSON.parse(read(join(dir, 'package.json')))

const purposes = {
  '@webtoon/psd': 'Photoshop 图层预览',
  '@zip.js/zip.js': 'ZIP、CBZ 目录与解压',
  '7z-wasm': '独立网页和无原生组件时按需读取 RAR、CBR、7Z',
  'docx-preview': 'Word 文档预览',
  dompurify: 'HTML 内容清理',
  electron: '桌面应用运行环境',
  exifr: '照片 EXIF 信息',
  'highlight.js': '代码高亮',
  'hls.js': 'HLS 视频流播放',
  'libheif-js': 'HEIC、HEIF 照片缩略图',
  'lucide-react': '界面图标',
  magika: '文件格式识别',
  marked: 'Markdown 排版',
  'music-metadata': '音视频标签与封面',
  'pdfjs-dist': 'PDF 阅读',
  'pptx-preview': 'PowerPoint 演示文稿预览',
  qrcode: '共享二维码',
  react: '用户界面',
  'react-dom': '界面渲染',
  sharp: '图像处理与缩略图生成',
  xlsx: '电子表格预览',
  '@tensorflow/tfjs': '文件识别模型推理',
}

// Only include plain-text notices. Some packages ship multiple licenses or a
// directory of additional notices alongside the main license.
function notices(dir) {
  const files = []
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const { name } = entry
    if (entry.isDirectory() && /^licenses$/i.test(name)) {
      for (const file of notices(join(dir, name))) files.push({ ...file, name: name + '/' + file.name })
    } else if (
      entry.isFile() &&
      /^(?:licen[cs]es?|copying|copyright(?:notice)?|notices?|unlicense)(?:[-_][\w.-]+)?(?:\.(?:md|markdown|txt|rst))?$/i.test(name)
    ) {
      files.push({ name, text: read(join(dir, name)).trim() })
    }
  }
  return files
}

function packageNotices(dir) {
  const files = notices(dir)
  if (existsSync(join(dir, 'unRarLicense.txt')))
    files.push({ name: 'unRarLicense.txt', text: read(join(dir, 'unRarLicense.txt')).trim() })
  if (existsSync(join(dir, 'libheif-wasm/LICENSE')))
    files.push({ name: 'libheif-wasm/LICENSE', text: read(join(dir, 'libheif-wasm/LICENSE')).trim() })
  // Some packages, e.g. isarray, include their license only in the README.
  if (!files.length) {
    const name = readdirSync(dir).find((n) => /^readme\.md$/i.test(n))
    const heading = /(?:^|\n)(?:#+ )?licen[cs]e(?: \(MIT\))?\r?\n[\s\S]*?(?=\n#|$)/i
    const text = name && read(join(dir, name)).match(heading)?.[0]
    if (text?.includes('Permission is hereby granted')) files.push({ name, text: text.trim() })
  }
  return files
}

// Follow the installed dependency graph, including pnpm links and packages
// whose exports do not expose package.json. Never scan unrelated node_modules.
function installed(root, parent, name) {
  for (let dir = parent; ; dir = dirname(dir)) {
    const candidate = join(dir, 'node_modules', name)
    if (existsSync(join(candidate, 'package.json'))) return realpathSync(candidate)
    if (dir === root || dirname(dir) === dir) return
  }
}

export function licenseCatalog(root) {
  root = realpathSync(root)
  const web = join(root, 'apps/web')
  const desktop = join(root, 'apps/desktop')
  const frontend = manifest(web)
  const packages = new Map()
  const visited = new Set()

  function visit(parent, name, target, requiredBy, optional = false) {
    const dir = installed(root, parent, name)
    if (!dir) {
      if (optional) return
      throw new Error('Missing dependency for license catalog: ' + name)
    }
    const pkg = manifest(dir)
    const id = pkg.name + '@' + pkg.version
    if (!packages.has(id)) {
      packages.set(id, {
        name: pkg.name,
        version: pkg.version,
        license: pkg.license?.type ?? pkg.license ?? '',
        files: packageNotices(dir),
        purpose: purposes[pkg.name],
        kind: 'indirect',
        targets: [],
        requiredBy: [],
      })
    }
    const item = packages.get(id)
    if (!requiredBy) item.kind = 'direct'
    else if (!item.requiredBy.includes(requiredBy)) item.requiredBy.push(requiredBy)
    if (!item.targets.includes(target)) item.targets.push(target)
    // Electron itself ships with View. Its npm installation helpers do not.
    if (name === 'electron' || visited.has(target + dir)) return
    visited.add(target + dir)
    dependencies(dir, pkg, target, false)
  }

  function dependencies(dir, pkg, target, direct) {
    for (const name of Object.keys({ ...pkg.dependencies, ...pkg.optionalDependencies })) {
      visit(dir, name, target, direct ? null : pkg.name, Object.hasOwn(pkg.optionalDependencies ?? {}, name))
    }
  }

  dependencies(web, frontend, 'web', true)
  dependencies(desktop, manifest(desktop), 'desktop', true)
  visit(desktop, 'electron', 'desktop', null)

  const model = 'standard_v3_3'
  const seti = read(join(web, 'src/browser/seti.css')).match(/^\/\*!([\s\S]+?)\*\//)[1]
  const resources = [
    ...[
      ['libmpv', '本地音视频播放和画面渲染'],
      ['FFmpeg', '媒体解封装、解码和原生缩略图'],
    ].map(([name, purpose]) => ({
      name, purpose, version: '随平台构建', kind: 'resource', targets: ['desktop'],
      license: '见随包许可',
      files: [{ name: 'NOTICE.md', text: read(join(root, 'native/media/NOTICE.md')) }],
    })),
    {
      name: 'Magika 模型', version: model, kind: 'resource', targets: ['web'], purpose: '本地文件识别模型',
      license: 'Apache-2.0', files: notices(join(web, 'public/models', model)),
    },
    {
      name: 'Seti', version: 'VS Code ' + seti.match(/vscode\/tree\/([^/]+)/)[1], purpose: '文件类型图标',
      kind: 'resource', targets: ['web'], license: 'MIT',
      files: [{ name: 'seti.css', text: seti.replace(/^ \* ?/gm, '').trim() }],
    },
  ]
  const all = [...packages.values()].sort((a, b) => a.name.localeCompare(b.name, 'en'))
  return {
    version: frontend.version,
    project: { license: manifest(root).license || '', files: notices(root) },
    components: [
      ...all.filter((item) => item.kind === 'direct'),
      ...resources,
      ...all.filter((item) => item.kind === 'indirect'),
    ],
  }
}
