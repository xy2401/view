// Supply a real Web Audio stream without opening the system microphone or speakers.
export function mockMicrophone() {
  window.micRequests = []
  navigator.mediaDevices.getUserMedia = async (constraints) => {
    window.micRequests.push(constraints)
    const audio = new AudioContext()
    const tone = audio.createOscillator()
    const gain = audio.createGain()
    const output = audio.createMediaStreamDestination()
    gain.gain.value = 0
    tone.connect(gain).connect(output)
    tone.start()
    await audio.resume()
    window.sound = (volume) => { gain.gain.value = volume }
    window.track = output.stream.getAudioTracks()[0]
    return output.stream
  }
}

export async function turnBySound(page, scope = page) {
  await scope.getByRole('button', { name: '语音翻页', exact: true }).click()
  const settings = page.getByRole('dialog', { name: '语音翻页' })
  await settings.getByRole('button', { name: '开启麦克风' }).click()
  await settings.getByRole('button', { name: '开始翻页' }).click()
  // Leave a quiet interval before the leading edge of the tone.
  await page.waitForTimeout(550)
  await page.evaluate(() => window.sound(0.8))
}
