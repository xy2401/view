// Formats that need a page, embedded preview or a browser raster decoder.
// This small catalogue is also used by the standalone web client.
export const rawExtensions = ['arw', 'cr2', 'cr3', 'dng', 'nef', 'nrw', 'orf', 'pef', 'raf', 'raw', 'rw2', 'sr2', 'srf']
export const heifExtensions = ['heic', 'heif', 'hif']
const kinds = new Map([
  ['pdf', 'pdf'], ['epub', 'epub'],
  ['docx', 'word'], ['pptx', 'slides'], ['xlsx', 'sheet'],
  ['odt', 'package'], ['ods', 'package'], ['odp', 'package'], ['odg', 'package'],
  ['kra', 'art'], ['ora', 'art'],
  ['psd', 'photoshop'], ['psb', 'photoshop'],
  ['bmp', 'bitmap'], ['ico', 'bitmap'],
  ...rawExtensions.map((ext) => [ext, 'raw']),
  ...heifExtensions.map((ext) => [ext, 'heif']),
  ['rar', 'archiveCover'], ['cbr', 'archiveCover'], ['7z', 'archiveCover'],
])

export function documentType(name) {
  const ext = /\.([a-z0-9]+)$/i.exec(name)?.[1]
  return ext && kinds.get(ext.toLowerCase())
}

export function isDocument(name) {
  const kind = documentType(name)
  return !!kind && !['art', 'photoshop', 'bitmap', 'raw', 'heif', 'archiveCover'].includes(kind)
}
