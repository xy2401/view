import { execFileSync } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import electron from 'electron'

// Wait for Chromium to release the profile locks before removing the fixture.
const dir = await mkdtemp(path.join(tmpdir(), 'view-video-'))
try {
  const script = fileURLToPath(new URL('./check-video.mjs', import.meta.url))
  execFileSync(electron, [script, dir], { stdio: 'inherit', timeout: 45000, windowsHide: true })
} finally {
  await rm(dir, { recursive: true, force: true, maxRetries: 5 })
}
