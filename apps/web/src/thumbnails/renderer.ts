import type { DocumentType } from '../../../desktop/src/sharing/document-types.mjs'
import { documentCanvas } from './documentThumbnail'

type Request = { url: string; size: number; edge: number; type: DocumentType; rules?: string }
const active = new Map<string, AbortController>()

// Loaded in a dedicated Electron session. Inputs are revocable byte-range
// resources within this session, never file paths, remote URLs or HTML.
if (location.protocol === 'view-app:') {
  Object.assign(window, {
    cancelThumbnail(url: string) {
      active.get(url)?.abort()
    },
    async renderThumbnail({ url, size, edge, type, rules }: Request) {
      if (!/^view-app:\/\/app\/input\/[a-f0-9-]+$/.test(url)) throw new Error('无效的缩略图来源')
      const controller = new AbortController()
      active.set(url, controller)
      try {
        const canvas = await documentCanvas({ url, size, directory: false, name: '' },
          type, edge, controller.signal, rules)
        if (!canvas) return null
        const { width, height } = canvas
        const data = canvas.getContext('2d')!.getImageData(0, 0, width, height).data
        canvas.width = canvas.height = 0
        return { pixels: new Uint8Array(data.buffer), width, height }
      } finally {
        active.delete(url)
      }
    },
  })
}
