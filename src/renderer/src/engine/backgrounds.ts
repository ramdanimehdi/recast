import type { Rect } from './camera'
import type { Ctx } from './compositor'

/**
 * Procedural virtual backgrounds (resolution independent, slightly soft like a real room
 * out of focus). Each draws into the rect r.
 */
export function paintPreset(ctx: Ctx, id: string, r: Rect): void {
  const { x, y, w, h } = r
  const u = Math.min(w, h)
  ctx.save()
  ctx.beginPath()
  ctx.rect(x, y, w, h)
  ctx.clip()
  const lin = (stops: [number, string][], x0 = x, y0 = y, x1 = x, y1 = y + h): CanvasGradient => {
    const g = ctx.createLinearGradient(x0, y0, x1, y1)
    stops.forEach(([o, c]) => g.addColorStop(o, c))
    return g
  }
  const glow = (cx: number, cy: number, rad: number, color: string): void => {
    const g = ctx.createRadialGradient(cx, cy, 0, cx, cy, rad)
    g.addColorStop(0, color)
    g.addColorStop(1, 'rgba(0,0,0,0)')
    ctx.fillStyle = g
    ctx.fillRect(x, y, w, h)
  }
  switch (id) {
    case 'training': {
      ctx.fillStyle = lin([[0, '#f1e9dc'], [1, '#e4d6c0']])
      ctx.fillRect(x, y, w, h)
      ctx.fillStyle = '#fbfaf7'
      ctx.fillRect(x + w * 0.1, y + h * 0.14, w * 0.5, h * 0.34) // whiteboard
      ctx.strokeStyle = '#c8bca8'
      ctx.lineWidth = u * 0.012
      ctx.strokeRect(x + w * 0.1, y + h * 0.14, w * 0.5, h * 0.34)
      ctx.fillStyle = '#b89f7c'
      ctx.fillRect(x, y + h * 0.66, w, h * 0.34) // desk
      glow(x + w * 0.8, y + h * 0.2, u * 0.5, 'rgba(255,214,150,0.55)')
      break
    }
    case 'hr': {
      ctx.fillStyle = lin([[0, '#eaf3ec'], [1, '#b8d6c1']])
      ctx.fillRect(x, y, w, h)
      ctx.fillStyle = 'rgba(60,120,80,0.35)'
      for (let i = 0; i < 7; i++) {
        ctx.beginPath()
        ctx.ellipse(x + w * (0.08 + i * 0.03), y + h * (0.55 - i * 0.05), u * 0.08, u * 0.03, -0.6 + i * 0.25, 0, Math.PI * 2)
        ctx.fill()
      }
      glow(x + w * 0.7, y + h * 0.25, u * 0.6, 'rgba(255,255,255,0.6)')
      break
    }
    case 'marketing': {
      ctx.fillStyle = lin([[0, '#ff7a3d'], [1, '#e84a8a']], x, y, x + w, y + h)
      ctx.fillRect(x, y, w, h)
      const dots: [number, number, number][] = [[0.15, 0.2, 0.12], [0.8, 0.3, 0.16], [0.6, 0.75, 0.1], [0.25, 0.7, 0.08], [0.9, 0.85, 0.07]]
      dots.forEach(([dx, dy, dr]) => glow(x + w * dx, y + h * dy, u * dr * 1.6, 'rgba(255,240,200,0.45)'))
      break
    }
    case 'leadership': {
      ctx.fillStyle = lin([[0, '#1b2236'], [1, '#0c1020']])
      ctx.fillRect(x, y, w, h)
      for (let i = 0; i < 6; i++) {
        ctx.fillStyle = `rgba(201,168,76,${0.12 + (i % 3) * 0.05})`
        ctx.fillRect(x + w * (0.05 + i * 0.16), y + h * 0.1, w * 0.1, h * 0.75) // shelves of light
      }
      glow(x + w * 0.5, y, u * 0.7, 'rgba(201,168,76,0.25)')
      break
    }
    case 'sales': {
      ctx.fillStyle = lin([[0, '#127a6e'], [1, '#0b3f3a']])
      ctx.fillRect(x, y, w, h)
      ctx.fillStyle = 'rgba(255,255,255,0.12)'
      const bars = [0.25, 0.38, 0.33, 0.5, 0.62, 0.78]
      bars.forEach((bh, i) => ctx.fillRect(x + w * (0.1 + i * 0.14), y + h * (0.9 - bh), w * 0.09, h * bh))
      glow(x + w * 0.85, y + h * 0.15, u * 0.5, 'rgba(232,97,10,0.35)')
      break
    }
    case 'tech': {
      ctx.fillStyle = lin([[0, '#0d1b3d'], [1, '#102a5c']])
      ctx.fillRect(x, y, w, h)
      ctx.strokeStyle = 'rgba(120,180,255,0.15)'
      ctx.lineWidth = Math.max(1, u * 0.004)
      const step = u * 0.12
      for (let gx = x; gx < x + w; gx += step) {
        ctx.beginPath()
        ctx.moveTo(gx, y)
        ctx.lineTo(gx, y + h)
        ctx.stroke()
      }
      for (let gy = y; gy < y + h; gy += step) {
        ctx.beginPath()
        ctx.moveTo(x, gy)
        ctx.lineTo(x + w, gy)
        ctx.stroke()
      }
      glow(x + w * 0.3, y + h * 0.3, u * 0.5, 'rgba(80,160,255,0.35)')
      break
    }
    case 'office': {
      ctx.fillStyle = '#e3e6ea'
      ctx.fillRect(x, y, w, h)
      ctx.fillStyle = lin([[0, '#fdfbf5'], [1, '#efe7d6']])
      ctx.fillRect(x + w * 0.58, y + h * 0.08, w * 0.34, h * 0.6) // window
      ctx.fillStyle = 'rgba(0,0,0,0.06)'
      ctx.fillRect(x + w * 0.74, y + h * 0.08, w * 0.015, h * 0.6)
      glow(x + w * 0.75, y + h * 0.35, u * 0.6, 'rgba(255,248,230,0.7)')
      break
    }
    default: {
      // studio
      const g = ctx.createRadialGradient(x + w * 0.5, y + h * 0.35, 0, x + w * 0.5, y + h * 0.35, Math.max(w, h) * 0.8)
      g.addColorStop(0, '#2c5f5a')
      g.addColorStop(1, '#12212a')
      ctx.fillStyle = g
      ctx.fillRect(x, y, w, h)
    }
  }
  ctx.restore()
}
