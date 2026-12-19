import { read, utils, type WorkBook } from 'xlsx'

export type SheetData = {
  sheets: string[]
  author?: string
  title?: string
  columns: string[]
  rows: string[][]
  height: number
  width: number
  row: number
  col: number
  index: number
}
let book: WorkBook
self.onmessage = ({ data }) => {
  try {
    if (data.file) book = read(data.file, { type: 'array', cellHTML: false, cellFormula: false })
    const { index, row, col } = data
    const sheet = book.Sheets[book.SheetNames[index]]
    const end = utils.decode_range(sheet['!ref'] || 'A1').e
    const width = Math.min(16384, end.c + 1)
    const height = Math.min(1048576, end.r + 1)
    const columns = Array.from({ length: Math.min(32, width - col) }, (_, i) =>
      utils.encode_col(col + i),
    )
    const rows = Array.from({ length: Math.min(80, height - row) }, (_, i) =>
      columns.map((column) => {
        const cell = sheet[column + (row + i + 1)]
        return cell ? utils.format_cell(cell).slice(0, 4096) : ''
      }),
    )
    self.postMessage({
      sheets: book.SheetNames,
      author: book.Props?.Author,
      title: book.Props?.Title,
      columns,
      rows,
      height,
      width,
      row,
      col,
      index,
    } satisfies SheetData)
  } catch {
    self.postMessage({ error: '无法读取工作簿，请检查文件格式和加密状态。' })
  }
}
