import type { Program } from './program'

/**
 * The exported sound, built block by block in output time: the recorded tracks (microphone,
 * computer sound) placed where the kept parts of the recording play, with a short fade at every
 * cut, plus background music that ducks under the voice. Everything is planar stereo at MIX_RATE.
 */

export const MIX_RATE = 48000

/** Decoded audio of one track, in the track's own time. */
export interface PcmChunk {
  /** First sample, in samples at MIX_RATE from the track's start. */
  start: number
  /** Planar stereo, same length. */
  ch: [Float32Array, Float32Array]
}

export interface PcmSource {
  next(): Promise<PcmChunk | null>
  close?(): Promise<void> | void
}

/** Planar stereo copy at MIX_RATE of decoded channels (mono is doubled; other rates resampled). */
export function toStereo(channels: Float32Array[], sampleRate: number): [Float32Array, Float32Array] {
  const l0 = channels[0] ?? new Float32Array(0)
  const r0 = channels[1] ?? l0
  if (sampleRate === MIX_RATE) return [l0.slice(), r0.slice()]
  const n = Math.max(0, Math.round((l0.length * MIX_RATE) / sampleRate))
  const l = new Float32Array(n)
  const r = new Float32Array(n)
  const k = sampleRate / MIX_RATE
  for (let i = 0; i < n; i++) {
    const x = i * k
    const i0 = Math.min(l0.length - 1, Math.floor(x))
    const i1 = Math.min(l0.length - 1, i0 + 1)
    const f = x - i0
    l[i] = l0[i0] + (l0[i1] - l0[i0]) * f
    r[i] = r0[i0] + (r0[i1] - r0[i0]) * f
  }
  return [l, r]
}

/** Reads a track forward: requests must not go back in time (the program only moves forward). */
export class TrackReader {
  private chunks: PcmChunk[] = []
  private done = false

  constructor(private src: PcmSource) {}

  private end(): number {
    const c = this.chunks[this.chunks.length - 1]
    return c ? c.start + c.ch[0].length : -Infinity
  }

  /** Adds gain × samples [from, from + n) of the track to out[o .. o + n). */
  async mixInto(out: [Float32Array, Float32Array], o: number, from: number, n: number, gain: number, fade?: (i: number) => number): Promise<void> {
    const to = from + n
    while (!this.done && this.end() < to) {
      const c = await this.src.next()
      if (!c) this.done = true
      else if (c.ch[0].length) this.chunks.push(c)
    }
    // forget what lies before the request
    while (this.chunks.length && this.chunks[0].start + this.chunks[0].ch[0].length <= from) this.chunks.shift()
    for (const c of this.chunks) {
      const len = c.ch[0].length
      const a = Math.max(from, c.start)
      const b = Math.min(to, c.start + len)
      if (b <= a) continue
      const [cl, cr] = c.ch
      const [ol, or] = out
      for (let s = a; s < b; s++) {
        const i = s - from
        const g = fade ? gain * fade(i) : gain
        ol[o + i] += cl[s - c.start] * g
        or[o + i] += cr[s - c.start] * g
      }
    }
  }

  async close(): Promise<void> {
    await this.src.close?.()
  }
}

export interface MixVoice {
  reader: TrackReader
  /** Seconds the track started after the screen (track time = recording time − offset). */
  offset: number
  gain: number
  /** This voice drives the ducking of the music. */
  sidechain: boolean
}

export interface MixMusic {
  ch: [Float32Array, Float32Array]
  volume: number
  duck: boolean
  loop: boolean
}

const CUT_FADE = Math.round(0.008 * MIX_RATE)
const MUSIC_FADE_IN = 0.6
const MUSIC_FADE_OUT = 2.5
/** Music level while the coach speaks, relative to its own volume. */
export const DUCK_LEVEL = 0.22
const DUCK_THRESHOLD = 0.012 // ≈ −38 dBFS RMS: speech
const DUCK_ATTACK = 0.06
const DUCK_RELEASE = 0.5
const DUCK_HOLD = 0.35
const WIN = Math.round(0.01 * MIX_RATE)

export class AudioMixer {
  /** Output samples already produced. */
  produced = 0
  readonly totalFrames: number
  private duck = 1
  private holdLeft = 0

  constructor(
    private program: Program,
    private voices: MixVoice[],
    private music: MixMusic | null
  ) {
    this.totalFrames = Math.round(program.total * MIX_RATE)
  }

  get hasSound(): boolean {
    return this.voices.length > 0 || !!this.music
  }

  /** The next n output samples (fewer at the end), or null when everything was produced. */
  async next(n: number): Promise<[Float32Array, Float32Array] | null> {
    const f0 = this.produced
    const count = Math.min(n, this.totalFrames - f0)
    if (count <= 0) return null
    const out: [Float32Array, Float32Array] = [new Float32Array(count), new Float32Array(count)]
    const side: [Float32Array, Float32Array] | null =
      this.music?.duck && this.voices.some((v) => v.sidechain) ? [new Float32Array(count), new Float32Array(count)] : null
    await this.mixVoices(out, side, f0, count)
    if (this.music) this.mixMusic(out, side, f0, count)
    this.produced += count
    return out
  }

