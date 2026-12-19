import { mediaTags, type MediaTags } from '../../../desktop/src/sharing/media-tags.mjs'
import { MiB, readRange } from './boundedFile'
import { pickedFile } from './browserFiles'
import { jpegEncoding, webpEncoding } from './imageHeader'
import type { Entry } from './types'

export type DetailFields = Record<string, string | number | undefined | null | false>
export type ReportDetails = (fields: DetailFields) => void
export type PlaybackInfo = { duration: number; width?: number; height?: number }

export function dimensions(width: number, height: number): DetailFields {
  let a = width, b = height
  while (b) [a, b] = [b, a % b]
  const ratio = a && width / a <= 100 && height / a <= 100
    ? width / a + ':' + height / a
    : Number((width / height).toFixed(3)) + ':1'
  return { 分辨率: width + ' × ' + height, 宽高比: ratio }
}

export function rate(value?: number) {
  if (!value || !Number.isFinite(value) || value < 0) return
  return value >= 1e6 ? Number((value / 1e6).toFixed(2)) + ' Mbps'
    : Number((value / 1000).toFixed(1)) + ' kbps'
}

const proRes = new Map([
  ['apco', '422 Proxy'], ['apcs', '422 LT'], ['apcn', '422'], ['apch', '422 HQ'],
  ['ap4h', '4444'], ['ap4x', '4444 XQ'],
])

function videoCodec(name?: string) {
  if (!name) return
  const id = name.replace(/^<|>$/g, '')
  if (/^(avc1|avc3)$/i.test(id)) return 'H.264 (' + id + ')'
  if (/^(hvc1|hev1)$/i.test(id)) return 'H.265 (' + id + ')'
  const profile = proRes.get(id.toLowerCase())
  if (profile) return 'Apple ProRes ' + profile + ' (' + id + ')'
  return id
}

export function mediaFields(tags: MediaTags, video: boolean): DetailFields {
  const channels = tags.channels
  return {
    容器格式: tags.container === 'qt' ? 'QuickTime (MOV)' : tags.container,
    ...(video && {
      视频编码: videoCodec(tags.videoCodec),
      帧率: tags.frameRate && Number(tags.frameRate.toFixed(3)) + ' fps',
      视频码率: rate(tags.videoBitrate),
      音轨数: tags.audioTracks,
    }),
    音频编码: tags.codec,
    ...(video ? { 音频码率: rate(tags.bitrate) } : { 码率: rate(tags.bitrate) }),
    采样率: tags.sampleRate && tags.sampleRate / 1000 + ' kHz',
    声道: channels === 1 ? '单声道' : channels === 2 ? '立体声（2 声道）' : channels && channels + ' 声道',
    位深: tags.bits && tags.bits + ' bit',
    音频压缩: tags.lossless === true ? '无损' : tags.lossless === false ? '有损' : undefined,
    总码率: (video || !tags.bitrate) && rate(tags.overallBitrate),
    标题: tags.title,
    艺术家: tags.artist,
    专辑: tags.album,
    专辑艺术家: tags.albumArtist,
    曲序: tags.track,
    碟号: tags.disc,
    年份: tags.year,
    流派: tags.genre,
    作曲: tags.composer,
    编码器: tags.encoder,
  }
}

