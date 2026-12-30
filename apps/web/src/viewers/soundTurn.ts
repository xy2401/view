export function soundThreshold(value: unknown) {
  return typeof value === 'number' && Number.isInteger(value) && value >= 10 && value <= 90 ? value : 50
}

// Map -72..0 dBFS to the same 0..100 scale used by the meter and threshold.
export function soundLevel(samples: Float32Array) {
  let power = 0
  for (let i = 0; i < samples.length; i++) power += samples[i] ** 2
  const db = 10 * Math.log10(power / samples.length)
  return Math.max(0, Math.min(100, (db + 72) * 100 / 72))
}

// A second syllable or a sustained noise must not keep turning pages.
export function soundTrigger(threshold: number) {
  let quietSince: number | undefined
  let armed = false
  let lastTurn = -Infinity
  return (level: number, now: number) => {
    if (level < threshold - 6) {
      quietSince ??= now
      if (now - quietSince >= 250) armed = true
    } else quietSince = undefined
    if (!armed || level < threshold) return false
    armed = false
    if (now - lastTurn < 1000) return false
    lastTurn = now
    return true
  }
}

export async function openSoundMeter(signal: AbortSignal, ended: () => void) {
  // Resume in the click handler while user activation is still available on iOS.
  const context = new AudioContext()
  signal.addEventListener('abort', () => void context.close().catch(() => {}), { once: true })
  const request = navigator.mediaDevices.getUserMedia({
    audio: { autoGainControl: false, noiseSuppression: false },
    video: false,
  }).then((stream) => {
    const release = () => stream.getTracks().forEach((track) => track.stop())
    // A system permission prompt can outlive the reader that opened it.
    if (signal.aborted) release()
    else signal.addEventListener('abort', release, { once: true })
    return stream
  })
  const [stream] = await Promise.all([request, context.resume()])
  if (signal.aborted) return
  const track = stream.getAudioTracks()[0]
  if (!track || track.readyState === 'ended') throw new Error('Microphone unavailable')
  track.addEventListener('ended', ended, { signal })
  const analyser = context.createAnalyser()
  analyser.fftSize = 2048
  const samples = new Float32Array(analyser.fftSize)
  // Never connect the microphone to speakers or record the stream.
  context.createMediaStreamSource(stream).connect(analyser)
  return {
    level() {
      analyser.getFloatTimeDomainData(samples)
      return soundLevel(samples)
    },
  }
}
