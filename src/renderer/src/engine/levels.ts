import { ALL_FORMATS, AudioBufferSink, Input, UrlSource } from 'mediabunny'
import { LEVEL_RATE } from './silence'

/**
 * Loudness envelope of an audio file: dB (RMS of all channels) per 10 ms window, in the file's
 * own time. Decoded on this machine with WebCodecs; one hour of audio takes a few seconds.
 */
export async function measureLevels(url: string, onProgress?: (p: number) => void, signal?: AbortSignal): Promise<Float32Array> {
  const input = new Input({ formats: ALL_FORMATS, source: new UrlSource(url) })
  try {
    const track = await input.getPrimaryAudioTrack()
    if (!track) return new Float32Array(0)
    const duration = await input.computeDuration()
    let sums = new Float64Array(Math.ceil(duration * LEVEL_RATE) + 2)
    let counts = new Uint32Array(sums.length)
    const grow = (n: number): void => {
      if (n <= sums.length) return
      const s = new Float64Array(n * 2)
      s.set(sums)
      const c = new Uint32Array(n * 2)
      c.set(counts)
      sums = s
      counts = c
    }
    let maxWin = 0
    let lastReport = 0
    for await (const { buffer, timestamp } of new AudioBufferSink(track).buffers()) {
      if (signal?.aborted) throw new DOMException('aborted', 'AbortError')
      const sr = buffer.sampleRate
      const perWin = sr / LEVEL_RATE
      const chans: Float32Array[] = []
      for (let c = 0; c < buffer.numberOfChannels; c++) chans.push(buffer.getChannelData(c))
      const first = Math.max(0, timestamp) * sr
      const lastWin = Math.floor((first + buffer.length) / perWin) + 1
      grow(lastWin + 1)
      for (let i = 0; i < buffer.length; i++) {
        let v = 0
        for (const ch of chans) v += ch[i] * ch[i]
        const w = Math.floor((first + i) / perWin)
        sums[w] += v / chans.length
        counts[w]++
      }
      if (lastWin > maxWin) maxWin = lastWin
      if (onProgress && duration > 0 && timestamp - lastReport > 5) {
        lastReport = timestamp
        onProgress(Math.min(1, timestamp / duration))
      }
    }
    const n = Math.min(maxWin, sums.length)
    const out = new Float32Array(n)
    for (let w = 0; w < n; w++) out[w] = counts[w] ? 10 * Math.log10(sums[w] / counts[w] + 1e-10) : -100
    onProgress?.(1)
    return out
  } finally {
    input.dispose()
  }
}
