import { mkdir, mkdtemp, realpath, rm } from 'node:fs/promises'
import { join } from 'node:path'

// Keep shared inputs read-only and give each writer its own directory.
export const fixturePath = (...parts) => join(import.meta.dirname, 'fixtures', ...parts)
export const testRoot = join(import.meta.dirname, '.tmp')

export async function testDirectory(name, t) {
  await mkdir(testRoot, { recursive: true })
  const dir = await realpath(await mkdtemp(join(testRoot, name + '-')))
  if (t) t.after(() => rm(dir, { recursive: true, force: true, maxRetries: 5 }))
  return dir
}
