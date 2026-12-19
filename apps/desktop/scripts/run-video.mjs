import { execFileSync } from 'node:child_process'
import { rm } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import electron from 'electron'
import { testDirectory } from '../../../tests/paths.mjs'

// Wait for Chromium to release the profile locks before removing the fixture.
const dir = await testDirectory('video')
try {
  const script = fileURLToPath(new URL('./check-video.mjs', import.meta.url))
  execFileSync(electron, [script, dir], { stdio: 'inherit', timeout: 45000, windowsHide: true })
} finally {
  await rm(dir, { recursive: true, force: true, maxRetries: 5 })
}
