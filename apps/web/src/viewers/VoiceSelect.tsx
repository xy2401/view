import { AppSelect } from '../AppSelect'

export function VoiceSelect({ label, value, voices, supported, change }: {
  label: string
  value: string
  voices?: SpeechSynthesisVoice[]
  supported: boolean
  change: (uri: string) => void
}) {
  const selected = voices?.find((voice) => voice.voiceURI === value)
  const status = !supported ? '不支持朗读' : !voices ? '正在加载…' : !voices.length ? '暂无本机语音' : ''
  const automatic = !value && status ? status : '自动选择'
  return (
    <AppSelect aria-label={label} title={selected?.name || value || '按正文语言自动选择本机语音'}
      value={value} disabled={!value && !voices?.length} onChange={(event) => change(event.target.value)}>
      {/* Chromium clones a selected option for the closed picker. Replace it
          when discovery changes the label without changing its value. */}
      <option key={automatic} value="">{automatic}</option>
      {value && !selected && <option key={status} value={value} disabled>{value}（{status || '暂不可用'}）</option>}
      {voices?.map((voice) => (
        <option key={voice.voiceURI} value={voice.voiceURI}>{voice.name}（{voice.lang}）</option>
      ))}
    </AppSelect>
  )
}
