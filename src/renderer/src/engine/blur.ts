import type { BlurRegion } from '@shared/types'
import type { Rect } from './camera'

type Ctx = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D

/** Kept hidden this much longer on both sides, so no single frame shows what is under it. */
const MARGIN = 0.05
const SOLID = '#161b2b'

export function blursAt(blurs: BlurRegion[] | undefined, t: number): BlurRegion[] {
  return (blurs ?? []).filter((b) => t >= b.start - MARGIN && t <= b.end + MARGIN)
}

/** Size in source pixels of one averaged cell. Even the weakest is larger than normal text. */
export function blurCell(strength: number, srcH: number): number {
  const s = Math.min(1, Math.max(0, strength))
  return srcH / (54 - 36 * s)
}

/** How many cells a region is reduced to. */
export function blurGrid(b: BlurRegion, srcW: number, srcH: number): { cols: number; rows: number } {
  const cell = blurCell(b.strength, srcH)
  return {
    cols: Math.max(1, Math.round((b.w * srcW) / cell)),
    rows: Math.max(1, Math.round((b.h * srcH) / cell))
  }
}

/** Where a region of the screen lands inside the output frame, for the current zoom. */
export function regionRect(b: Pick<BlurRegion, 'x' | 'y' | 'w' | 'h'>, v: Rect, frame: Rect, srcW: number, srcH: number): Rect {
  return {
    x: frame.x + ((b.x * srcW - v.x) / v.w) * frame.w,
    y: frame.y + ((b.y * srcH - v.y) / v.h) * frame.h,
    w: ((b.w * srcW) / v.w) * frame.w,
    h: ((b.h * srcH) / v.h) * frame.h
  }
}

let mid: OffscreenCanvas | null = null
let small: OffscreenCanvas | null = null

function sized(c: OffscreenCanvas | null, w: number, h: number): OffscreenCanvas {
  if (!c) return new OffscreenCanvas(w, h)
  if (c.width !== w) c.width = w
  if (c.height !== h) c.height = h
  return c
}

/**
 * Hides the regions active at time t. The area is reduced to a few averaged cells taken from the
 * full recording (always the same grid, whatever the zoom), then stretched back: the details are
 * gone from the exported pixels, not just covered.
 */
export function drawBlurs(
  ctx: Ctx,
  blurs: BlurRegion[] | undefined,
  t: number,
  source: CanvasImageSource | null,
  srcW: number,
  srcH: number,
  viewport: Rect,
  frame: Rect
): void {
  for (const b of blursAt(blurs, t)) {
    const r = regionRect(b, viewport, frame, srcW, srcH)
    if (r.w <= 0 || r.h <= 0) continue
    // whole pixels, rounded outwards: no thin line of the original at the edges
    const x = Math.floor(r.x)
    const y = Math.floor(r.y)
    const w = Math.ceil(r.x + r.w) - x
    const h = Math.ceil(r.y + r.h) - y
    ctx.fillStyle = SOLID
    ctx.fillRect(x, y, w, h)
    if (b.kind === 'solid' || !source) continue
    const { cols, rows } = blurGrid(b, srcW, srcH)
    mid = sized(mid, cols * 4, rows * 4)
    small = sized(small, cols, rows)
    const mc = mid.getContext('2d')!
    const sc = small.getContext('2d')!
    mc.imageSmoothingEnabled = sc.imageSmoothingEnabled = true
    mc.imageSmoothingQuality = sc.imageSmoothingQuality = 'high'
    mc.drawImage(source, b.x * srcW, b.y * srcH, b.w * srcW, b.h * srcH, 0, 0, mid.width, mid.height)
    sc.drawImage(mid, 0, 0, cols, rows)
    // stretched back in two steps: one big "high quality" stretch leaves a thin seam across the area
    mc.drawImage(small, 0, 0, mid.width, mid.height)
    const q = ctx.imageSmoothingQuality
    ctx.imageSmoothingQuality = 'low'
    ctx.drawImage(mid, 0, 0, mid.width, mid.height, x, y, w, h)
    ctx.imageSmoothingQuality = q
  }
}
