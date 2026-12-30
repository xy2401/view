import { useEffect, useRef, useState } from 'react'
import { ChevronLeft, ChevronRight, ChevronsLeft, ChevronsRight } from 'lucide-react'
import { AppSelect } from '../AppSelect'
import { checkOffice } from './packages'
import type { ViewerProps } from './registry'
import { PreviewError } from './PreviewError'
import { PreviewTools } from './PreviewTools'
import { PageCount } from './PageCount'
import type { SheetData } from './sheet.worker'

export default function SheetView({ file, onDetails, onPackageInfo, toolbarHost }: ViewerProps) {
  const worker = useRef<Worker | null>(null)
  const [data, setData] = useState<SheetData>()
  const [error, setError] = useState('')
  useEffect(() => {
    const controller = new AbortController()
    const w = new Worker(new URL('./sheet.worker.ts', import.meta.url), { type: 'module' })
    worker.current = w
    w.onerror = () => setError('表格预览加载失败。')
    w.onmessage = ({ data }) => {
      if (data.error) return setError(data.error)
      setData(data)
      onDetails?.({
        工作表数: data.sheets.length, 当前工作表: data.sheets[data.index],
        表格范围: data.height + ' 行 × ' + data.width + ' 列', 作者: data.author, 标题: data.title,
      })
    }
    async function open() {
      if ((await file.slice(0, 2).text()) === 'PK') {
        const contents = await checkOffice(file, controller.signal)
        if (controller.signal.aborted) return
        onPackageInfo?.(contents)
      }
      const bytes = await file.arrayBuffer()
      if (!controller.signal.aborted)
        w.postMessage({ file: bytes, row: 0, col: 0, index: 0 }, [bytes])
    }
    void open().catch((err) => {
      if (!controller.signal.aborted) setError(err.message)
    })
    return () => {
      controller.abort()
      w.terminate()
    }
  }, [file, onDetails, onPackageInfo])
  if (error) return <PreviewError>{error}</PreviewError>
  if (!data)
    return (
      <p role="status" className="stage-message">
        正在读取工作簿…
      </p>
    )
  const { sheets, index, columns, rows, row, col, height, width } = data
  const rowRange = height > 80 ? (row + 1) + '–' + (row + rows.length) + ' / ' + height + ' 行' : height + ' 行'
  const move = (row: number, col: number, sheet = index) =>
    worker.current?.postMessage({ row, col, index: sheet })
  return (
    <>
      <PreviewTools host={toolbarHost} className="sheet-tools">
        <AppSelect
          aria-label="工作表"
          value={index}
          onChange={(e) => move(0, 0, Number(e.target.value))}
        >
          {sheets.map((name, i) => (
            <option value={i} key={name}>
              {name}
            </option>
          ))}
        </AppSelect>
        {height > 80 && (
          <button aria-label="上一组行" title="上一组行" disabled={row === 0} onClick={() => move(row - 80, col)}>
            <ChevronLeft />
          </button>
        )}
        {height > 80 ? (
          <PageCount first={row + 1} last={row + rows.length} total={height} suffix=" 行" title={rowRange} alwaysRange />
        ) : <span title={rowRange}>{rowRange}</span>}
        {height > 80 && (
          <button
            aria-label="下一组行" title="下一组行"
            disabled={row + rows.length >= height}
            onClick={() => move(row + 80, col)}
          >
            <ChevronRight />
          </button>
        )}
        {width > 32 && (
          <>
            <button aria-label="前 32 列" title="前 32 列" disabled={col === 0} onClick={() => move(row, col - 32)}>
              <ChevronsLeft /><span>前 32 列</span>
            </button>
            <button aria-label="后 32 列" title="后 32 列" disabled={col + columns.length >= width} onClick={() => move(row, col + 32)}>
              <span>后 32 列</span><ChevronsRight />
            </button>
          </>
        )}
      </PreviewTools>
      <div className="sheet-view" key={[index, row, col].join('-')}>
        <table>
          <thead>
            <tr>
              <th />
              {columns.map((c) => (
                <th key={c}>{c}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((cells, i) => (
              <tr key={i}>
                <th>{row + i + 1}</th>
                {cells.map((value, j) => (
                  <td key={j}>{value}</td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  )
}
