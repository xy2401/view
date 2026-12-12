import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { createAppDirectory, defaultAppDirectory } from './app-directory.mjs'

async function fixture(t) {
  const base = await mkdtemp(path.join(tmpdir(), 'view2401-directory-'))
  t.after(() => rm(base, { recursive: true, force: true }))
  const home = path.join(base, 'view2401')
  const parent = path.join(base, '测试 资料库')
  await mkdir(parent)
  return { base, home, parent, custom: path.join(parent, 'view2401') }
}

test('desktop data uses view2401 by default and respects explicit Electron profiles', () => {
  const app = {
    commandLine: { getSwitchValue: () => '' },
    getPath: () => tmpdir(),
  }
  assert.equal(path.basename(defaultAppDirectory(app)), 'view2401')
  app.commandLine.getSwitchValue = () => tmpdir()
  assert.equal(defaultAppDirectory(app), path.resolve(tmpdir()))
})

test('selecting a parent only creates its view2401 child on save and switches on restart', async (t) => {
  const { home, parent, custom } = await fixture(t)
  const settings = createAppDirectory(home)
  const original = path.join(home, 'locations.json')
  await writeFile(original, '[]')
  await assert.rejects(settings.save(custom), /系统选择器/)
  assert.equal(settings.choose(parent), custom)
  assert.deepEqual(await readdir(parent), [])
  assert.equal(createAppDirectory(home).current, home)
  assert.equal((await settings.save(custom)).next, custom)
  assert.equal(settings.current, home)
  assert.deepEqual(await readdir(parent), ['view2401'])
  assert.deepEqual(await readdir(custom), [])
  const changed = createAppDirectory(home)
  assert.equal(changed.current, custom)
  assert.equal(changed.choose(custom), custom)
  const bookmark = path.join(custom, 'locations.json')
  await writeFile(bookmark, '[1]')
  await changed.save(home)
  assert.equal(createAppDirectory(home).current, home)
  assert.equal(await readFile(original, 'utf8'), '[]')
  assert.equal(await readFile(bookmark, 'utf8'), '[1]')
  await changed.save(custom)
  assert.equal(createAppDirectory(home).current, custom)
})

test('invalid choices and missing disks do not lose the last saved location', async (t) => {
  const { base, home, parent, custom } = await fixture(t)
  const settings = createAppDirectory(home)
  await settings.save(settings.choose(parent))
  const file = path.join(base, 'file')
  await writeFile(file, 'intact')
  await assert.rejects(settings.save(settings.choose(file)), /无法保存/)
  assert.equal(await readFile(file, 'utf8'), 'intact')
  assert.equal(createAppDirectory(home).current, custom)
  const disconnected = path.join(base, 'disconnected')
  await rename(parent, disconnected)
  const fallback = createAppDirectory(home)
  assert.equal(fallback.current, home)
  assert.equal(fallback.state().next, custom)
  assert.match(fallback.state().warning, /默认目录/)
  await rename(disconnected, parent)
  assert.equal(createAppDirectory(home).current, custom)
})
