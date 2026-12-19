import { open, readFile } from 'node:fs/promises'
import { crc32 } from 'node:zlib'
import { zipSync } from 'fflate'
import { fixturePath } from './paths.mjs'

const block = Buffer.alloc(1024 * 1024)
export const mediaSize = 65 * block.length

// Insert a large final Store member between its local header and the central
// directory. Write the silence/padding as a hole, not a giant test allocation.
async function writeStore(file, others, name, head, tail = Buffer.alloc(0)) {
  const zip = Buffer.from(zipSync({ ...others, [name]: new Uint8Array() }, { level: 0 }))
  const end = zip.length - 22
  const directory = zip.readUInt32LE(end + 16)
  const central = zip.lastIndexOf('PK\x01\x02')
  const local = zip.readUInt32LE(central + 42)
  let checksum = crc32(head)
  for (let n = mediaSize - head.length - tail.length; n > 0; n -= block.length)
    checksum = crc32(block.subarray(0, n), checksum)
  checksum = crc32(tail, checksum)
  for (const at of [local + 14, central + 16]) {
    zip.writeUInt32LE(checksum, at)
    zip.writeUInt32LE(mediaSize, at + 4)
    zip.writeUInt32LE(mediaSize, at + 8)
  }
  zip.writeUInt32LE(directory + mediaSize, end + 16)
  const output = await open(file, 'w')
  try {
    await output.write(zip.subarray(0, directory))
    await output.write(head)
    await output.write(Buffer.concat([tail, zip.subarray(directory)]), 0,
      tail.length + zip.length - directory, directory + mediaSize - tail.length)
  } finally {
    await output.close()
  }
}

export async function storeMovie(file, others = {}) {
  const mov = await readFile(fixturePath('media/video.mov'))
  // Move moov behind 65 MiB of free space, preserving all sample offsets.
  const offset = mov.indexOf('moov') - 4
  const tail = Buffer.from(mov.subarray(offset, offset + mov.readUInt32BE(offset)))
  mov.write('free', offset + 4)
  const padding = Buffer.alloc(8)
  padding.writeUInt32BE(mediaSize - mov.length - tail.length)
  padding.write('free', 4)
  await writeStore(file, others, 'movie.mov', Buffer.concat([mov, padding]), tail)
  return tail
}

export async function storeAudio(file, others = {}) {
  const wav = Buffer.alloc(44)
  wav.write('RIFF')
  wav.writeUInt32LE(mediaSize - 8, 4)
  wav.write('WAVEfmt ', 8)
  wav.writeUInt32LE(16, 16)
  wav.writeUInt16LE(1, 20)
  wav.writeUInt16LE(2, 22)
  wav.writeUInt32LE(48000, 24)
  wav.writeUInt32LE(192000, 28)
  wav.writeUInt16LE(4, 32)
  wav.writeUInt16LE(16, 34)
  wav.write('data', 36)
  wav.writeUInt32LE(mediaSize - 44, 40)
  await writeStore(file, others, 'sound.wav', wav)
}
