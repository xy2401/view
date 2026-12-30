import type { Entry } from './types'

export const subtitleExtensions = '.srt,.vtt,.ass,.ssa,.lrc'
const formats = new Set(subtitleExtensions.split(','))
const languages: [RegExp, string, string][] = [
  [/(?:^|[._ -])(?:zh[-_]?(?:tw|hk|hant)|cht|tc|繁体|繁中)(?:[._ -]|$)/i, 'zh-Hant', '繁中'],
  [/(?:^|[._ -])(?:zh(?:[-_]?(?:cn|hans))?|chs|sc|chinese|简中|简体)(?:[._ -]|$)/i, 'zh-Hans', '中文'],
  [/(?:^|[._ -])(?:en|eng|english|英文|英语)(?:[._ -]|$)/i, 'en', 'English'],
  [/(?:^|[._ -])(?:ja|jp|jpn|japanese|日文|日语)(?:[._ -]|$)/i, 'ja', '日本語'],
  [/(?:^|[._ -])(?:ko|kor|korean|韩文|韩语)(?:[._ -]|$)/i, 'ko', '한국어'],
  [/(?:^|[._ -])(?:fr|fra|fre|french|法语)(?:[._ -]|$)/i, 'fr', 'Français'],
  [/(?:^|[._ -])(?:de|deu|ger|german|德语)(?:[._ -]|$)/i, 'de', 'Deutsch'],
  [/(?:^|[._ -])(?:es|spa|spanish|西语)(?:[._ -]|$)/i, 'es', 'Español'],
  [/(?:^|[._ -])(?:ru|rus|russian|俄语)(?:[._ -]|$)/i, 'ru', 'Русский'],
]

export const captionLanguages = languages.map(([, code, label]) => ({ code, label }))

const stem = (name: string) =>
  name
    .replace(/\.[^.]+$/, '')
    .normalize()
    .toLowerCase()

// Entries are siblings from one listing, including when DAV playback URLs have no filename.
export function subtitleChoices(name: string, entries: Entry[]) {
  const base = stem(name)
  return entries
    .flatMap((entry) => {
      if (
        entry.directory ||
        !formats.has(entry.name.slice(entry.name.lastIndexOf('.')).toLowerCase())
      )
        return []
      const other = stem(entry.name)
      const suffix = other.startsWith(base) ? other.slice(base.length) : ''
      const match = languages.find(([pattern]) => pattern.test(suffix || other))
      const language = match?.[1]
      // A separator matters here. Episode 1 must never pick Episode 10's subtitles.
      const rank =
        other === base
          ? 0
          : /^[._ \-[(]/.test(suffix)
            ? language?.startsWith('zh-')
              ? 1
              : 2
            : 3
      return [{ ...entry, language, label: match ? match[2] + ' · ' + entry.name : entry.name, rank }]
    })
    .sort((a, b) => a.rank - b.rank || a.name.localeCompare(b.name))
}

type Cue = { start: number; end: number; text: string }

function seconds(stamp: string) {
  if (!/^(?:\d+:)?\d{1,2}:\d{2}(?:[.,]\d+)?$/.test(stamp)) return NaN
  return stamp
    .replace(',', '.')
    .split(':')
    .reduce((total, part) => total * 60 + Number(part), 0)
}

function dialogue(lines: string[]): Cue[] {
  let columns = 'layer,start,end,style,name,marginl,marginr,marginv,effect,text'.split(',')
  let events = false
  const cues: Cue[] = []
  for (const raw of lines) {
    const line = raw.trim()
    if (line.startsWith('[')) events = /^\[events\]$/i.test(line)
    if (!events) continue
    if (/^format:/i.test(line))
      columns = line
        .slice(7)
        .toLowerCase()
        .split(',')
        .map((s) => s.trim())
    if (!/^dialogue:/i.test(line)) continue
    const fields = line.slice(9).split(',')
    const time = (key: string) => seconds(fields[columns.indexOf(key)]?.trim() ?? '')
    const text = fields
      .slice(columns.indexOf('text'))
      .join(',')
      .replace(/\{[^}]*\}/g, '')
      .replace(/\\[Nn]/g, '\n')
      .replace(/\\h/g, ' ')
      .trim()
    cues.push({ start: time('start'), end: time('end'), text })
  }
  return cues
}

function lyrics(lines: string[]): Cue[] {
  const stamps = /\[(\d+:\d{2}(?:\.\d+)?)\]/g
  const rows = lines
    .flatMap((line) => {
      const text = line.replace(stamps, '').trim()
      return Array.from(line.matchAll(stamps), (match) => ({ start: seconds(match[1]), text }))
    })
    .sort((a, b) => a.start - b.start)
  return rows.map((row, i) => ({ ...row, end: rows[i + 1]?.start ?? row.start + 5 }))
}

export function parseSubtitles(name: string, raw: string): Cue[] {
  const text = raw.replace(/\r\n?/g, '\n').trim()
  let cues: Cue[]
  if (/\.(ass|ssa)$/i.test(name)) cues = dialogue(text.split('\n'))
  else if (/\.lrc$/i.test(name)) cues = lyrics(text.split('\n'))
  else
    cues = text.split(/\n[ \t]*\n+/).flatMap((block) => {
      if (/^(NOTE|STYLE|REGION)(\s|$)/.test(block)) return []
      const lines = block.split('\n')
      const index = lines.findIndex((line) => line.includes('-->'))
      if (index < 0) return []
      const [start, end] = lines[index].split('-->').map((s) => seconds(s.trim().split(/\s/)[0]))
      return [
        {
          start,
          end,
          text: lines
            .slice(index + 1)
            .join('\n')
            .trim(),
        },
      ]
    })
  const valid = cues.filter(
    (cue) => cue.text && cue.start >= 0 && Number.isFinite(cue.end) && cue.end > cue.start,
  )
  if (!valid.length) throw new Error('没有找到有效的字幕时间轴。')
  return valid
}

export async function readSubtitles(source: File | Entry, signal: AbortSignal) {
  let bytes: ArrayBuffer
  if ('url' in source) {
    const response = await fetch(source.url, { signal })
    if (!response.ok) throw new Error('无法读取字幕（HTTP ' + response.status + '）。')
    bytes = await response.arrayBuffer()
  } else bytes = await source.arrayBuffer()
  signal.throwIfAborted()
  const [a, b] = new Uint8Array(bytes, 0, Math.min(bytes.byteLength, 2))
  let text: string
  try {
    const encoding =
      a === 255 && b === 254 ? 'utf-16le' : a === 254 && b === 255 ? 'utf-16be' : 'utf-8'
    text = new TextDecoder(encoding, { fatal: true }).decode(bytes)
  } catch {
    text = new TextDecoder('gb18030').decode(bytes)
  }
  return parseSubtitles(source.name, text)
}
