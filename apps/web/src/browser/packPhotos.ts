// Fill the shortest column first, then scale each column to a common height.
// Zero reserves a square for an unknown size. Keep it distinguishable so the
// image can fit inside that slot without being cropped when it arrives.
export function packPhotos(ratios: number[], columns: number) {
  const heights = Array<number>(Math.min(columns, ratios.length)).fill(0)
  const tiles = ratios.map((ratio) => {
    const column = heights.indexOf(Math.min(...heights))
    const height = ratio || 1
    const top = heights[column]
    heights[column] += height
    return { column, top, height }
  })
  const edges = [0]
  for (const height of heights) edges.push(edges[edges.length - 1] + 1 / height)
  return { tiles, heights, edges, width: edges[edges.length - 1] }
}
