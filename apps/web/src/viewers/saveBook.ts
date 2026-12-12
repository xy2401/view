import { BlobReader, BlobWriter, ZipWriter } from '@zip.js/zip.js'
import type { Entry } from '../sources'
import { boundedFile, MiB } from '../sources/boundedFile'
import { openBook, resource } from './book'

// A virtual shelf points at an OPF. Copy only its declared, in-scope resources.
export async function saveBook(entry: Entry, signal: AbortSignal) {
  const opf = await boundedFile(entry, signal, 6 * MiB)
  const book = await openBook(entry, opf, signal)
  try {
    if (book.files.length > 3000) throw new Error('书籍资源过多，无法保存离线副本。')
    const writer = new ZipWriter(new BlobWriter('application/epub+zip'), {
      useWebWorkers: false,
      level: 0,
      extendedTimestamp: false,
    })
    let total = 0
    async function add(name: string, blob: Blob) {
      total += blob.size
      if (total > 128 * MiB) throw new Error('电子书超过 128 MB 离线上限。')
      await writer.add(name, new BlobReader(blob), { signal })
    }
    await add('mimetype', new Blob(['application/epub+zip']))
    await add(
      'META-INF/container.xml',
      new Blob([
        '<?xml version="1.0"?><container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container"><rootfiles><rootfile full-path="content.opf" media-type="application/oebps-package+xml"/></rootfiles></container>',
      ]),
    )
    await add('content.opf', opf)
    for (const path of book.files) {
      signal.throwIfAborted()
      if (['content.opf', 'mimetype', 'META-INF/container.xml'].includes(path)) continue
      const url = resource(entry.bookRoot!, path)
      const file = await boundedFile(
        { url, isolated: true, name: path, directory: false },
        signal,
        32 * MiB,
      )
      await add(path, file)
    }
    const blob = await writer.close()
    if (blob.size > 128 * MiB) throw new Error('电子书超过 128 MB 离线上限。')
    const name = entry.name.replace(/[\\/:*?"<>|]/g, '_').replace(/\.epub$/i, '')
    return new File([blob], name + '.epub', { type: blob.type })
  } finally {
    book.close()
  }
}
