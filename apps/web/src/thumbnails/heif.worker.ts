import init, { type HeifImage } from 'libheif-js/libheif-wasm/libheif-bundle.mjs'

async function draw(image: HeifImage, edge: number) {
  const width = image.get_width(), height = image.get_height()
  if (width <= 0 || height <= 0 || width * height > 52_000_000 || Math.max(width, height) > 32768)
    return null
  const rgba = await new Promise<ImageData | null>((done) => image.display(new ImageData(width, height), done))
  if (!rgba) return null
  const scale = Math.min(1, edge / Math.max(width, height))
  const canvas = new OffscreenCanvas(Math.max(1, Math.round(width * scale)), Math.max(1, Math.round(height * scale)))
  const ctx = canvas.getContext('2d')!
  const bitmap = await createImageBitmap(rgba)
  ctx.imageSmoothingQuality = 'high'
  ctx.drawImage(bitmap, 0, 0, canvas.width, canvas.height)
  bitmap.close()
  return ctx.getImageData(0, 0, canvas.width, canvas.height)
}

async function decode(bytes: Uint8Array, edge: number) {
  const lib = await init()
  const decoder = new lib.HeifDecoder()
  const images = decoder.decode(bytes)
  const primary = images.find((image) => image.is_primary()) ?? images[0]
  if (!primary) return null
  // A HEIF thumbnail is a separate image item. Prefer it to decoding the
  // entire full-resolution tiled photo on a phone or a high-MP camera.
  const ids = lib._malloc(4)
  try {
    // This C export takes a WASM address, while the JS helpers use Embind
    // handles. If the binding layout changes we can still decode the primary.
    const pointer = primary.handle.$$?.ptr
    if (ids && pointer && lib.heif_image_handle_get_list_of_thumbnail_IDs(pointer, ids, 1) > 0) {
      const handle = lib.heif_js_context_get_image_handle(decoder.decoder, lib.HEAPU32[ids >>> 2])
      if (handle && !('code' in handle)) {
        const preview = new lib.HeifImage(handle)
        const result = await draw(preview, edge).catch(() => null)
        preview.free()
        if (result) return result
      }
    }
    return await draw(primary, edge)
  } finally {
    lib._free(ids)
    for (const image of images) image.free()
  }
}

self.onmessage = async ({ data }) => {
  const image = await decode(data.bytes, data.edge).catch(() => null)
  self.postMessage(image, { transfer: image ? [image.data.buffer] : [] })
}
