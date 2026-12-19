declare module 'libheif-js/libheif-wasm/libheif-bundle.mjs' {
  type Handle = { $$?: { ptr?: number } }
  type HeifImage = {
    handle: Handle
    get_width(): number
    get_height(): number
    is_primary(): boolean
    display(target: ImageData, ready: (image: ImageData | null) => void): void
    free(): void
  }
  export default function init(): Promise<{
    HeifDecoder: new () => { decoder: Handle; decode(data: Uint8Array): HeifImage[] }
    HeifImage: new (handle: Handle) => HeifImage
    HEAPU32: Uint32Array
    _malloc(bytes: number): number
    _free(pointer: number): void
    heif_image_handle_get_list_of_thumbnail_IDs(handle: number, ids: number, length: number): number
    heif_js_context_get_image_handle(context: Handle, id: number): Handle | { code: unknown }
  }>
}
