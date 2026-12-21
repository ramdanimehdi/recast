import { describe, expect, it } from 'vitest'
import { coverCrop, maskRegion } from './cameraLayer'
import { cleanMask, guidedFilter } from './segmenter'

const W = 64
const H = 64

function blank(): Float32Array {
  return new Float32Array(W * H)
}
function rect(d: Float32Array, x0: number, y0: number, x1: number, y1: number, v: number): void {
  for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) d[y * W + x] = v
}
function clean(d: Float32Array): Float32Array {
  cleanMask(d, W, H, new Int32Array(W * H), new Int32Array(W * H))
  return d
}
const at = (d: Float32Array, x: number, y: number): number => d[y * W + x]

describe('cleanMask', () => {
  it('drops a small island away from the body, with its soft rim', () => {
    const d = blank()
    rect(d, 20, 10, 50, 64, 1) // the coach
    rect(d, 3, 3, 7, 7, 0.9) // a lamp
    d[7 * W + 7] = 0.4 // soft rim of the lamp
    clean(d)
    expect(at(d, 4, 4)).toBe(0)
    expect(at(d, 7, 7)).toBe(0)
    expect(at(d, 30, 30)).toBe(1)
  })

  it('keeps a detached hand', () => {
    const d = blank()
    rect(d, 20, 10, 50, 64, 1)
    rect(d, 2, 30, 12, 40, 1) // 100 px against a 1620 px body
    clean(d)
    expect(at(d, 6, 35)).toBe(1)
  })

  it('closes a pinhole inside the body but not a real gap', () => {
    const d = blank()
    rect(d, 10, 5, 60, 64, 1)
    rect(d, 30, 30, 32, 32, 0.1) // pinhole: 4 px
    rect(d, 20, 40, 32, 52, 0) // gap between arm and body: 144 px
    clean(d)
    expect(at(d, 30, 30)).toBe(1)
    expect(at(d, 25, 45)).toBe(0)
  })

  it('leaves the background that reaches the border alone', () => {
    const d = blank()
    rect(d, 20, 10, 50, 64, 1)
    clean(d)
    expect(at(d, 2, 2)).toBe(0)
    expect(at(d, 60, 30)).toBe(0)
  })

  it('does nothing when nobody is in the picture', () => {
    const d = blank()
    rect(d, 0, 0, W, H, 0.2)
    clean(d)
    expect(at(d, 10, 10)).toBeCloseTo(0.2)
  })
})

describe('maskRegion', () => {
  it('is the middle of a 16:9 webcam, about square', () => {
    const r = maskRegion(1280, 720)
    expect(r.y).toBe(0)
    expect(r.h).toBe(720)
    expect(r.w).toBeGreaterThanOrEqual(720)
    expect(r.w).toBeLessThan(820)
    expect(r.x + r.w / 2).toBeCloseTo(640, 0)
  })

  it('contains what every camera shape shows', () => {
    for (const [fw, fh] of [
      [1280, 720],
      [640, 480],
      [720, 1280],
      [1080, 1080]
    ]) {
      const r = maskRegion(fw, fh)
      for (const aspect of [3 / 4, 0.85, 1]) {
        const c = coverCrop(fw, fh, aspect)
        expect(c.x).toBeGreaterThanOrEqual(r.x)
        expect(c.y).toBeGreaterThanOrEqual(r.y)
        expect(c.x + c.w).toBeLessThanOrEqual(r.x + r.w + 1e-6)
        expect(c.y + c.h).toBeLessThanOrEqual(r.y + r.h + 1e-6)
      }
      expect(r.x).toBeGreaterThanOrEqual(0)
      expect(r.x + r.w).toBeLessThanOrEqual(fw)
      expect(r.y + r.h).toBeLessThanOrEqual(fh)
    }
  })
})

describe('guidedFilter', () => {
  it('moves a misplaced mask edge onto the edge of the picture', () => {
    // picture: dark left half, bright right half; mask edge 3 px too far left
    const I = new Float32Array(W * H)
    const p = new Float32Array(W * H)
    for (let y = 0; y < H; y++)
      for (let x = 0; x < W; x++) {
        I[y * W + x] = x < 32 ? 0.1 : 0.9
        p[y * W + x] = x < 29 ? 0 : 1
      }
    const q = guidedFilter(I, p, W, H, 4, 0.002)
    const row = 32 * W
    // the dark pixels wrongly inside the mask lose weight, the bright side stays solid
    expect(q[row + 30]).toBeLessThan(0.7)
    expect(q[row + 33]).toBeGreaterThan(0.95)
    // and the sharpest step of the result sits on the picture's edge, not on the mask's
    let best = 0
    for (let x = 20; x < 44; x++) if (q[row + x + 1] - q[row + x] > q[row + best + 1] - q[row + best]) best = x
    expect(best).toBe(31)
  })
})
