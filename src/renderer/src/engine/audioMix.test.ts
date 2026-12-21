import { describe, expect, it } from 'vitest'
import type { Project } from '@shared/types'
import { AudioMixer, DUCK_LEVEL, MIX_RATE, softLimit, toStereo, TrackReader, type PcmChunk, type PcmSource } from './audioMix'
import { Program } from './program'
import { buildSrt } from './srt'

const R = MIX_RATE

function project(duration: number, extra: Partial<Project> = {}): Project {
  return {
    version: 1,
    id: 'x',
    name: 'x',
    createdAt: '',
    duration,
    media: { screen: 's.mp4', mic: 'm.webm' },
    videoSize: { width: 1920, height: 1080 },
    aspect: '16:9',
    style: { id: 's', name: 's', background: { kind: 'color', colors: ['#000'], angle: 0 }, padding: 0, radius: 0, shadow: 0, clickRingColor: '#f00', showClickRings: false },
    zooms: [],
    autoZoomGenerated: true,
    export: { resolution: 1080, fps: 30 },
    ...extra
  }
}

/** A track whose sample at time i/R is value(i), delivered in chunks of 1000. */
function source(seconds: number, value: (i: number) => number, start = 0): PcmSource {
  let pos = 0
  const n = Math.round(seconds * R)
  return {
    async next(): Promise<PcmChunk | null> {
      if (pos >= n) return null
      const len = Math.min(1000, n - pos)
      const l = new Float32Array(len)
      for (let i = 0; i < len; i++) l[i] = value(pos + i)
      const c: PcmChunk = { start: start + pos, ch: [l, l] }
      pos += len
      return c
    }
  }
}

async function render(m: AudioMixer): Promise<Float32Array> {
  const parts: Float32Array[] = []
  for (;;) {
    const b = await m.next(4096)
    if (!b) break
    parts.push(b[0])
  }
  const out = new Float32Array(parts.reduce((s, p) => s + p.length, 0))
  let o = 0
  for (const p of parts) {
    out.set(p, o)
    o += p.length
  }
  return out
}

describe('AudioMixer', () => {
  it('plays the voice where the kept parts of the recording are, skipping the cut', async () => {
    // the voice says its own time in seconds; 2–3 s is cut
    const p = project(5, { cuts: [{ id: 'c', start: 2, end: 3, kind: 'silence' } as never], silence: { enabled: true } as never })
    const prog = new Program(p, false)
    expect(prog.total).toBeCloseTo(4)
    const m = new AudioMixer(prog, [{ reader: new TrackReader(source(5, (i) => i / R / 10)), offset: 0, gain: 1, sidechain: true }], null)
    const out = await render(m)
    expect(out.length).toBe(4 * R)
    expect(out[Math.round(1 * R)]).toBeCloseTo(0.1, 3) // 1 s → recording 1 s
    expect(out[Math.round(2.5 * R)]).toBeCloseTo(0.35, 3) // 2.5 s → recording 3.5 s
  })

  it('shifts everything by the intro and adds silence for it', async () => {
    const p = project(2, { cards: { intro: { enabled: true, title: 'a', subtitle: '', duration: 1 }, outro: { enabled: true, title: 'b', subtitle: '', duration: 2 }, logo: null } })
    const prog = new Program(p, false)
    expect(prog.total).toBeCloseTo(5)
    const m = new AudioMixer(prog, [{ reader: new TrackReader(source(2, () => 0.5)), offset: 0, gain: 1, sidechain: true }], null)
    const out = await render(m)
    expect(out[Math.round(0.5 * R)]).toBe(0)
    expect(out[Math.round(1.5 * R)]).toBeCloseTo(0.5)
    expect(out[Math.round(4 * R)]).toBe(0)
  })

  it('respects the offset of a track that started late', async () => {
    const prog = new Program(project(3), false)
    const m = new AudioMixer(prog, [{ reader: new TrackReader(source(2, () => 0.5)), offset: 1, gain: 1, sidechain: true }], null)
    const out = await render(m)
    expect(out[Math.round(0.5 * R)]).toBe(0)
    expect(out[Math.round(1.5 * R)]).toBeCloseTo(0.5)
  })

  it('ducks the music while the voice speaks and brings it back after', async () => {
    const prog = new Program(project(8), false)
    const voice = source(8, (i) => (i > 1 * R && i < 3 * R ? 0.2 * Math.sin(i / 7) : 0))
    const music = new Float32Array(8 * R).fill(0.5)
    const m = new AudioMixer(prog, [{ reader: new TrackReader(voice), offset: 0, gain: 1, sidechain: true }], {
      ch: [music, music],
      volume: 1,
      duck: true,
      loop: false
    })
    const out = await render(m)
    const at = (t: number): number => out[Math.round(t * R)] - (t > 1 && t < 3 ? 0.2 * Math.sin(Math.round(t * R) / 7) : 0)
    expect(at(0.9)).toBeCloseTo(0.5, 2) // after the fade-in, before speech
    expect(at(2.5)).toBeCloseTo(0.5 * DUCK_LEVEL, 2) // while speaking
    expect(at(5)).toBeGreaterThan(0.45) // released again, before the fade-out
  })

  it('loops music shorter than the video', async () => {
    const prog = new Program(project(4), false)
    const music = new Float32Array(R).map((_, i) => (i < R / 2 ? 0.3 : 0.6))
    const m = new AudioMixer(prog, [], { ch: [music, music], volume: 1, duck: false, loop: true })
    const out = await render(m)
    expect(out[Math.round(1.25 * R)]).toBeCloseTo(0.3)
    expect(out[Math.round(1.75 * R)]).toBeCloseTo(0.6)
  })
})

describe('helpers', () => {
  it('doubles mono and resamples other rates', () => {
    const [l, r] = toStereo([new Float32Array(44100).fill(0.25)], 44100)
    expect(l.length).toBe(R)
    expect(r[100]).toBeCloseTo(0.25)
  })
  it('limits peaks softly', () => {
    const x = Float32Array.from([0.5, 1.5, -3])
    softLimit(x)
    expect(x[0]).toBe(0.5)
    expect(x[1]).toBeLessThan(1)
    expect(x[2]).toBeGreaterThanOrEqual(-1)
    expect(x[1]).toBeGreaterThan(0.89)
  })
})

describe('buildSrt', () => {
  it('times captions to the exported video', () => {
    const p = project(10, {
      cuts: [{ id: 'c', start: 2, end: 4, kind: 'silence' } as never],
      silence: { enabled: true } as never,
      cards: { intro: { enabled: true, title: 't', subtitle: '', duration: 3 }, outro: { enabled: false, title: '', subtitle: '', duration: 3 }, logo: null },
      captions: [
        { id: 'a', start: 5, end: 6.5, text: 'مرحبا *بكم*', x: 0, y: 0, width: 1, templateId: 'x', style: {} as never },
        { id: 'b', start: 2.5, end: 3.5, text: 'في السكتة', x: 0, y: 0, width: 1, templateId: 'x', style: {} as never }
      ]
    })
    const srt = buildSrt(p.captions, new Program(p, false))
    expect(srt).toBe('1\n00:00:06,000 --> 00:00:07,500\nمرحبا بكم\n')
  })
})
