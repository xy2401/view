// Content summaries for packages which do not carry a rendered preview.
// Only draw text from the file. Never execute HTML, formulas or macros.
function page(edge: number, width: number, height: number, paper = '#ffffff') {
  const canvas = document.createElement('canvas')
  const scale = edge / Math.max(width, height)
  canvas.width = Math.round(width * scale)
  canvas.height = Math.round(height * scale)
  const ctx = canvas.getContext('2d')!
  ctx.scale(scale, scale)
  ctx.fillStyle = paper
  ctx.fillRect(0, 0, width, height)
  ctx.textBaseline = 'top'
  return ctx
}

function text(ctx: CanvasRenderingContext2D, value: string, x: number, y: number,
  width: number, spacing: number, lines: number) {
  let pending = Array.from(value.trim().replace(/\s+/g, ' ').slice(0, 1000))
  while (pending.length && lines--) {
    let n = 1
    while (n < pending.length && ctx.measureText(pending.slice(0, n + 1).join('')).width <= width) n++
    if (n < pending.length && /[a-z0-9]/i.test(pending[n])) {
      const word = pending.slice(0, n).lastIndexOf(' ')
      if (word > n / 2) n = word
    }
    const line = pending.slice(0, n).join('').trimEnd()
    pending = pending.slice(n)
    if (pending[0] === ' ') pending.shift()
    ctx.fillText(line + (!lines && pending.length ? '…' : ''), x, y, width)
    y += spacing
  }
  return y
}

export function titlePage(edge: number, title: string, author: string) {
  if (!title) return null
  const ctx = page(edge, 240, 340, '#f7f1df')
  ctx.fillStyle = '#315b55'
  ctx.fillRect(0, 0, 9, 340)
  ctx.fillRect(29, 34, 35, 3)
  ctx.fillStyle = '#1b3938'
  ctx.font = 'bold 25px Georgia, serif'
  text(ctx, title, 29, 64, 188, 32, 6)
  ctx.font = '15px sans-serif'
  text(ctx, author, 29, 276, 188, 20, 2)
  return ctx.canvas
}

export function textPage(edge: number, paragraphs: string[], slide: boolean) {
  const [title, ...body] = paragraphs
  if (!title) return null
  const ctx = slide ? page(edge, 384, 216, '#f5f8fc') : page(edge, 240, 320)
  ctx.fillStyle = '#254971'
  if (slide) ctx.fillRect(28, 28, 42, 4)
  ctx.font = slide ? 'bold 26px sans-serif' : 'bold 17px sans-serif'
  const x = slide ? 28 : 21
  const width = slide ? 328 : 198
  let y = text(ctx, title, x, slide ? 51 : 25, width, slide ? 30 : 21, 3) + 10
  ctx.fillStyle = '#273340'
  ctx.font = slide ? '16px sans-serif' : '12px sans-serif'
  for (const line of body) {
    const spacing = slide ? 21 : 16
    const count = Math.floor(((slide ? 202 : 305) - y) / spacing)
    if (count < 1) break
    y = text(ctx, line, x, y, width, spacing, count) + 6
  }
  return ctx.canvas
}

export function sheetPage(edge: number, rows: string[][]) {
  const cols = Math.max(...rows.map((r) => r.length))
  if (!cols || !rows.some((r) => r.some(Boolean))) return null
  const ctx = page(edge, 320, 240)
  const width = 296 / cols
  for (const [i, row] of rows.entries()) {
    const y = 12 + 24 * i
    ctx.fillStyle = !i ? '#236449' : i % 2 ? '#eef6f1' : '#f8fbfa'
    ctx.fillRect(12, y, 296, 23)
    ctx.fillStyle = i ? '#243e36' : '#fff'
    ctx.font = (i ? '' : 'bold ') + '12px sans-serif'
    row.forEach((value, j) => text(ctx, value, 17 + j * width, y + 6, width - 10, 14, 1))
  }
  return ctx.canvas
}