// MP4/MOV indexes can be at the end. Buffer small adjacent reads, with a hard
// limit on both bytes and requests even for damaged or very fragmented files.
export async function readMediaMetadata(
  entry: Entry, signal: AbortSignal, skipCovers: boolean, prefix?: Uint8Array,
) {
  const file = pickedFile(entry.url)
  const size = file?.size ?? entry.size
  if (!size || !Number.isSafeInteger(size) || size < 0 || (entry.archiveMember && !entry.archiveStored)) return
  const { parseBlob } = await import('music-metadata')
  signal.throwIfAborted()
  const limit = (skipCovers ? 4 : 24) * MiB
  let remaining = limit, requests = skipCovers ? 16 : 32, reads = 8192
  let start = 0
  let bytes = prefix ?? new Uint8Array()
  const source = {
    size, type: '',
    slice(offset: number, end: number) {
      return {
        async arrayBuffer() {
          signal.throwIfAborted()
          if (--reads < 0 || !Number.isSafeInteger(offset) || !Number.isSafeInteger(end) ||
              offset < 0 || end < offset || end > size) throw new Error('媒体索引无效')
          if (offset < start || end > start + bytes.length) {
            const length = Math.min(size - offset, Math.max(64 * 1024, end - offset))
            remaining -= length
            if (--requests < 0 || remaining < 0) throw new Error('媒体索引超出读取上限')
            start = offset
            bytes = file
              ? new Uint8Array(await file.slice(offset, offset + length).arrayBuffer())
              : (await readRange(entry, offset, length, signal)).bytes
          }
          return bytes.slice(offset - start, end - start).buffer
        },
      }
    },
  }
  return parseBlob(source as Blob, {
    skipCovers, maxMemoryAllocation: limit, maxMetadataEntries: 4096,
  })
}

type VideoInfo = { fields: DetailFields; duration?: number; video: boolean; audio: boolean }
const videoIndex = new WeakMap<Entry, VideoInfo>()

// The decoder fallback and the details panel can need the same tail index.
export async function readVideoInfo(entry: Entry, signal: AbortSignal, prefix?: Uint8Array) {
  const saved = videoIndex.get(entry)
  if (saved) return saved
  const metadata = await readMediaMetadata(entry, signal, true, prefix)
  if (!metadata) return
  const track = metadata.format.trackInfo.find((track) => track.video)
  const width = track?.video?.pixelWidth, height = track?.video?.pixelHeight
  const tags = mediaTags(metadata)
  const info = {
    video: !!track,
    audio: !!tags.audioTracks,
    duration: track?.duration ?? metadata.format.duration,
    fields: {
      ...(width && height && dimensions(width, height)),
      ...mediaFields(tags, true),
    },
  }
  videoIndex.set(entry, info)
  return info
}

function pixelDensity(tags: Record<string, number>, inchUnit: number) {
  const { XResolution: x, YResolution: y, ResolutionUnit: unit } = tags
  if (!(x > 0 && y > 0 && Number.isFinite(x) && Number.isFinite(y))) return
  // JFIF uses 1/2 for inches/cm, TIFF uses 2/3. Unitless values only describe aspect.
  const factor = unit === inchUnit ? 1 : unit === inchUnit + 1 ? 2.54 : 0
  if (!factor) return
  const horizontal = Number((x * factor).toFixed(2))
  const vertical = Number((y * factor).toFixed(2))
  return (horizontal === vertical ? horizontal : horizontal + ' × ' + vertical) + ' ppi'
}

const orientations = [
  '', '正常', '水平镜像', '旋转 180°', '垂直镜像', '沿主对角线翻转',
  '顺时针 90°', '沿副对角线翻转', '逆时针 90°',
]

