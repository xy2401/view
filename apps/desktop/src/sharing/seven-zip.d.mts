export type StreamItem = {
  filename: string
  directory: boolean
  encrypted: boolean
  ordinal: number
  uncompressedSize: number
}
export type StreamIndex = { format: string; items: StreamItem[] }
export function sevenZip(
  create: (options: { stdin(): null; printErr(): void }) => Promise<unknown>,
  size: number,
  read: (buffer: Uint8Array, offset: number, length: number, position: number) => number,
  item?: StreamItem,
): Promise<StreamIndex | Uint8Array<ArrayBuffer>>
