export type Bounds = { left: number; top: number; right: number; bottom: number }
export const fullPage: Bounds = { left: 0, top: 0, right: 1, bottom: 1 }
export const scanEdge = 900

// Scan a white-backed thumbnail before applying the reader's extra rotation.
// Bounds are fractions of the original page, with exclusive right/bottom edges.
export function findContentBounds(data: Uint8ClampedArray, width: number, height: number) {
  if (width <= 0 || height <= 0 || data.length !== width * height * 4) return null
  const stride = width * 4
  // Any channel can carry a pale stroke, including yellow on white.
  const ink = (i: number) => data[i + 3] > 0 && (data[i] < 250 || data[i + 1] < 250 || data[i + 2] < 250)
  const beside = (i: number, x: number) => (x > 0 && ink(i - 4)) || (x + 1 < width && ink(i + 4))

  let left = width, top = height, right = 0, bottom = 0
  for (let y = 0; y < height; y++) {
    for (let x = 0, i = y * stride; x < width; x++, i += 4) {
      if (!ink(i)) continue
      // Discard isolated specks while keeping thin lines and diagonal strokes.
      if (!beside(i, x) &&
          !(y > 0 && (ink(i - stride) || beside(i - stride, x))) &&
          !(y + 1 < height && (ink(i + stride) || beside(i + stride, x)))) continue
      left = Math.min(left, x)
      top = Math.min(top, y)
      right = Math.max(right, x + 1)
      bottom = y + 1
    }
  }
  // Avoid zooming a blank page or an isolated page number to fill the screen.
  if (right - left < width * 0.08 || bottom - top < height * 0.08) return null
  // Protect sparse edges such as text and folios. Padding the solid edge of
  // a bordered illustration, however, would reintroduce a white center seam.
  const padding = Math.max(1, Math.round(Math.max(width, height) / 300))
  function margin(start: number, step: number, length: number, inward: number) {
    let solid = 0, blended = 0
    for (let n = 0, i = start; n < length; n++, i += step) {
      if (!ink(i)) continue
      const edge = Math.min(data[i], data[i + 1], data[i + 2])
      const j = i + inward
      const inner = Math.min(data[j], data[j + 1], data[j + 2])
      if (Math.min(edge, inner) < 224) solid++
      if (edge > inner + 5) blended++
    }
    if (solid < length * 0.9) return padding
    // A fractional edge can leave a whole row of pixels blended with white.
    // Skip that one sample only along an otherwise continuous illustration.
    return blended >= length * 0.8 ? -1 : 0
  }
  const origin = top * stride + left * 4
  const w = right - left, h = bottom - top
  if (w < 3 || h < 3) return null
  if (left) left = Math.max(0, left - margin(origin, stride, h, 4))
  if (top) top = Math.max(0, top - margin(origin, 4, w, stride))
  if (right < width) right = Math.min(width, right + margin(origin + (w - 1) * 4, stride, h, -4))
  if (bottom < height) bottom = Math.min(height, bottom + margin(origin + (h - 1) * stride, 4, w, -stride))
  if (!left && !top && right === width && bottom === height) return null
  return { left: left / width, top: top / height, right: right / width, bottom: bottom / height }
}
