export const rawExtensions: string[]
export const heifExtensions: string[]
export type DocumentType = 'pdf' | 'epub' | 'word' | 'slides' | 'sheet' | 'package' | 'art' | 'photoshop' | 'bitmap'
  | 'raw' | 'heif' | 'archiveCover'
export function documentType(name: string): DocumentType | undefined
export function isDocument(name: string): boolean
