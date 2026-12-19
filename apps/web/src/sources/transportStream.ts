// MPEG-TS uses 188-byte packets. Read video PES presentation timestamps in
// 90 kHz ticks. They are 33-bit values, so don't truncate them with JS shifts.
const packet = 188
const clock = 90000
const rollover = 2 ** 33

export function videoTimes(bytes: Uint8Array) {
  let first = Infinity, last = -Infinity, previous = -Infinity
  for (let i = 0; i + packet <= bytes.length; i += packet) {
    if (bytes[i] !== 0x47 || !(bytes[i + 1] & 0x40) || !(bytes[i + 3] & 0x10)) continue
    const p = i + 4 + (bytes[i + 3] & 0x20 ? 1 + bytes[i + 4] : 0)
    if (p + 14 > i + packet || bytes[p] || bytes[p + 1] || bytes[p + 2] !== 1 ||
        (bytes[p + 3] & 0xf0) !== 0xe0 || !(bytes[p + 7] & 0x80) || bytes[p + 8] < 5) continue
    const pts = (bytes[p + 9] & 14) * 2 ** 29 + bytes[p + 10] * 2 ** 22 +
      (bytes[p + 11] >> 1) * 32768 + bytes[p + 12] * 128 + (bytes[p + 13] >> 1)
    first = Math.min(first, pts)
    if (pts > last) {
      previous = last
      last = pts
    } else if (pts < last) previous = Math.max(previous, pts)
  }
  if (!Number.isFinite(first)) return null
  const frame = Number.isFinite(previous) && last - previous < clock ? last - previous : 0
  return { first, end: last + frame }
}

function seconds(ticks: number) {
  return (ticks < 0 ? ticks + rollover : ticks) / clock
}

const chunk = packet * 2048

// Chromium accepts AVC/AAC transport packets directly through MediaSource.
// Keep a bounded window, and dispose all pending reads when switching files.
export function attachTransportStream(
  video: HTMLMediaElement,
  url: string,
  fail: (code: number) => void,
) {
  const mime = 'video/mp2t; codecs="avc1.42E01E, mp4a.40.2"'
  if (typeof MediaSource === 'undefined' || !MediaSource.isTypeSupported(mime)) {
    video.src = url
    return () => {
      video.removeAttribute('src')
      video.load()
    }
  }
  const source = new MediaSource()
  const objectUrl = URL.createObjectURL(source)
  const controller = new AbortController()
  const { signal } = controller
  let buffer: SourceBuffer
  let cursor = 0
  let size = 0
  let start: number | undefined
  let duration = 0
  let running = false
  let seek = false
  let reader: ReadableStreamDefaultReader<Uint8Array> | undefined

  async function read(offset: number) {
    if (!reader) {
      const end = offset + chunk - 1
      const response = await fetch(url, { headers: { Range: 'bytes=' + offset + '-' + end }, signal })
      if (response.status === 206) {
        const range = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(response.headers.get('Content-Range') ?? '')
        if (!range || Number(range[1]) !== offset || Number(range[2]) > end)
          throw new Error('无效的视频分段')
        size = Number(range[3])
        const bytes = new Uint8Array(await response.arrayBuffer())
        if (!bytes.length || bytes.length !== Number(range[2]) - offset + 1)
          throw new Error('视频分段不完整')
        return bytes
      }
      // A server may ignore Range. Stream the response instead of buffering the whole file.
      if (offset || response.status !== 200 || !response.body) throw new Error('无法读取视频')
      reader = response.body.getReader()
    }
    const { value } = await reader.read()
    return value?.slice()
  }

  function change(operation: () => void) {
    return new Promise<void>((resolve, reject) => {
      function done() {
        signal.removeEventListener('abort', done)
        buffer.removeEventListener('updateend', done)
        if (signal.aborted || video.error) reject(signal.reason ?? video.error)
        else resolve()
      }
      operation()
      buffer.addEventListener('updateend', done, { once: true })
      signal.addEventListener('abort', done, { once: true })
    })
  }

  async function pump() {
    if (running || signal.aborted || !buffer || video.error) return
    running = true
    try {
      while (!signal.aborted) {
        const time = video.currentTime
        const ranges = buffer.buffered
        let ahead = 0
        for (let i = 0; i < ranges.length; i++) {
          if (ranges.start(i) <= time + 0.1 && ranges.end(i) > time)
            ahead = ranges.end(i) - time
        }
        if (seek) {
          seek = false
          if (!ahead && duration && start !== undefined && time < duration) {
            // Begin before the desired keyframe. Back up further for variable bitrate video.
            let offset = Math.floor(size * Math.max(0, time - 6) / duration / packet) * packet
            while (offset > 0) {
              const part = await read(offset)
              signal.throwIfAborted()
              const span = part && videoTimes(part)
              if (span && seconds(span.first - start) <= time - 2) break
              offset = Math.floor(offset / 2 / packet) * packet
            }
            if (source.readyState === 'open') buffer.abort()
            cursor = offset
          }
        }
        if (ahead > 12) return
        if (duration && ranges.length && time > 20 && ranges.start(0) < time - 20) {
          await change(() => buffer.remove(0, time - 12))
          continue
        }
        if (size && cursor >= size) {
          if (source.readyState === 'open') source.endOfStream()
          return
        }
        const bytes = await read(cursor)
        signal.throwIfAborted()
        if (!bytes) {
          if (source.readyState === 'open') source.endOfStream()
          return
        }
        if (!cursor && start === undefined) {
          start = videoTimes(bytes)?.first
          if (start !== undefined && size) {
            const tail = size <= chunk ? bytes : await read(Math.floor((size - chunk) / packet) * packet)
            signal.throwIfAborted()
            const end = tail && videoTimes(tail)?.end
            if (end !== undefined) duration = seconds(end - start)
            if (duration > 0) source.duration = duration
            buffer.timestampOffset = -start / clock
          } else buffer.mode = 'sequence'
        }
        cursor += bytes.length
        await change(() => buffer.appendBuffer(bytes))
      }
    } catch {
      if (!signal.aborted) {
        controller.abort()
        fail(3)
      }
    } finally {
      running = false
    }
  }

  source.addEventListener('sourceopen', () => {
    try {
      buffer = source.addSourceBuffer(mime)
      void pump()
    } catch {
      fail(4)
    }
  }, { once: true, signal })
  video.addEventListener('timeupdate', pump, { signal })
  video.addEventListener('seeking', () => {
    seek = true
    void pump()
  }, { signal })
  video.src = objectUrl
  return () => {
    controller.abort()
    void reader?.cancel().catch(() => {})
    URL.revokeObjectURL(objectUrl)
    video.removeAttribute('src')
    video.load()
  }
}
