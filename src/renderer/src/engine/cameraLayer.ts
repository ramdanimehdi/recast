import { CAMERA_SHAPES } from '@shared/camera'
import type { BrandStyle, CameraKeyframe, CameraSettings, CameraShape } from '@shared/types'
import { easeInOutCubic, type Rect } from './camera'
import { paintPreset } from './backgrounds'
import { paintBackground, type Ctx } from './compositor'
import type { MaskFrame } from './segmenter'

/**
 * The coach's camera on top of the composited screen: shape (circle / square / portrait /
 * cut-out), position and size over time, and the background treatment (original, blur, brand
 * background, uploaded image). Used identically by the preview and the exporter.
 */

export interface CameraState {
  x: number
  y: number
  size: number
  aspect: number
  radius: number // fraction of the shorter side of the camera rect
  shape: CameraShape
}

const MAX_TRANSITION = 0.35

function shapeState(k: CameraKeyframe): CameraState {
  const g = CAMERA_SHAPES[k.shape]
  return { x: k.x, y: k.y, size: k.size, aspect: g.aspect, radius: g.radius, shape: k.shape }
}

/** Interpolated camera layout at time t: glides to each new keyframe and morphs between shapes. */
export function cameraStateAt(keyframes: CameraKeyframe[], t: number): CameraState {
  if (keyframes.length === 0) return shapeState({ t: 0, x: 0.15, y: 0.8, size: 0.26, shape: 'circle' })
  let i = 0
  while (i + 1 < keyframes.length && keyframes[i + 1].t <= t) i++
  const a = shapeState(keyframes[i])
  const nextKf = keyframes[i + 1]
  if (!nextKf) return a
  const trans = Math.min(MAX_TRANSITION, nextKf.t - keyframes[i].t)
  const from = nextKf.t - trans
  if (t <= from || trans <= 0) return a
  const b = shapeState(nextKf)
  const p = easeInOutCubic(Math.min(1, (t - from) / trans))
  const mix = (u: number, v: number): number => u + (v - u) * p
  return {
    x: mix(a.x, b.x),
    y: mix(a.y, b.y),
    size: mix(a.size, b.size),
    aspect: mix(a.aspect, b.aspect),
    radius: mix(a.radius, b.radius),
    shape: p < 0.5 ? a.shape : b.shape
  }
}

/** Index of the keyframe in effect at time t (the one the editor changes when you drag). */
export function activeKeyframeIndex(keyframes: CameraKeyframe[], t: number): number {
  let i = 0
  while (i + 1 < keyframes.length && keyframes[i + 1].t <= t) i++
  return i
}

/** Camera rectangle on the output canvas, kept fully inside it. */
export function cameraRect(s: CameraState, W: number, H: number): Rect {
  const minSide = Math.min(W, H)
  const h = Math.min(H, s.size * minSide)
  const w = Math.min(W, h * s.aspect)
  const x = Math.max(0, Math.min(W - w, s.x * W - w / 2))
  const y = Math.max(0, Math.min(H - h, s.y * H - h / 2))
  return { x, y, w, h }
}

export function needsMask(cam: CameraSettings, s: CameraState): boolean {
  return s.shape === 'cutout' || cam.background !== 'original'
}

/** Reusable scratch canvases (one set per renderer). */
export class CameraScratch {
  person = new OffscreenCanvas(2, 2)
  pctx = this.person.getContext('2d')!
  fit(w: number, h: number): void {
    const W = Math.max(2, Math.round(w))
    const H = Math.max(2, Math.round(h))
    if (this.person.width !== W || this.person.height !== H) {
      this.person.width = W
      this.person.height = H
    }
  }
}

export interface CameraFrame {
  source: CanvasImageSource
  width: number
  height: number
}

