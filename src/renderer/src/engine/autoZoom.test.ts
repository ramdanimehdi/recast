import { describe, expect, it } from 'vitest'
import type { MouseTrack } from '@shared/types'
import { generateAutoZooms } from './autoZoom'
import { baseViewport, buildFocusTrack, viewportAt, zoomAt } from './camera'
import { computeLayout, outputSize } from './compositor'
import { BUILTIN_STYLES } from '@shared/styles'

const display = { id: '1', bounds: { x: 0, y: 0, width: 1440, height: 900 }, scaleFactor: 2, pixelWidth: 2880, pixelHeight: 1800 }

function track(clicks: [number, number, number][], keys: number[] = []): MouseTrack {
  return {
    version: 1,
    display,
    hooksAvailable: true,
    duration: 120,
    moves: clicks.map(([t, x, y]) => [t, x, y]),
    clicks: clicks.map(([t, x, y]) => ({ t, x, y, button: 'left' as const })),
    scrolls: [],
    keys: keys.map((t) => ({ t, kind: 'type' as const }))
  }
}

describe('generateAutoZooms', () => {
  it('groups clicks that are close in time into one zoom', () => {
    const z = generateAutoZooms(track([[10, 0.2, 0.2], [11, 0.25, 0.2], [12, 0.3, 0.3]]), 120)
    expect(z).toHaveLength(1)
    expect(z[0].start).toBeCloseTo(9.4)
    expect(z[0].end).toBeGreaterThanOrEqual(12 + 1.6 - 1e-6)
  })

  it('merges zooms separated by a short gap instead of zooming out and in', () => {
    const z = generateAutoZooms(track([[10, 0.2, 0.2], [13.5, 0.8, 0.8]]), 120)
    expect(z).toHaveLength(1)
  })

  it('keeps distant activity as separate zooms', () => {
    const z = generateAutoZooms(track([[10, 0.2, 0.2], [30, 0.8, 0.8]]), 120)
    expect(z).toHaveLength(2)
  })

  it('caps the number of zooms per minute', () => {
    const clicks: [number, number, number][] = []
    for (let t = 1; t < 60; t += 5) clicks.push([t, 0.5, 0.5])
    const z = generateAutoZooms(track(clicks), 120, {
      scale: 2, leadIn: 0.5, hold: 1, groupGap: 0.5, mergeGap: 0.2, minDuration: 1.5, maxPerMinute: 4, typingMinKeys: 4
    })
    expect(z.length).toBeLessThanOrEqual(4)
  })

  it('creates a zoom for a typing burst', () => {
    const z = generateAutoZooms(track([], [40, 40.2, 40.4, 40.6, 40.8]), 120)
    expect(z).toHaveLength(1)
  })

  it('never produces overlapping zooms or zooms outside the recording', () => {
    const z = generateAutoZooms(track([[0.1, 0.1, 0.1], [5, 0.2, 0.2], [9, 0.3, 0.3], [119.5, 0.9, 0.9]]), 120)
    for (let i = 0; i < z.length; i++) {
      expect(z[i].start).toBeGreaterThanOrEqual(0)
      expect(z[i].end).toBeLessThanOrEqual(120)
      if (i > 0) expect(z[i].start).toBeGreaterThanOrEqual(z[i - 1].end)
    }
  })
})

describe('camera', () => {
  it('eases zoom in and out', () => {
    const zooms = [{ id: 'a', start: 10, end: 14, scale: 2, source: 'auto' as const }]
    expect(zoomAt(zooms, 9).scale).toBe(1)
    expect(zoomAt(zooms, 12).scale).toBe(2)
    expect(zoomAt(zooms, 10.4).scale).toBeGreaterThan(1)
    expect(zoomAt(zooms, 10.4).scale).toBeLessThan(2)
    expect(zoomAt(zooms, 14).scale).toBe(1)
  })

  it('crops from full-resolution source and keeps the click inside the view', () => {
    const t = track([[5, 0.9, 0.85]])
    const zooms = [{ id: 'a', start: 4, end: 9, scale: 2, source: 'auto' as const }]
    const focus = buildFocusTrack(t, zooms, 10, 2880, 1800, 2880 / 1800)
    const v = viewportAt(focus, zooms, 7, 2880, 1800, 2880 / 1800)
    expect(v.w).toBeCloseTo(1440)
    expect(v.x).toBeGreaterThanOrEqual(0)
    expect(v.x + v.w).toBeLessThanOrEqual(2880 + 1e-6)
    expect(0.9 * 2880).toBeGreaterThanOrEqual(v.x)
    expect(0.9 * 2880).toBeLessThanOrEqual(v.x + v.w)
    expect(0.85 * 1800).toBeLessThanOrEqual(v.y + v.h)
  })

  it('uses a portrait crop of the screen for 9:16', () => {
    const b = baseViewport(2880, 1800, 9 / 16)
    expect(b.h).toBe(1)
    expect(b.w).toBeCloseTo((9 / 16) / (2880 / 1800))
  })

  it('computes output sizes with even dimensions', () => {
    expect(outputSize('16:9', 1080)).toEqual({ width: 1920, height: 1080 })
    expect(outputSize('9:16', 1080)).toEqual({ width: 1080, height: 1920 })
    expect(outputSize('4:5', 1080)).toEqual({ width: 1080, height: 1350 })
    const l = computeLayout(1920, 1080, '16:9', BUILTIN_STYLES[0], 2880, 1800)
    expect(l.frame.w / l.frame.h).toBeCloseTo(2880 / 1800)
  })
})
