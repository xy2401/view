import { useEffectEvent, useLayoutEffect, useRef } from 'react'
import { rememberThumbnail, takeThumbnail } from '../viewers/photoCache'
import type { Entry } from '../sources/types'
import { readAudio } from '../sources/audio'
import { queueDocument } from './documentQueue'
import type { Proximity } from './useThumbnailWindow'

// Reattach a decoded image before paint when a virtual row comes back into view.
export function CachedThumbnail({
  source,
  cacheKey = source,
  video = false,
  audio,
  documentEntry,
  rules,
  priority,
  loaded,
  failed,
}: {
  source: string
  cacheKey?: string
  video?: boolean
  audio?: Entry
  documentEntry?: Entry
  rules?: string
  priority: Proximity
  loaded?: (img: HTMLImageElement) => void
  failed: (duration?: number, missing?: boolean) => void
}) {
  const host = useRef<HTMLSpanElement>(null)
  const success = useEffectEvent((img: HTMLImageElement) => loaded?.(img))
  const error = useEffectEvent(failed)
  const initialPriority = useEffectEvent(() => priority)
  useLayoutEffect(() => {
    const cached = takeThumbnail(cacheKey)
    const image = cached ?? new Image()
    image.alt = ''
    image.decoding = 'async'
    image.fetchPriority = initialPriority() === 'visible' ? 'high' : 'low'
    const done = () => {
      rememberThumbnail(cacheKey, image)
      success(image)
    }
    host.current!.replaceChildren(image)
    let objectUrl: string | undefined
    const controller = new AbortController()
    if (cached) done()
    else {
      image.onload = done
      image.onerror = () => error(Number(image.dataset.duration))
      const url = new URL(source)
      if (initialPriority() !== 'visible' && url.searchParams.has('thumbnail'))
        url.searchParams.set('priority', initialPriority() === 'near' ? 'near' : 'idle')
      if (video || audio || documentEntry) {
        // Read the duration from the same response as the frame or cover.
        const media = documentEntry
          ? queueDocument(documentEntry, initialPriority() === 'visible', controller.signal, rules)
          : audio
            ? readAudio(audio, controller.signal, url)
            : fetch(url, { signal: controller.signal }).then(async (response) => {
                if (!response.ok) throw new Error('无法加载视频封面')
                return { image: await response.blob(), duration: Number(response.headers.get('X-Video-Duration')) }
              })
        void media
          .then(({ image: blob, duration }) => {
            if (controller.signal.aborted) return
            if (!blob) return error(duration, true)
            image.dataset.duration = String(duration || '')
            objectUrl = URL.createObjectURL(blob)
            image.src = objectUrl
          })
          .catch(() => {
            if (!controller.signal.aborted) error()
          })
      } else image.src = url.href
    }
    return () => {
      controller.abort()
      if (objectUrl) URL.revokeObjectURL(objectUrl)
      image.onload = null
      image.onerror = null
      if (!image.complete) image.removeAttribute('src')
      image.remove()
    }
  }, [source, cacheKey, video, audio, documentEntry, rules])
  return <span ref={host} style={{ display: 'contents' }} />
}
