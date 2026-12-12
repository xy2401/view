import { readFile, writeFile } from 'node:fs/promises'
import { startSharing } from '../sharing/server.mjs'

// Browser storage belongs to an origin, including its port. Reuse the last
// successful port when available. Keys and login sessions are always fresh.
export async function startDesktopSharing(filename, options) {
  let preferred = 0
  try {
    const port = Number(await readFile(filename, 'utf8'))
    if (Number.isInteger(port) && port >= 1024 && port <= 65535) preferred = port
  } catch {
    /* First start or an unavailable preference file. */
  }
  let service
  try {
    service = await startSharing({ ...options, port: preferred })
  } catch (error) {
    if (!preferred || !['EADDRINUSE', 'EACCES'].includes(error.code)) throw error
    service = await startSharing({ ...options, port: 0 })
  }
  const portChanged = preferred !== 0 && preferred !== service.port
  if (preferred !== service.port) {
    try {
      await writeFile(filename, String(service.port), { mode: 0o600 })
    } catch {
      /* A read-only settings directory need not stop an active service. */
    }
  }
  return { ...service, portChanged }
}
