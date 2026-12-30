import { useEffect, useRef, useState } from 'react'
import type { ViewerProps } from './registry'
import { dimensions } from '../sources/fileDetails'
import { PreviewError } from './PreviewError'
import { PreviewTools } from './PreviewTools'
import { useViewerSetting } from './useViewerSetting'

export default function PsdView({ file, onDetails, toolbarHost }: ViewerProps) {
  const canvas = useRef<HTMLCanvasElement>(null)
  const [info, setInfo] = useState<{
    width: number
    height: number
    depth: number
    layers: string[]
  }>()
  const [error, setError] = useState('')
  const [original, setOriginal] = useViewerSetting('psd', 'original', (v) => v === true)
  useEffect(() => {
    const w = new Worker(new URL('./psd.worker.ts', import.meta.url), { type: 'module' })
    let closed = false
    w.onerror = () => setError('图层合成失败。')
    w.onmessage = ({ data }) => {
      w.terminate()
      if (data.error) return setError(data.error)
      const { width, height, pixels, depth, layers } = data
      const node = canvas.current!
      node.width = width
      node.height = height
      node.getContext('2d')!.putImageData(new ImageData(pixels, width, height), 0, 0)
      setInfo({ width, height, depth, layers })
      onDetails?.({ ...dimensions(width, height), 通道位深: depth + ' bit', 图层数: layers.length })
    }
    void file
      .arrayBuffer()
      .then((bytes) => {
        if (!closed) w.postMessage(bytes, [bytes])
      })
      .catch(() => setError('文件读取失败。'))
    return () => {
      closed = true
      w.terminate()
    }
  }, [file, onDetails])
  if (error) return <PreviewError>{error}</PreviewError>
  return (
    <>
      <PreviewTools host={toolbarHost} className="psd-tools">
        {info ? (
          <>
            <button onClick={() => setOriginal(!original)}>
              {original ? '适应窗口' : '原始尺寸'}
            </button>
            <small>
              {info.width} × {info.height} · {info.depth} bit
            </small>
            {!!info.layers.length && (
              <details className="layer-list">
                <summary>图层 · {info.layers.length}</summary>
                <ol>
                  {info.layers.map((name, i) => (
                    <li key={i}>{name}</li>
                  ))}
                </ol>
              </details>
            )}
          </>
        ) : (
          <span role="status">正在合成图层…</span>
        )}
      </PreviewTools>
      <div className="psd-view">
        <canvas
          hidden={!info}
          ref={canvas}
          data-fit={!original}
          onDoubleClick={() => setOriginal(!original)}
        />
      </div>
    </>
  )
}
