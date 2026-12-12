import assert from 'node:assert/strict'
import { test } from 'node:test'
import { parseSubtitles, subtitleChoices, readSubtitles } from './subtitles.ts'

test('exact match, language suffix and unrelated subtitles stay distinct', () => {
  const names = ['Ep10.srt', 'Ep1.en.vtt', 'Ep1.zh-TW.ass', 'ep1.SRT', 'Ep1.txt']
  const options = subtitleChoices(
    'EP1.webm',
    names.map((name) => ({ name, url: name, directory: false })),
  )
  assert.deepEqual(
    options.map((s) => s.name),
    [names[3], names[2], names[1], names[0]],
  )
  assert.match(options[1].label, /繁中/)
  assert.equal(options.at(-1).rank, 3)
})

test('SRT, VTT and ASS/SSA retain timing, line breaks and dialogue commas', () => {
  const expected = [{ start: 1.25, end: 3.5, text: 'hello,\nworld' }]
  assert.deepEqual(
    parseSubtitles('a.srt', '1\r\n00:00:01,250 --> 00:00:03,500\r\nhello,\r\nworld'),
    expected,
  )
  assert.deepEqual(
    parseSubtitles('a.vtt', 'WEBVTT\n\nfirst\n00:01.250 --> 00:03.500 align:start\nhello,\nworld'),
    expected,
  )
  for (const ext of ['ass', 'ssa']) {
    assert.deepEqual(
      parseSubtitles(
        'a.' + ext,
        '[Events]\nFormat: Start, End, Text\nDialogue: 0:00:01.25,0:00:03.50,{\\an8}hello,\\Nworld',
      ),
      expected,
    )
  }
  assert.throws(() => parseSubtitles('error.srt', '<html>Not found</html>'), /时间轴/)
})

test('local lyrics support multiple timestamps and Chinese legacy encoding', async () => {
  const file = new File(['[00:02.50][00:04]', new Uint8Array([0xd6, 0xd0])], 'song.lrc')
  assert.deepEqual(await readSubtitles(file, new AbortController().signal), [
    { start: 2.5, end: 4, text: '中' },
    { start: 4, end: 9, text: '中' },
  ])
})
