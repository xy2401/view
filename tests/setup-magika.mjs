import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fixturePath } from './paths.mjs'

const root = resolve(import.meta.dirname, '..')
const modulePath = 'tests/magika'
const directory = join(root, modulePath)
const git = (...args) => execFileSync('git', args, {
  cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'], windowsHide: true,
}).trim()
const magika = (...args) => git('-C', modulePath, ...args)
const index = git('ls-files', '--stage', '--', modulePath)
const revision = /^160000 ([0-9a-f]+) 0\t/.exec(index)?.[1]
if (!revision) throw new Error('找不到 Magika 子模块版本，请在 View 的 Git 工作区运行。')

// A regular submodule clone would check out the models before sparsity is set.
let fresh = false
if (!existsSync(join(directory, '.git'))) {
  git('submodule', 'init', '--', modulePath)
  const storage = resolve(root, git('rev-parse', '--git-path', 'modules/' + modulePath))
  if (existsSync(storage)) {
    // Reconnect a previously deinitialized submodule.
    git('submodule', 'update', '--checkout', '--depth=1', '--', modulePath)
  } else {
    const remote = git('config', '--get', 'submodule.' + modulePath + '.url')
    git('clone', '--no-checkout', '--filter=blob:none', '--depth=1', '--no-tags', '--', remote, modulePath)
    git('submodule', 'absorbgitdirs', '--', modulePath)
    fresh = true
  }
}

if (!fresh && magika('status', '--porcelain', '--untracked-files=no'))
  throw new Error('Magika 子模块中有本地修改，已保留这些文件。')
magika('config', 'core.autocrlf', 'false')
magika('sparse-checkout', 'set', '--no-cone', '/tests_data/', '/LICENSE')
const current = magika('rev-parse', 'HEAD')
if (current !== revision)
  magika('fetch', '--no-tags', '--depth=1', '--filter=blob:none', 'origin', revision)
if (fresh || current !== revision) magika('checkout', '--detach', revision)

// Keep the small, flat preview album stable without vendoring the binaries.
const basic = join(directory, 'tests_data', 'basic')
for (const ext of ['png', 'pdf', 'docx', 'pptx', 'xlsx', 'epub', 'psd']) {
  const source = join(basic, ext, ext === 'psd' ? 'MagikaTest.psd' : 'magika_test.' + ext)
  const sample = fixturePath('sample.' + ext)
  const bytes = readFileSync(source)
  if (!existsSync(sample) || !readFileSync(sample).equals(bytes)) writeFileSync(sample, bytes)
}
console.log('Magika ' + revision.slice(0, 12) + ' · tests/magika/tests_data · 7 个常用预览样本已就绪')
