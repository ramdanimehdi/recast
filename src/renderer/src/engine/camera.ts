import type { AspectRatio, MouseTrack, ZoomSegment } from '@shared/types'

/**
 * The virtual camera. Everything here is a pure function of (mouse track, zooms, layout),
 * so the editor preview and the exporter produce exactly the same framing.
 */

export const ASPECTS: Record<AspectRatio, number> = {
  '16:9': 16 / 9,
  '9:16': 9 / 16,
  '1:1': 1,
  '4:5': 4 / 5
}

/** 'fit' shows the whole screen inside the frame; 'fill' crops it and follows the action. */
export function frameModeFor(aspect: AspectRatio): 'fit' | 'fill' {
  return aspect === '9:16' || aspect === '4:5' ? 'fill' : 'fit'
}

export interface Rect {
  x: number
  y: number
  w: number
  h: number
}

// ───────────── easing / zoom level ─────────────

export const easeInOutCubic = (x: number): number =>
  x < 0.5 ? 4 * x * x * x : 1 - Math.pow(-2 * x + 2, 3) / 2

const RAMP = 0.8 // seconds to zoom in / out

/** 0..1 — how far into the zoom we are (ease-in at the start, ease-out at the end). */
export function segmentProgress(seg: ZoomSegment, t: number): number {
  if (t <= seg.start || t >= seg.end) return 0
  const ramp = Math.min(RAMP, (seg.end - seg.start) / 2)
  const a = Math.min(1, (t - seg.start) / ramp)
  const b = Math.min(1, (seg.end - t) / ramp)
  return easeInOutCubic(Math.min(a, b))
}

export function zoomAt(zooms: ZoomSegment[], t: number): { scale: number; seg: ZoomSegment | null; p: number } {
  let best: { scale: number; seg: ZoomSegment | null; p: number } = { scale: 1, seg: null, p: 0 }
  for (const z of zooms) {
    const p = segmentProgress(z, t)
    if (p <= 0) continue
    const scale = 1 + (z.scale - 1) * p
    if (scale > best.scale) best = { scale, seg: z, p }
  }
  return best
}

// ───────────── cursor sampling ─────────────

const pathCache = new WeakMap<MouseTrack, [number, number, number][]>()

/** Cursor samples plus click positions (a click is always where the action is). */
function cursorPath(track: MouseTrack): [number, number, number][] {
  let path = pathCache.get(track)
  if (!path) {
    path = [...track.moves, ...track.clicks.map((c) => [c.t, c.x, c.y] as [number, number, number])].sort(
      (a, b) => a[0] - b[0]
    )
    pathCache.set(track, path)
  }
  return path
}

export function cursorAt(track: MouseTrack, t: number): { x: number; y: number } {
  const m = cursorPath(track)
  if (m.length === 0) return { x: 0.5, y: 0.5 }
  if (t <= m[0][0]) return { x: m[0][1], y: m[0][2] }
  const last = m[m.length - 1]
  if (t >= last[0]) return { x: last[1], y: last[2] }
  let lo = 0
  let hi = m.length - 1
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1
    if (m[mid][0] <= t) lo = mid
    else hi = mid
  }
  const a = m[lo]
  const b = m[hi]
  const k = b[0] > a[0] ? (t - a[0]) / (b[0] - a[0]) : 0
  return { x: a[1] + (b[1] - a[1]) * k, y: a[2] + (b[2] - a[2]) * k }
}

/** Critically damped spring step (same maths as Unity's SmoothDamp). */
function smoothDamp(
  cur: number,
  target: number,
  vel: { v: number },
  smoothTime: number,
  dt: number
): number {
  const omega = 2 / smoothTime
  const x = omega * dt
  const exp = 1 / (1 + x + 0.48 * x * x + 0.235 * x * x * x)
  const change = cur - target
  const temp = (vel.v + omega * change) * dt
  vel.v = (vel.v - omega * temp) * exp
  return target + (change + temp) * exp
}

// ───────────── focus track ─────────────

export const TRACK_HZ = 60
const LOOK_AHEAD = 0.3 // seconds

export interface FocusTrack {
  hz: number
  xs: Float32Array
  ys: Float32Array
}

