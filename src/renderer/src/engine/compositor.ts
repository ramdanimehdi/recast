import type { AspectRatio, BlurRegion, BrandStyle, ClickEvent, Project } from '@shared/types'
import { drawBlurs } from './blur'
import { ASPECTS, frameModeFor, type Rect } from './camera'

export interface Layout {
  W: number
  H: number
  frame: Rect
  radius: number
  minSide: number
}

/** Output canvas size for an aspect ratio and a resolution ("1080p" = the short side). */
export function outputSize(aspect: AspectRatio, resolution: number): { width: number; height: number } {
  const a = ASPECTS[aspect]
  const even = (n: number): number => Math.round(n / 2) * 2
  if (a >= 1) return { width: even(resolution * a), height: resolution }
  return { width: resolution, height: even(resolution / a) }
}

export function computeLayout(
  W: number,
  H: number,
  aspect: AspectRatio,
  style: BrandStyle,
  srcW: number,
  srcH: number
): Layout {
  const minSide = Math.min(W, H)
  const pad = style.padding * minSide
  const availW = W - pad * 2
  const availH = H - pad * 2
  let frame: Rect
  if (frameModeFor(aspect) === 'fit') {
    const s = Math.min(availW / srcW, availH / srcH)
    const w = srcW * s
    const h = srcH * s
    frame = { x: (W - w) / 2, y: (H - h) / 2, w, h }
  } else {
    frame = { x: pad, y: pad, w: availW, h: availH }
  }
  return { W, H, frame, radius: style.radius * minSide, minSide }
}

export function frameAspectFor(project: Project): number {
  const { width, height } = project.videoSize
  if (frameModeFor(project.aspect) === 'fit') return width / height
  // In fill mode the frame takes the padded output area.
  const { width: W, height: H } = outputSize(project.aspect, 1080)
  const l = computeLayout(W, H, project.aspect, project.style, width, height)
  return l.frame.w / l.frame.h
}

function roundedRect(ctx: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D, r: Rect, radius: number): void {
  ctx.beginPath()
  ctx.roundRect(r.x, r.y, r.w, r.h, radius)
}

export type Ctx = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D

export function paintBackground(ctx: Ctx, style: BrandStyle, W: number, H: number, x = 0, y = 0): void {
  const bg = style.background
  if (bg.kind === 'color' || bg.colors.length < 2) {
    ctx.fillStyle = bg.colors[0] ?? '#000'
    ctx.fillRect(x, y, W, H)
    return
  }
  const rad = (bg.angle * Math.PI) / 180
  const cx = x + W / 2
  const cy = y + H / 2
  const len = (Math.abs(W * Math.sin(rad)) + Math.abs(H * Math.cos(rad))) / 2
  const dx = Math.sin(rad) * len
  const dy = -Math.cos(rad) * len
  const g = ctx.createLinearGradient(cx - dx, cy - dy, cx + dx, cy + dy)
  bg.colors.forEach((c, i) => g.addColorStop(i / (bg.colors.length - 1), c))
  ctx.fillStyle = g
  ctx.fillRect(x, y, W, H)
}

export interface DrawInput {
  source: CanvasImageSource | null
  srcW: number
  srcH: number
  viewport: Rect & { scale: number }
  clicks: ClickEvent[]
  /** Areas of the screen to hide. */
  blurs?: BlurRegion[]
  t: number
}

const RING_DURATION = 0.55

/**
 * Draws one output frame: background → shadow → rounded screen frame showing the
 * camera viewport (cropped from the full-resolution source) → hidden areas → click rings.
 */
export function drawComposite(ctx: Ctx, layout: Layout, style: BrandStyle, input: DrawInput): void {
  const { W, H, frame, radius, minSide } = layout
  ctx.save()
  ctx.imageSmoothingEnabled = true
  ctx.imageSmoothingQuality = 'high'
  paintBackground(ctx, style, W, H)

  const fullBleed = style.padding === 0
  if (style.shadow > 0 && !fullBleed) {
    ctx.save()
    ctx.shadowColor = `rgba(0,0,0,${0.55 * style.shadow})`
    ctx.shadowBlur = minSide * 0.045 * style.shadow
    ctx.shadowOffsetY = minSide * 0.012 * style.shadow
    ctx.fillStyle = '#000'
    roundedRect(ctx, frame, radius)
    ctx.fill()
    ctx.restore()
  }

  ctx.save()
  roundedRect(ctx, frame, radius)
  ctx.clip()
  const v = input.viewport
  if (input.source) {
    ctx.drawImage(input.source, v.x, v.y, v.w, v.h, frame.x, frame.y, frame.w, frame.h)
  } else {
    ctx.fillStyle = '#111'
    ctx.fillRect(frame.x, frame.y, frame.w, frame.h)
  }
  drawBlurs(ctx, input.blurs, input.t, input.source, input.srcW, input.srcH, v, frame)

  if (style.showClickRings) {
    for (const c of input.clicks) {
      const age = input.t - c.t
      if (age < 0 || age > RING_DURATION) continue
      const p = age / RING_DURATION
      const px = frame.x + ((c.x * input.srcW - v.x) / v.w) * frame.w
      const py = frame.y + ((c.y * input.srcH - v.y) / v.h) * frame.h
      const ease = 1 - Math.pow(1 - p, 3)
      const r = minSide * (0.012 + 0.028 * ease) * Math.sqrt(v.scale)
      ctx.globalAlpha = 1 - p
      ctx.lineWidth = minSide * 0.005 * Math.sqrt(v.scale)
      ctx.strokeStyle = style.clickRingColor
      ctx.beginPath()
      ctx.arc(px, py, r, 0, Math.PI * 2)
      ctx.stroke()
      ctx.globalAlpha = (1 - p) * 0.25
      ctx.fillStyle = style.clickRingColor
      ctx.fill()
      ctx.globalAlpha = 1
    }
  }
  ctx.restore()
  ctx.restore()
}
