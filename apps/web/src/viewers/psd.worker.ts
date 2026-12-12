import Psd from '@webtoon/psd'

self.onmessage = async ({ data }) => {
  try {
    const header = new DataView(data)
    const count = header.getUint32(14) * header.getUint32(18)
    if (!count || count > 64_000_000) throw new Error('PSD 预览上限为 6400 万像素。')
    const doc = Psd.parse(data)
    const pixels = new Uint8ClampedArray(await doc.composite())
    const { width, height, depth } = doc
    const result = { width, height, depth, pixels, layers: doc.layers.map((layer) => layer.name) }
    self.postMessage(result, { transfer: [pixels.buffer] })
  } catch (err) {
    self.postMessage({ error: err instanceof Error ? err.message : '无法读取 Photoshop 文件。' })
  }
}