  private async mixVoices(
    out: [Float32Array, Float32Array],
    side: [Float32Array, Float32Array] | null,
    f0: number,
    count: number
  ): Promise<void> {
    const p = this.program
    const e = p.edit
    const f1 = f0 + count
    for (const v of this.voices) {
      // each voice into its own buffer: added to the mix, and to the sidechain when it speaks
      const buf: [Float32Array, Float32Array] = side && v.sidechain ? [new Float32Array(count), new Float32Array(count)] : out
      for (let k = 0; k < e.kept.length; k++) {
        const r = e.kept[k]
        const segStart = Math.round((p.intro + e.outStart[k]) * MIX_RATE)
        const segLen = Math.round((r.end - r.start) * MIX_RATE)
        const a = Math.max(f0, segStart)
        const b = Math.min(f1, segStart + segLen)
        if (b <= a) continue
        const fadeIn = r.start > 1e-6
        const fadeOut = r.end < e.duration - 1e-6
        const base = a - segStart // position inside the kept part
        const from = Math.round(r.start * MIX_RATE) + base - Math.round(v.offset * MIX_RATE)
        // a track that started late has nothing before its own time zero
        const skip = Math.max(0, -from)
        if (skip >= b - a) continue
        const fade =
          e.hasCuts && (fadeIn || fadeOut)
            ? (i: number): number => {
                const pos = base + skip + i
                let g = 1
                if (fadeIn && pos < CUT_FADE) g = Math.min(g, pos / CUT_FADE)
                if (fadeOut && segLen - pos < CUT_FADE) g = Math.min(g, (segLen - pos) / CUT_FADE)
                return Math.max(0, g)
              }
            : undefined
        await v.reader.mixInto(buf, a - f0 + skip, from + skip, b - a - skip, v.gain, fade)
      }
      if (buf !== out) {
        for (let c = 0; c < 2; c++) {
          const o = out[c]
          const sd = side![c]
          const x = buf[c]
          for (let i = 0; i < count; i++) {
            o[i] += x[i]
            sd[i] += x[i]
          }
        }
      }
    }
  }

  private mixMusic(out: [Float32Array, Float32Array], side: [Float32Array, Float32Array] | null, f0: number, count: number): void {
    const m = this.music!
    const len = m.ch[0].length
    if (!len) return
    const total = this.totalFrames
    const fadeIn = MUSIC_FADE_IN * MIX_RATE
    const fadeOut = Math.min(MUSIC_FADE_OUT * MIX_RATE, total / 3)
    const atk = 1 - Math.exp(-WIN / (DUCK_ATTACK * MIX_RATE))
    const rel = 1 - Math.exp(-WIN / (DUCK_RELEASE * MIX_RATE))
    const holdWins = Math.round((DUCK_HOLD * MIX_RATE) / WIN)
    const [ol, or] = out
    for (let w0 = 0; w0 < count; w0 += WIN) {
      const w1 = Math.min(count, w0 + WIN)
      // ducking follows the loudness of the voice in this 10 ms window
      let target = 1
      if (side) {
        let s = 0
        for (let i = w0; i < w1; i++) s += (side[0][i] * side[0][i] + side[1][i] * side[1][i]) / 2
        const rms = Math.sqrt(s / Math.max(1, w1 - w0))
        if (rms > DUCK_THRESHOLD) this.holdLeft = holdWins
        else if (this.holdLeft > 0) this.holdLeft--
        target = this.holdLeft > 0 ? DUCK_LEVEL : 1
      }
      const d0 = this.duck
      const d1 = d0 + (target - d0) * (target < d0 ? atk : rel)
      this.duck = d1
      for (let i = w0; i < w1; i++) {
        const f = f0 + i
        let src = f
        if (src >= len) {
          if (!m.loop) break
          src %= len
        }
        const duck = d0 + ((d1 - d0) * (i - w0)) / Math.max(1, w1 - w0)
        let g = m.volume * duck
        if (f < fadeIn) g *= f / fadeIn
        if (total - f < fadeOut) g *= Math.max(0, (total - f) / fadeOut)
        ol[i] += m.ch[0][src] * g
        or[i] += m.ch[1][src] * g
      }
    }
  }
}

/** Keeps the mix out of clipping: a soft knee above −1 dBFS. */
export function softLimit(ch: Float32Array): void {
  const knee = 0.89
  for (let i = 0; i < ch.length; i++) {
    const x = ch[i]
    const a = Math.abs(x)
    if (a > knee) ch[i] = Math.sign(x) * (knee + (1 - knee) * Math.tanh((a - knee) / (1 - knee)))
  }
}