/** Cover-crop of the camera frame matching the rect's aspect (the face stays centred). */
export function coverCrop(fw: number, fh: number, aspect: number): Rect {
  if (fw / fh > aspect) {
    const sw = fh * aspect
    return { x: (fw - sw) / 2, y: 0, w: sw, h: fh }
  }
  const sh = fw / aspect
  return { x: 0, y: Math.max(0, (fh - sh) * 0.35), w: fw, h: sh }
}

/**
 * The part of a camera frame that any camera shape can show (every shape is between 3:4 and 1:1),
 * with a small margin. Isolation only looks at this part: on a 16:9 webcam it is the middle
 * square, so the model sees the coach about twice as large as in the whole frame.
 */
export function maskRegion(fw: number, fh: number): Rect {
  const a = coverCrop(fw, fh, 1)
  const b = coverCrop(fw, fh, 3 / 4)
  const mx = fw * 0.03
  const my = fh * 0.03
  const x0 = Math.max(0, Math.floor(Math.min(a.x, b.x) - mx))
  const y0 = Math.max(0, Math.floor(Math.min(a.y, b.y) - my))
  const x1 = Math.min(fw, Math.ceil(Math.max(a.x + a.w, b.x + b.w) + mx))
  const y1 = Math.min(fh, Math.ceil(Math.max(a.y + a.h, b.y + b.h) + my))
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 }
}

/** Cuts the person layer (already drawn on p, pw×ph, showing `crop` of the frame) to the mask. */
function applyMask(p: OffscreenCanvasRenderingContext2D, mask: MaskFrame, crop: Rect, pw: number, ph: number, softness: number): void {
  const kx = mask.canvas.width / mask.region.w
  const ky = mask.canvas.height / mask.region.h
  // at least half a mask pixel of feathering, so an enlarged mask never shows steps
  const perMaskPx = ph / Math.max(1, crop.h * ky)
  const feather = Math.max(0.3, Math.min(2.5, perMaskPx * 0.5), softness * ph * 0.004)
  p.globalCompositeOperation = 'destination-in'
  p.filter = `blur(${feather.toFixed(2)}px)`
  p.imageSmoothingQuality = 'high'
  p.drawImage(mask.canvas, (crop.x - mask.region.x) * kx, (crop.y - mask.region.y) * ky, crop.w * kx, crop.h * ky, 0, 0, pw, ph)
  p.filter = 'none'
}

function roundRectPath(ctx: Ctx, r: Rect, radius: number): void {
  ctx.beginPath()
  ctx.roundRect(r.x, r.y, r.w, r.h, radius)
}

export function drawCameraLayer(
  ctx: Ctx,
  W: number,
  H: number,
  style: BrandStyle,
  cam: CameraSettings,
  s: CameraState,
  frame: CameraFrame,
  mask: MaskFrame | null,
  bgImage: CanvasImageSource | null,
  scratch: CameraScratch
): void {
  const r = cameraRect(s, W, H)
  if (r.w < 2 || r.h < 2) return
  const crop = coverCrop(frame.width, frame.height, r.w / r.h)
  const minSide = Math.min(W, H)
  const useMask = !!mask && needsMask(cam, s)

  // person layer: camera crop, mirrored like a selfie, masked to the person when needed
  scratch.fit(r.w, r.h)
  const p = scratch.pctx
  const pw = scratch.person.width
  const ph = scratch.person.height
  p.save()
  p.globalCompositeOperation = 'source-over'
  p.clearRect(0, 0, pw, ph)
  if (cam.mirror) {
    p.translate(pw, 0)
    p.scale(-1, 1)
  }
  p.imageSmoothingQuality = 'high'
  p.drawImage(frame.source, crop.x, crop.y, crop.w, crop.h, 0, 0, pw, ph)
  if (useMask && mask) applyMask(p, mask, crop, pw, ph, cam.softness)
  p.restore()

  ctx.save()
  if (s.shape === 'cutout') {
    // The coach standing over the screen: no frame, soft shadow under the silhouette.
    ctx.shadowColor = 'rgba(0,0,0,0.35)'
    ctx.shadowBlur = minSide * 0.02
    ctx.shadowOffsetY = minSide * 0.006
    ctx.drawImage(scratch.person, r.x, r.y, r.w, r.h)
    ctx.restore()
    return
  }

  const radius = s.radius * Math.min(r.w, r.h)
  // drop shadow
  ctx.save()
  ctx.shadowColor = 'rgba(0,0,0,0.45)'
  ctx.shadowBlur = minSide * 0.03
  ctx.shadowOffsetY = minSide * 0.008
  ctx.fillStyle = '#000'
  roundRectPath(ctx, r, radius)
  ctx.fill()
  ctx.restore()

  roundRectPath(ctx, r, radius)
  ctx.clip()
  if (!useMask) ctx.drawImage(scratch.person, r.x, r.y, r.w, r.h)
  else {
    paintCameraBackground(ctx, r, style, cam, frame, crop, bgImage)
    ctx.drawImage(scratch.person, r.x, r.y, r.w, r.h)
  }
  ctx.restore()

  // thin light border
  ctx.save()
  ctx.lineWidth = Math.max(1.5, r.h * 0.014)
  ctx.strokeStyle = 'rgba(255,255,255,0.9)'
  roundRectPath(ctx, r, radius)
  ctx.stroke()
  ctx.restore()
}

