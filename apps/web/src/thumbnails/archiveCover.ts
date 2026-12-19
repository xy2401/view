import { archiveCandidates } from '../../../desktop/src/sharing/cover-rules.mjs'
import { MiB } from '../sources/boundedFile'
import type { Entry } from '../sources/types'
import { openStreamArchive } from '../viewers/streamArchive'

export async function archiveCover(entry: Entry, rules: string | undefined,
  signal: AbortSignal, decode: (blob: Blob) => Promise<HTMLCanvasElement | null>) {
  const archive = await openStreamArchive(entry, signal)
  try {
    const names = archive.items.map((item) =>
      !item.directory && item.size > 0 && item.size <= 16 * MiB ? item.path : '')
    for (const index of archiveCandidates(names, rules)) {
      const canvas = await archive.items[index].read(signal, 16 * MiB).then(decode).catch(() => null)
      signal.throwIfAborted()
      if (canvas) return canvas
    }
    return null
  } finally {
    archive.close()
  }
}
