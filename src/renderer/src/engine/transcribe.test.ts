import { describe, expect, it } from 'vitest'
import { captionParts, splitSpeech } from './transcribe'
import { isolateLtr } from './cards'

describe('splitSpeech', () => {
  it('cuts long speech at the quiet moment, into pieces Whisper takes in one pass', () => {
    const rate = 1000
    const x = new Float32Array(70 * rate)
    for (let i = 0; i < x.length; i++) x[i] = 0.2 * Math.sin(i * 0.9)
    // a pause at 21–21.5 s and one at 45–45.6 s
    x.fill(0, 21 * rate, 21.5 * rate)
    x.fill(0, 45 * rate, 45.6 * rate)
    const p = splitSpeech(x, rate)
    expect(p.length).toBe(3)
    expect(p[0].end).toBeGreaterThan(21)
    expect(p[0].end).toBeLessThan(21.5)
    expect(p[1].end).toBeGreaterThan(45)
    expect(p[1].end).toBeLessThan(45.6)
    for (const s of p) expect(s.end - s.start).toBeLessThanOrEqual(28.01)
    expect(p.every((s) => s.loud)).toBe(true)
  })

  it('marks a silent stretch as not worth sending (Whisper invents words over silence)', () => {
    const rate = 1000
    const x = new Float32Array(60 * rate)
    for (let i = 0; i < 20 * rate; i++) x[i] = 0.2 * Math.sin(i * 0.9)
    const p = splitSpeech(x, rate)
    expect(p[0].loud).toBe(true)
    expect(p[p.length - 1].loud).toBe(false)
  })
})

describe('captionParts', () => {
  it('splits a long sentence into short captions sharing its time', () => {
    const parts = captionParts('واحد اثنان ثلاثة أربعة خمسة ستة سبعة ثمانية تسعة عشرة', 10, 15)
    expect(parts.length).toBe(2)
    expect(parts[0].start).toBe(10)
    expect(parts[1].end).toBeCloseTo(15)
    expect(parts[0].end).toBeCloseTo(parts[1].start)
  })
  it('keeps a short sentence whole', () => {
    expect(captionParts('مرحبا بكم', 1, 2)).toEqual([{ text: 'مرحبا بكم', start: 1, end: 2 }])
  })
})

describe('isolateLtr', () => {
  it('keeps a phone number and a link in their own order inside Arabic', () => {
    const s = isolateLtr('واتساب: 0550 00 00 00 · cashfromskill.online')
    expect(s).toContain('\u20660550 00 00 00\u2069')
    expect(s).toContain('\u2066cashfromskill.online\u2069')
    expect(isolateLtr('تواصل معي')).toBe('تواصل معي')
  })
})