async function imageTags(bytes: Uint8Array, signal: AbortSignal): Promise<DetailFields> {
  const { parse } = await import('exifr')
  signal.throwIfAborted()
  const tags = await parse(bytes, {
    gps: false, ifd1: false, interop: false, reviveValues: false, translateValues: false,
    mergeOutput: false, jfif: true, icc: true,
    ifd0: { pick: ['Make', 'Model', 'Orientation', 'Software', 'XResolution', 'YResolution', 'ResolutionUnit'] },
    exif: { pick: [
      'DateTimeOriginal', 'LensModel', 'FNumber', 'ExposureTime', 'ISO', 'FocalLength',
      'FocalLengthIn35mmFormat', 'ColorSpace', 'ExposureCompensation', 'WhiteBalance',
    ] },
  })
  if (!tags) return {}
  const { ifd0 = {}, exif = {}, icc = {}, jfif = {} } = tags
  const exposure = exif.ExposureTime
  const version = jfif.JFIFVersion
  const description = icc.ProfileDescription ?? icc.ProfileDescriptionML
  const profile = Array.isArray(description)
    ? (description.find((v) => v?.lang === 'zh') ?? description[0])?.text
    : description
  return {
    'ICC 配置': typeof profile === 'string' ? profile : undefined,
    色彩空间: exif.ColorSpace === 1 && profile !== 'sRGB' ? 'sRGB' : undefined,
    像素密度: pixelDensity(ifd0, 2) ?? pixelDensity(jfif, 1),
    'JFIF 版本': version ? (version >> 8) + '.' + String(version & 255).padStart(2, '0') : undefined,
    'EXIF 方向': orientations[ifd0.Orientation],
    拍摄时间: typeof exif.DateTimeOriginal === 'string'
      ? exif.DateTimeOriginal.replace(/^(\d{4}):(\d\d):(\d\d)/, '$1-$2-$3') : undefined,
    相机: ifd0.Model || ifd0.Make,
    镜头: exif.LensModel,
    焦距: exif.FocalLength > 0 && exif.FocalLength + ' mm',
    等效焦距: exif.FocalLengthIn35mmFormat > 0 && exif.FocalLengthIn35mmFormat + ' mm',
    光圈: exif.FNumber > 0 && 'f/' + exif.FNumber,
    曝光时间: exposure > 0 && (exposure < 0.5 ? '1/' + Math.round(1 / exposure) : exposure) + ' s',
    曝光补偿: Number.isFinite(exif.ExposureCompensation) && Number(exif.ExposureCompensation.toFixed(2)) + ' EV',
    ISO: exif.ISO,
    白平衡: ['自动', '手动'][exif.WhiteBalance],
    处理软件: ifd0.Software,
  }
}

export async function imageFields(entry: Entry, signal: AbortSignal, prefix?: Uint8Array): Promise<DetailFields> {
  const file = pickedFile(entry.url)
  const length = Math.min(file?.size ?? entry.size ?? 0, 128 * 1024)
  const canRead = !entry.archiveMember || entry.archiveStored
  const read = async (start: number, end: number) => file
    ? new Uint8Array(await file.slice(start, end).arrayBuffer())
    : (await readRange(entry, start, end - start, signal)).bytes
  let bytes = prefix
  if (!bytes && canRead && length > 0) bytes = await read(0, Math.min(length, 4096))
  if (!bytes) return {}
  const signature = String.fromCharCode(...bytes.subarray(0, 12))
  if (signature.startsWith('\x89PNG') && bytes.length >= 26) {
    const color = ['灰度', '', 'RGB', '索引色', '灰度 + Alpha', '', 'RGBA'][bytes[25]]
    return {
      图片格式: 'PNG', 色彩模式: color, 通道位深: bytes[24] + ' bit',
      图像压缩: bytes[26] === 0 ? '无损（Deflate）' : undefined,
      扫描方式: ['非隔行', 'Adam7 隔行'][bytes[28]],
    }
  }
  if (signature.startsWith('GIF8')) return { 图片格式: signature.slice(0, 6), 编码方式: 'LZW', 色彩模式: '索引色' }
  const jpeg = signature.startsWith('\xff\xd8\xff')
  const webp = signature.startsWith('RIFF') && signature.endsWith('WEBP')
  const tiff = /^(II\x2a\x00|MM\x00\x2a)/.test(signature)
  if (!jpeg && !webp && !tiff) return {}
  const encoding = jpeg ? jpegEncoding : webp ? webpEncoding : undefined
  let frame = encoding?.(bytes)
  if (!frame && length > bytes.length && canRead) {
    // Reuse the signature probe, even for remote files and Store archive members.
    const rest = await read(bytes.length, length).catch(() => undefined)
    signal.throwIfAborted()
    if (rest) {
      const header = new Uint8Array(length)
      header.set(bytes)
      header.set(rest, bytes.length)
      bytes = header
      frame = encoding?.(bytes)
    }
  }
  return {
    图片格式: jpeg ? 'JPEG' : webp ? 'WebP' : 'TIFF',
    ...frame,
    ...(!webp && await imageTags(bytes, signal).catch(() => ({}))),
  }
}
