import { describe, expect, it } from 'vitest'
import type { BlurRegion, Project } from '@shared/types'
import { withTrim } from '@/lib/trimActions'
import { blurCell, blurGrid, blursAt, regionRect } from './blur'
import { Program } from './program'
import { activeCuts, keptSeconds } from './silence'

const project = (p: Partial<Project>): Project => ({ duration: 60, zooms: [], ...p }) as unknown as Project
const cut = (start: number, end: number): { id: string; start: number; end: number; source: 'silence' } => ({
  id: `c${start}`,
  start,
  end,
  source: 'silence'
})

describe('manual cuts', () => {
  it('apply even when silence removal is off, and add up with pauses once', () => {
    const p = project({
      trims: [{ id: 't', start: 10, end: 20 }],
      cuts: [cut(18, 25), cut(40, 42)],
      silence: { enabled: false, threshold: 0.3, minSilence: 0.7, padding: 0.1, keepActivity: true }
    })
    expect(new Program(p, false).total).toBeCloseTo(50)
    p.silence!.enabled = true
    // 10..25 and 40..42
    expect(new Program(p, false).total).toBeCloseTo(43)
    expect(keptSeconds(activeCuts(p), 60)).toBeCloseTo(43)
  })

  it('join the cuts they overlap', () => {
    const p = project({ trims: [{ id: 'a', start: 5, end: 8 }, { id: 'b', start: 30, end: 31 }] })
    const r = withTrim(p, 7, 12)!
    expect(r.trims.map((t) => [t.start, t.end])).toEqual([
      [5, 12],
      [30, 31]
    ])
  })

  it('never remove the whole video', () => {
    expect(withTrim(project({}), 0, 60)).toBeNull()
    expect(withTrim(project({ trims: [{ id: 'a', start: 0, end: 40 }] }), 40, 60)).toBeNull()
    expect(withTrim(project({}), 10, 10.02)).toBeNull()
  })

  it('are left out of an exported range too', () => {
    const p = project({ trims: [{ id: 't', start: 10, end: 20 }], range: { start: 5, end: 25 } })
    expect(new Program(p, true).total).toBeCloseTo(10)
  })
})

describe('hidden areas', () => {
  const b: BlurRegion = { id: 'b', start: 2, end: 4, x: 0.5, y: 0.25, w: 0.2, h: 0.05, kind: 'blur', strength: 0 }

  it('cover a frame more on each side of their time', () => {
    expect(blursAt([b], 1.96)).toHaveLength(1)
    expect(blursAt([b], 4.04)).toHaveLength(1)
    expect(blursAt([b], 1.9)).toHaveLength(0)
    expect(blursAt([b], 4.1)).toHaveLength(0)
  })

  it('reduce the area to a few cells, even at the weakest setting', () => {
    expect(blurCell(0, 1080)).toBeCloseTo(20)
    expect(blurCell(1, 1080)).toBeCloseTo(60)
    expect(blurGrid(b, 1920, 1080)).toEqual({ cols: 19, rows: 3 })
    expect(blurGrid({ ...b, w: 0.001, h: 0.001 }, 1920, 1080)).toEqual({ cols: 1, rows: 1 })
  })

  it('follow the zoom', () => {
    const frame = { x: 100, y: 50, w: 1000, h: 500 }
    // no zoom
    expect(regionRect(b, { x: 0, y: 0, w: 2000, h: 1000 }, frame, 2000, 1000)).toEqual({ x: 600, y: 175, w: 200, h: 25 })
    // ×2 around the region
    expect(regionRect(b, { x: 1000, y: 0, w: 1000, h: 500 }, frame, 2000, 1000)).toEqual({ x: 100, y: 300, w: 400, h: 50 })
  })
})
