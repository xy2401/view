import type { Entry } from './types'

export const MiB = 1024 ** 2

// A directory may omit the size. Enforce the same limit on the actual stream.
export async function boundedFile(entry: Entry, signal: AbortSignal, max: number) {
  const limit = () => new Error('文件超过 ' + Math.round(max / MiB) + ' MB，无法在此预览。')
  if ((entry.size ?? 0) > max) throw limit()
  const response = await fetch(
    entry.url,
    entry.isolated
      ? { signal, credentials: 'omit', redirect: 'error', referrerPolicy: 'no-referrer' }
      : { signal },
  )
  if (
    response.status !== 200 ||
    !response.body ||
    Number(response.headers.get('content-length')) > max
  ) {
    await response.body?.cancel()
    if (response.ok) throw limit()
    throw new Error('文件读取失败，请检查访问权限。')
  }
  const reader = response.body.getReader()
  const parts: BlobPart[] = []
  let size = 0
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      size += value.length
      if (size > max) throw limit()
      parts.push(value as Uint8Array<ArrayBuffer>)
    }
    const modified = Date.parse(entry.modified ?? '')
    return new File(parts, entry.name, {
      type: response.headers.get('content-type') || '',
      lastModified: Number.isFinite(modified) ? modified : undefined,
    })
  } finally {
    await reader.cancel().catch(() => {})
    reader.releaseLock()
  }
}
