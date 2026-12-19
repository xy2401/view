// Two seconds of 48 kHz stereo silence with tagged Ogg Opus audio (ffmpeg anullsrc).
export const silentOpus = Buffer.from(
  'T2dnUwACAAAAAAAAAACaM4NWAAAAAIMXZSYBE09wdXNIZWFkAQI4AYC7AAAAAABPZ2dTAAAAAAAAAAAAAJozg1YBAAAAR+nj/wGsT3B1c1RhZ3MNAAAATGF2ZjYzLjE2LjEwMAcAAAAdAAAAZW5jb2Rlcj1MYXZjNjMuMjQuMTAwIGxpYm9wdXMSAAAAdGl0bGU95aOw6YGT5rWL6K+VEAAAAGFydGlzdD3pn7PkuZDkuroSAAAAYWxidW095ryU56S65LiT6L6REAAAAFRSQUNLTlVNQkVSPTMvMTIJAAAAZ2VucmU9UG9wCQAAAGRhdGU9MjAyNk9nZ1MAAIC7AAAAAAAAmjODVgIAAAAQNsZEMgMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMD/P/+/P/+/P/+/P/+/P/+/P/+/P/+/P/+/P/+/P/+/P/+/P/+/P/+/P/+/P/+/P/+/P/+/P/+/P/+/P/+/P/+/P/+/P/+/P/+/P/+/P/+/P/+/P/+/P/+/P/+/P/+/P/+/P/+/P/+/P/+/P/+/P/+/P/+/P/+/P/+/P/+/P/+/P/+/P/+/P/+/P/+/P/+/P/+/P/+/P/+T2dnUwAAAHcBAAAAAACaM4NWAwAAAF9UT98yAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwMDAwP8//78//78//78//78//78//78//78//78//78//78//78//78//78//78//78//78//78//78//78//78//78//78//78//78//78//78//78//78//78//78//78//78//78//78//78//78//78//78//78//78//78//78//78//78//78//78//78//78//78//5PZ2dTAAQ4eAEAAAAAAJozg1YEAAAAQg7RfwED/P/+',
  'base64',
)

// Two seconds of silent 8 kHz mono FLAC generated with ffmpeg (anullsrc).
// STREAMINFO is followed by a final Vorbis comment block with UTF-8 tags.
const silent = Buffer.from(
  'ZkxhQwAAACIEAAQAAAAAAAgVAfQA8AAAPoAAAAAAAAAAAAAAAAAAAAAAhAAAYA0AAABMYXZmNjMuMTYuMTAwBAAAAAoAAAB0aXRsZT1EZW1vEAAAAGFydGlzdD3mvJTlpY/ogIUMAAAAYWxidW096K+V6Z+zFQAAAGVuY29kZXI9TGF2ZjYzLjE2LjEwMP/4pAgAwQAAANp2//ikCAHGAAAAtg7/+KQIAs8AAAAChv/4pAgDyAAAAG7+//ikCATdAAAA65P/+KQIBdoAAACH6//4pAgG0wAAADNj//ikCAfUAAAAXxv/+KQICPkAAAC5vP/4pAgJ/gAAANXE//ikCAr3AAAAYUz/+KQIC/AAAAANNP/4pAgM5QAAAIhZ//ikCA3iAAAA5CH/+KQIDusAAABQqf/4dAgPAn+CAAAAqBw=',
  'base64',
)

export function silentFlac(png) {
  if (!png) return silent
  // Insert a front-cover PICTURE block just before the comments.
  const block = Buffer.alloc(45)
  block[0] = 6
  block.writeUIntBE(41 + png.length, 1, 3)
  block.writeUInt32BE(3, 4)
  block.writeUInt32BE(9, 8)
  block.write('image/png', 12)
  if (png.length >= 24) png.copy(block, 25, 16, 24)
  block.writeUInt32BE(24, 33)
  block.writeUInt32BE(png.length, 41)
  return Buffer.concat([silent.subarray(0, 42), block, png, silent.subarray(42)])
}
