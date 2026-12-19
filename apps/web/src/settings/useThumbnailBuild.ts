import { useEffect, useRef, useState } from 'react'
import type { ThumbnailBuild, ThumbnailBuildOptions } from '../sources/types'
import { browsingDefaults } from './browsing'

// The desktop process owns the job. Closing Settings or switching folders
// does not end it. Only poll while a build is active.
export function useThumbnailBuild(coverRules: string) {
  const bridge = window.viewDesktop
  const [progress, setProgress] = useState<ThumbnailBuild | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [recursive, setRecursive] = useState(true)
  const running = progress?.state === 'running'
  const revision = useRef(0)

  useEffect(() => {
    if (!bridge?.thumbnailBuildStatus || busy) return
    let timer: number
    const id = ++revision.current
    async function read() {
      try {
        const status = await bridge!.thumbnailBuildStatus()
        if (revision.current !== id) return
        setProgress(status)
        if (status?.state !== 'running') return
      } catch {
        if (revision.current !== id || !running) return
      }
      timer = window.setTimeout(read, 600)
    }
    void read()
    return () => {
      revision.current++
      clearTimeout(timer)
    }
  }, [bridge, busy, running])

  async function change(options?: ThumbnailBuildOptions) {
    if (!bridge || busy) return
    revision.current++
    setError('')
    setBusy(true)
    try {
      setProgress(
        await (options ? bridge.startThumbnailBuild(options) : bridge.stopThumbnailBuild()),
      )
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : '缓存操作失败，请重试。'
      setError(message.replace(/^Error invoking remote method .*?: Error: /, ''))
    } finally {
      setBusy(false)
    }
  }

  return {
    supported: !!bridge?.startThumbnailBuild,
    running,
    busy,
    progress,
    error,
    recursive,
    setRecursive,
    start: (source: { id?: string; url?: string }) => void change({
      ...source, recursive,
      ...(coverRules === browsingDefaults.coverRules ? {} : { coverRules }),
    }),
    stop: () => void change(),
  }
}

export type CacheBuild = ReturnType<typeof useThumbnailBuild>

export function processed(status: ThumbnailBuild) {
  return status.generated + status.skipped + status.failed
}
