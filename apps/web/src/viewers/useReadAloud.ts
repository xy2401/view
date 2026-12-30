import { useEffect, useEffectEvent, useState } from 'react'

export function useReadAloud(voiceURI: string, settings: boolean) {
  const synth = window.speechSynthesis
  const supported = !!synth && typeof SpeechSynthesisUtterance !== 'undefined'
  // An empty list means discovery timed out. Until then, the result is unknown.
  const [voices, setVoices] = useState<SpeechSynthesisVoice[]>()
  const [lines, setLines] = useState<string[]>()
  const [unavailable, setUnavailable] = useState(false)
  const waiting = !!lines && !voices
  const checkingSettings = settings && !voices && !lines

  function refresh() {
    const local = synth.getVoices().filter((voice) => voice.localService)
    setVoices(local.length ? local : undefined)
    if (local.length) setUnavailable(false)
    return local.length
  }
  useEffect(() => {
    if (!supported) return
    // The first call often just starts the browser's asynchronous voice discovery.
    synth.addEventListener('voiceschanged', refresh)
    refresh()
    return () => synth.removeEventListener('voiceschanged', refresh)
  }, [supported, synth])

  useEffect(() => {
    if (!supported || (!waiting && !checkingSettings)) return
    // Some engines populate getVoices() without firing voiceschanged.
    let retries = 20
    const timer = window.setInterval(() => {
      if (refresh() || --retries > 0) return
      clearInterval(timer)
      setVoices([])
      if (waiting) {
        setLines(undefined)
        setUnavailable(true)
      }
    }, 200)
    return () => clearInterval(timer)
  }, [supported, synth, waiting, checkingSettings])

  function stop() {
    setLines(undefined)
    setUnavailable(false)
  }
  function start(text: string) {
    const sentences = text.match(/[^。！？\n.!?]{1,180}[。！？.!?]?/gu)?.filter((s) => s.trim())
    if (!sentences?.length) return
    refresh()
    setUnavailable(false)
    setLines(sentences)
  }

  // Read the latest preference at sentence boundaries without restarting the chapter.
  const chooseVoice = useEffectEvent((language: string) =>
    voices?.find((voice) => voice.voiceURI === voiceURI) ??
    voices?.find((voice) => voice.lang.toLowerCase().startsWith(language)) ?? voices?.[0],
  )
  useEffect(() => {
    if (!lines || waiting) return
    const language = /[\u4e00-\u9fff]/.test(lines.slice(0, 6).join('')) ? 'zh' : 'en'
    let canceled = false
    let index = 0
    const speak = () => {
      if (canceled) return
      if (index >= lines.length) return stop()
      const voice = chooseVoice(language)
      if (!voice) return stop()
      const speech = new SpeechSynthesisUtterance(lines[index++])
      speech.voice = voice
      speech.lang = voice.lang
      speech.onend = speak
      speech.onerror = () => { if (!canceled) stop() }
      synth.speak(speech)
    }
    speak()
    return () => {
      canceled = true
      synth.cancel()
    }
  }, [synth, lines, waiting])

  return { supported, voices, speaking: !!lines, waiting, unavailable, start, stop }
}