/** The virtual background behind the isolated coach. */
export function paintCameraBackground(
  ctx: Ctx,
  r: Rect,
  style: BrandStyle,
  cam: Pick<CameraSettings, 'background' | 'presetId' | 'mirror'>,
  frame: CameraFrame,
  crop: Rect,
  bgImage: CanvasImageSource | null
): void {
  if (cam.background === 'blur') {
    ctx.save()
    ctx.filter = `blur(${Math.max(6, r.h * 0.045)}px)`
    const pad = r.h * 0.08
    if (cam.mirror) {
      ctx.translate(r.x * 2 + r.w, 0)
      ctx.scale(-1, 1)
    }
    ctx.drawImage(frame.source, crop.x, crop.y, crop.w, crop.h, r.x - pad, r.y - pad, r.w + pad * 2, r.h + pad * 2)
    ctx.restore()
  } else if (cam.background === 'image' && bgImage) {
    const iw = (bgImage as { width: number }).width
    const ih = (bgImage as { height: number }).height
    const c = coverCrop(iw, ih, r.w / r.h)
    ctx.drawImage(bgImage, c.x, c.y, c.w, c.h, r.x, r.y, r.w, r.h)
  } else if (cam.background === 'preset') {
    paintPreset(ctx, cam.presetId ?? 'studio', r)
  } else {
    paintBackground(ctx, style, r.w, r.h, r.x, r.y)
  }
}

/** Fills r with the background and the masked person (used by the live camera bubble). */
export function drawIsolatedFill(
  ctx: Ctx,
  r: Rect,
  style: BrandStyle,
  cam: Pick<CameraSettings, 'background' | 'presetId' | 'mirror' | 'softness'>,
  frame: CameraFrame,
  mask: MaskFrame | null,
  scratch: CameraScratch,
  withBackground = true
): void {
  const crop = coverCrop(frame.width, frame.height, r.w / r.h)
  scratch.fit(r.w, r.h)
  const p = scratch.pctx
  const pw = scratch.person.width
  const ph = scratch.person.height
  p.save()
  p.clearRect(0, 0, pw, ph)
  if (cam.mirror) {
    p.translate(pw, 0)
    p.scale(-1, 1)
  }
  p.drawImage(frame.source, crop.x, crop.y, crop.w, crop.h, 0, 0, pw, ph)
  if (mask) applyMask(p, mask, crop, pw, ph, cam.softness)
  p.restore()
  if (mask && withBackground) paintCameraBackground(ctx, r, style, cam, frame, crop, null)
  ctx.drawImage(scratch.person, r.x, r.y, r.w, r.h)
}