/**
 * Base viewport (zoom = 1) in normalized source units for a frame of the given aspect.
 * In 'fit' mode this is the whole screen; in 'fill' mode it is the largest crop of the
 * frame's aspect.
 */
export function baseViewport(srcW: number, srcH: number, frameAspect: number): { w: number; h: number } {
  const srcAspect = srcW / srcH
  if (frameAspect >= srcAspect) return { w: 1, h: srcAspect / frameAspect }
  return { w: frameAspect / srcAspect, h: 1 }
}

/**
 * Precomputes where the camera looks at every 1/60 s.
 * The camera follows a dead-zone target: it only moves when the cursor leaves the calm
 * centre of the current view, then glides there with a spring — no jitter on small moves.
 */
export function buildFocusTrack(
  track: MouseTrack,
  zooms: ZoomSegment[],
  duration: number,
  srcW: number,
  srcH: number,
  frameAspect: number
): FocusTrack {
  const n = Math.max(2, Math.ceil(duration * TRACK_HZ) + 2)
  const xs = new Float32Array(n)
  const ys = new Float32Array(n)
  const base = baseViewport(srcW, srcH, frameAspect)
  const dt = 1 / TRACK_HZ

  const c0 = cursorAt(track, 0)
  let sx = c0.x // smoothed cursor
  let sy = c0.y
  let tx = c0.x // dead-zone target
  let ty = c0.y
  let fx = c0.x // camera focus
  let fy = c0.y
  const vsx = { v: 0 }
  const vsy = { v: 0 }
  const vfx = { v: 0 }
  const vfy = { v: 0 }

  for (let i = 0; i < n; i++) {
    const t = i * dt
    // We edit after the fact, so the camera may look slightly ahead and arrive on time.
    const c = cursorAt(track, t + LOOK_AHEAD)
    sx = smoothDamp(sx, c.x, vsx, 0.1, dt)
    sy = smoothDamp(sy, c.y, vsy, 0.1, dt)

    const z = zoomAt(zooms, t)
    const vw = base.w / z.scale
    const vh = base.h / z.scale
    // dead zone: keep the cursor inside the central 50 % of the view
    const dzx = vw * 0.25
    const dzy = vh * 0.25
    if (sx > tx + dzx) tx = sx - dzx
    else if (sx < tx - dzx) tx = sx + dzx
    if (sy > ty + dzy) ty = sy - dzy
    else if (sy < ty - dzy) ty = sy + dzy

    let gx = tx
    let gy = ty
    if (z.seg?.center) {
      gx = tx + (z.seg.center.x - tx) * z.p
      gy = ty + (z.seg.center.y - ty) * z.p
    }
    fx = smoothDamp(fx, gx, vfx, 0.35, dt)
    fy = smoothDamp(fy, gy, vfy, 0.35, dt)
    xs[i] = fx
    ys[i] = fy
  }
  return { hz: TRACK_HZ, xs, ys }
}

function sampleTrack(track: FocusTrack, t: number): { x: number; y: number } {
  const f = Math.max(0, t * track.hz)
  const i = Math.min(track.xs.length - 2, Math.floor(f))
  const k = Math.min(1, f - i)
  return {
    x: track.xs[i] + (track.xs[i + 1] - track.xs[i]) * k,
    y: track.ys[i] + (track.ys[i + 1] - track.ys[i]) * k
  }
}

/** The source rectangle (in source pixels) to show at time t. Cropped from the full-resolution video. */
export function viewportAt(
  focus: FocusTrack,
  zooms: ZoomSegment[],
  t: number,
  srcW: number,
  srcH: number,
  frameAspect: number
): Rect & { scale: number } {
  const base = baseViewport(srcW, srcH, frameAspect)
  const { scale } = zoomAt(zooms, t)
  const w = (base.w / scale) * srcW
  const h = (base.h / scale) * srcH
  const f = sampleTrack(focus, t)
  const x = clamp(f.x * srcW - w / 2, 0, srcW - w)
  const y = clamp(f.y * srcH - h / 2, 0, srcH - h)
  return { x, y, w, h, scale }
}

export function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v
}
