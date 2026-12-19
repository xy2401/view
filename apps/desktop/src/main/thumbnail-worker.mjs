import * as codec from './thumbnail-codec.mjs'
import { listen } from './native-pipe.mjs'

listen(async ({ operation, filename, frame, settings }, bytes) => {
  const input = frame ? { ...frame, pixels: bytes } : filename ?? bytes
  const result = await codec[operation](input, settings)
  if (!result?.data) return { data: result }
  const { data, ...info } = result
  return { data: info, bytes: data }
})
