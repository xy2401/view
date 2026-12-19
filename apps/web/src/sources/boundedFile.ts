import type { Entry } from './types'

export const MiB = 1024 ** 2

// Never retry a failed random read as a full download.
export async function readRange(
  entry: Entry, offset: number, size: number, signal: AbortSignal, knownSize = entry.size ?? 0,
) {
  const end = offset + size - 1
  const response = await fetch(entry.url, {
    signal,
    headers: { Range: 'bytes=' + offset + '-' + end },
    ...(entry.isolated
      ? { credentials: 'omit', redirect: 'error', referrerPolicy: 'no-referrer' } as const
      : {}),
  })
  const range = response.headers.get('content-range')
  const total = range ? Number(range.split('/').at(-1)) : knownSize
  if (
    response.status !== 206 || !response.body || !Number.isSafeInteger(total) || total <= end ||
    (range && range !== 'bytes ' + offset + '-' + end + '/' + total) ||
    (knownSize && total !== knownSize)
  ) {
    await response.body?.cancel()
    throw new Error('无法分段读取文件，请检查服务器支持或刷新目录。')
  }
  const reader = response.body.getReader()
  const bytes = new Uint8Array(size)
  let written = 0
  try {
    while (written < size) {
      const { done, value } = await reader.read()
      if (done || written + value.length > size) throw new Error('文件内容不完整')
      bytes.set(value, written)
      written += value.length
    }
    return { bytes, total }
  } finally {
    await reader.cancel().catch(() => {})
    reader.releaseLock()
  }
}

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
