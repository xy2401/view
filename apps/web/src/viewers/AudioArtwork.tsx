import { useEffect, useState } from 'react'
import { Music2 } from 'lucide-react'
import type { Entry } from '../sources'
import { audioCovers, readAudio, type AudioInfo } from '../sources/audio'

function coverUrls(item: Entry) {
  if (!item.thumbnailUrl || !/\.(?:jpe?g|png)$/i.test(item.name)) return [item.url]
  const url = new URL(item.thumbnailUrl)
  url.searchParams.set('preview', '1280')
  return [url.href, item.url]
}

export function AudioArtwork({ entry, siblings, caption, lyrics, onInfo }: {
  entry: Entry
  siblings: Entry[]
  caption: string
  lyrics: boolean
  onInfo?: (info: Omit<AudioInfo, 'image'>) => void
}) {
  const [info, setInfo] = useState<(Omit<AudioInfo, 'image'> & { cover?: string })>()
  const [attempt, setAttempt] = useState(0)
  useEffect(() => {
    const controller = new AbortController()
    let cover: string | undefined
    void readAudio(entry, controller.signal)
      .then(({ image, ...tags }) => {
        if (controller.signal.aborted) return
        if (image) cover = URL.createObjectURL(image)
        setInfo({ ...tags, cover })
        onInfo?.(tags)
      })
      .catch(() => {
        if (!controller.signal.aborted) setInfo({})
      })
    return () => {
      controller.abort()
      if (cover) URL.revokeObjectURL(cover)
    }
  }, [entry, onInfo])

  const fallbackIndex = info?.cover ? attempt - 1 : attempt
  const cover = info && (fallbackIndex < 0
    ? info.cover
    : audioCovers(entry.name, siblings).flatMap(coverUrls)[fallbackIndex])
  const title = info?.title || entry.name.replace(/\.[^.]+$/, '')
  const album = [info?.artist, info?.album].filter(Boolean).join(' · ')
  return (
    <>
      {cover && <img className="audio-backdrop" src={cover} alt="" aria-hidden="true" />}
      <div className="audio-artwork">
        <div className="album-sleeve">
          {cover ? (
            <img
              key={cover}
              src={cover}
              alt={(info?.album || title) + ' 封面'}
              onError={() => setAttempt((i) => i + 1)}
            />
          ) : <Music2 aria-hidden="true" />}
        </div>
        <div className="audio-track">
          <strong title={title}>{title}</strong>
          {album && <span title={album}>{album}</span>}
          {lyrics && <p className="audio-lyrics">{caption}</p>}
        </div>
      </div>
    </>
  )
}
