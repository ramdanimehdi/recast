import { describe, expect, it } from 'vitest'
import { DEFAULT_SILENCE, detectSilences, EditTimeline, LEVEL_RATE, subtractRanges } from './silence'

/** Envelope from [seconds, dB] pieces. */
function env(parts: [number, number][]): Float32Array {
  const out: number[] = []
  for (const [sec, db] of parts) for (let i = 0; i < Math.round(sec * LEVEL_RATE); i++) out.push(db + ((i * 7) % 5) * 0.3)
  return Float32Array.from(out)
}

const S = { ...DEFAULT_SILENCE, enabled: true }

describe('detectSilences', () => {
  it('cuts long pauses and keeps padding around speech', () => {
    // 1 s silence, 3 s speech, 2 s pause, 3 s speech, 0.3 s short pause, 2 s speech, 1.5 s silence
    const levels = env([
      [1, -60],
      [3, -18],
      [2, -60],
      [3, -18],
      [0.3, -60],
      [2, -18],
      [1.5, -60]
    ])
    const duration = levels.length / LEVEL_RATE
    const { cuts } = detectSilences(levels, 0, duration, S)
    expect(cuts).toHaveLength(3)
    // leading silence: from 0, padding kept before the first word (minus the 80 ms hold)
    expect(cuts[0].start).toBe(0)
    expect(cuts[0].end).toBeCloseTo(1 - 0.08 - S.padding, 2)
    // the 2 s pause in the middle
    expect(cuts[1].start).toBeCloseTo(4 + 0.08 + S.padding, 2)
    expect(cuts[1].end).toBeCloseTo(6 - 0.08 - S.padding, 2)
    // trailing silence runs to the end
    expect(cuts[2].end).toBeCloseTo(duration, 3)
  })

  it('does nothing when there is no clear voice', () => {
    const levels = env([[10, -55]])
    const r = detectSilences(levels, 0, 10, S)
    expect(r.cuts).toHaveLength(0)
    expect(r.reason).toBe('no-speech')
  })

  it('keeps silent demos where the coach clicks or types', () => {
    const levels = env([
      [2, -18],
      [4, -60],
      [2, -18]
    ])
    const withDemo = detectSilences(levels, 0, 8, S, [3.5])
    const plain = detectSilences(levels, 0, 8, S)
    expect(plain.cuts).toHaveLength(1)
    // the click at 3.5 s splits the pause; nothing within 3.1..4.3 is removed
    for (const c of withDemo.cuts) expect(c.end <= 3.1 || c.start >= 4.3).toBe(true)
    const off = detectSilences(levels, 0, 8, { ...S, keepActivity: false }, [3.5])
    expect(off.cuts).toHaveLength(1)
  })

  it('shifts by the mic offset', () => {
    const levels = env([
      [2, -18],
      [3, -60],
      [2, -18]
    ])
    const a = detectSilences(levels, 0, 7.5, S).cuts[0]
    const b = detectSilences(levels, 0.5, 7.5, S).cuts[0]
    expect(b.start - a.start).toBeCloseTo(0.5, 3)
    expect(b.end - a.end).toBeCloseTo(0.5, 3)
  })
})

describe('EditTimeline', () => {
  const tl = new EditTimeline(
    [
      { start: 2, end: 4 },
      { start: 7, end: 8 },
      { start: 3.5, end: 5 } // overlaps the first one
    ],
    10
  )

  it('merges cuts and computes the new length', () => {
    expect(tl.kept).toEqual([
      { start: 0, end: 2 },
      { start: 5, end: 7 },
      { start: 8, end: 10 }
    ])
    expect(tl.outDuration).toBeCloseTo(6)
    expect(tl.hasCuts).toBe(true)
  })

  it('maps output time to recording time and back', () => {
    expect(tl.toSource(0)).toBe(0)
    expect(tl.toSource(1.5)).toBeCloseTo(1.5)
    expect(tl.toSource(2)).toBeCloseTo(5)
    expect(tl.toSource(3)).toBeCloseTo(6)
    expect(tl.toSource(4.5)).toBeCloseTo(8.5)
    expect(tl.toOutput(6)).toBeCloseTo(3)
    expect(tl.toOutput(3)).toBeCloseTo(2) // inside a cut → start of the next part
    expect(tl.toOutput(9)).toBeCloseTo(5)
  })

  it('finds the cut under the playhead', () => {
    expect(tl.cutAt(1)).toBeNull()
    expect(tl.cutAt(3)).toEqual({ start: 2, end: 5 })
    expect(tl.cutAt(7.5)).toEqual({ start: 7, end: 8 })
    expect(tl.cutAt(9)).toBeNull()
  })

  it('without cuts is the identity', () => {
    const id = new EditTimeline([], 5)
    expect(id.hasCuts).toBe(false)
    expect(id.toSource(3.3)).toBeCloseTo(3.3)
    expect(id.cutAt(2)).toBeNull()
  })
})

describe('subtractRanges', () => {
  it('splits a range around holes', () => {
    expect(subtractRanges([{ start: 0, end: 10 }], [{ start: 2, end: 3 }, { start: 5, end: 6 }])).toEqual([
      { start: 0, end: 2 },
      { start: 3, end: 5 },
      { start: 6, end: 10 }
    ])
  })
})
