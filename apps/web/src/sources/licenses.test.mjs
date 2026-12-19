import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { test } from 'node:test'
import { licenseCatalog } from '../../scripts/licenses.mjs'

const root = resolve(import.meta.dirname, '../../../..')
const manifest = async (dir) => JSON.parse(await readFile(resolve(root, dir, 'package.json'), 'utf8'))

test('license catalog matches installed runtime packages and separates bundled assets', async () => {
  const web = await manifest('apps/web')
  const desktop = await manifest('apps/desktop')
  const { components, version } = licenseCatalog(root)
  assert.equal(version, web.version)
  const direct = components.filter((item) => item.kind === 'direct')
  const expected = new Set([...Object.keys(web.dependencies), ...Object.keys(desktop.dependencies), 'electron'])
  assert.deepEqual(new Set(direct.map((item) => item.name)), expected)
  assert.equal(new Set(components.map((item) => item.name + '@' + item.version)).size, components.length)
  assert.deepEqual(direct.find((item) => item.name === 'music-metadata').targets, ['web', 'desktop'])
  assert.equal(direct.find((item) => item.name === 'xlsx').version, (await manifest('apps/web/node_modules/xlsx')).version)
  assert(components.filter((item) => item.kind === 'indirect').every((item) => item.requiredBy.length))
  assert(!components.some((item) => item.name === '@electron/packager' || item.name === 'playwright'))
  const model = components.find((item) => item.name === 'Magika 模型')
  assert.equal(model.kind, 'resource')
  assert.match(model.files.find((file) => file.name === 'NOTICE.txt').text, /Google LLC/)
  assert.match(components.find((item) => item.name === 'Seti').files[0].text, /Jesse Weed/)
})
