import type { Caption, CaptionStyle } from '@shared/types'
import { captionFont, fontWeight } from '@shared/captions'
import type { Ctx } from './compositor'

/**
 * Captions ("الكتابة على الفيديو"): drawn on the output canvas by the preview and the exporter
 * with the same code. Words between *stars* get the accent colour. Arabic text is laid out right
 * to left word by word (each word is shaped by the browser), which also gives the per-word
 * effects: highlight pills, word-by-word reveal and the typewriter.
 */

export interface CaptionWord {
  text: string
  accent: boolean
  /** Position among all words of the caption. */
  index: number
  /** Number of characters before this word (for the typewriter). */
  charStart: number
  x: number
  w: number
}

export interface CaptionLine {
  words: CaptionWord[]
  x: number
  w: number
  /** Vertical centre of the line. */
  cy: number
}

export interface CaptionLayout {
  lines: CaptionLine[]
  px: number
  lineH: number
  /** The text block, without the box padding. */
  bounds: { x: number; y: number; w: number; h: number }
  wordCount: number
  charCount: number
}

export function fontString(style: CaptionStyle, px: number): string {
  return `${fontWeight(style)} ${px.toFixed(2)}px "${captionFont(style.font).family}"`
}

const ARABIC = /[؀-ۿݐ-ݿࢠ-ࣿﭐ-﷿ﹰ-﻿]/

/** Lines of words; `*` toggles the accent and is not shown. */
export function parseCaption(text: string): { text: string; accent: boolean }[][] {
  let accent = false
  return text.split('\n').map((para) => {
    const words: { text: string; accent: boolean }[] = []
    for (const raw of para.split(/\s+/)) {
      if (!raw) continue
      let out = ''
      let any = false
      for (const ch of raw) {
        if (ch === '*') {
          accent = !accent
          continue
        }
        out += ch
        if (accent) any = true
      }
      if (out) words.push({ text: out, accent: any })
    }
    return words
  })
}

export function layoutCaption(ctx: Ctx, cap: Caption, W: number, H: number): CaptionLayout {
  const style = cap.style
  const minSide = Math.min(W, H)
  const px = Math.max(4, style.size * minSide)
  ctx.font = fontString(style, px)
  const maxW = Math.max(px * 2, cap.width * W)
  const rtl = ARABIC.test(cap.text)
  const space = ctx.measureText(' ').width
  const lineH = px * 1.4

  // greedy wrap
  type Raw = { text: string; accent: boolean; w: number }
  const rawLines: Raw[][] = []
  for (const para of parseCaption(cap.text)) {
    let line: Raw[] = []
    let lw = 0
    for (const w of para) {
      const ww = ctx.measureText(w.text).width
      const add = line.length ? space + ww : ww
      if (line.length && lw + add > maxW) {
        rawLines.push(line)
        line = []
        lw = 0
      }
      line.push({ ...w, w: ww })
      lw += line.length > 1 ? space + ww : ww
    }
    if (line.length) rawLines.push(line)
  }

  const widths = rawLines.map((l) => l.reduce((s, w) => s + w.w, 0) + space * Math.max(0, l.length - 1))
  const blockW = Math.max(0, ...widths)
  const totalH = rawLines.length * lineH
  const cx = cap.x * W
  const top = cap.y * H - totalH / 2
  const left = cx - blockW / 2

  let index = 0
  let chars = 0
  const lines: CaptionLine[] = rawLines.map((raw, i) => {
    const lw = widths[i]
    const toRight = (style.align === 'start') === rtl // start = right edge in Arabic
    const x = style.align === 'center' ? cx - lw / 2 : toRight ? left + blockW - lw : left
    const words: CaptionWord[] = []
    let cursor = rtl ? x + lw : x
    for (const r of raw) {
      const wx = rtl ? cursor - r.w : cursor
      words.push({ text: r.text, accent: r.accent, index: index++, charStart: chars, x: wx, w: r.w })
      chars += [...r.text].length
      cursor = rtl ? wx - space : wx + r.w + space
    }
    return { words, x, w: lw, cy: top + i * lineH + lineH / 2 }
  })

  return { lines, px, lineH, bounds: { x: left, y: top, w: blockW, h: totalH }, wordCount: index, charCount: chars }
}

/** Box padding around the text, also used for the drag handle in the editor. */
export function boxPadding(px: number): { x: number; y: number } {
  return { x: px * 0.4, y: px * 0.12 }
}

export function captionsAt(captions: Caption[] | undefined, t: number): Caption[] {
  return (captions ?? []).filter((c) => t >= c.start && t < c.end && c.text.trim())
}

function rgba(hex: string, a: number): string {
  const h = hex.replace('#', '')
  const n = parseInt(h.length === 3 ? h.replace(/./g, (c) => c + c) : h.slice(0, 6), 16)
  return `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${a})`
}

const clamp01 = (v: number): number => Math.max(0, Math.min(1, v))
const easeOutCubic = (p: number): number => 1 - Math.pow(1 - p, 3)
const easeOutBack = (p: number): number => {
  const c1 = 1.70158
  const c3 = c1 + 1
  return 1 + c3 * Math.pow(p - 1, 3) + c1 * Math.pow(p - 1, 2)
}

interface Anim {
  alpha: number
  scale: number
  dy: number
  /** Characters shown (typewriter), Infinity = all. */
  chars: number
  /** Words shown ("words"), Infinity = all. */
  words: number
  /** Word in accent colour ("words"), -1 = none. */
  current: number
}

function animate(cap: Caption, L: CaptionLayout, t: number): Anim {
  const age = t - cap.start
  const dur = Math.max(0.05, cap.end - cap.start)
  const out = clamp01((dur - age) / 0.2)
  const a: Anim = { alpha: 1, scale: 1, dy: 0, chars: Infinity, words: Infinity, current: -1 }
  switch (cap.style.animation) {
    case 'fade':
      a.alpha = Math.min(clamp01(age / 0.25), out)
      break
    case 'pop':
      a.scale = 0.55 + 0.45 * easeOutBack(clamp01(age / 0.32))
      a.alpha = Math.min(clamp01(age / 0.12), out)
      break
    case 'slide': {
      const p = easeOutCubic(clamp01(age / 0.35))
      a.dy = (1 - p) * L.lineH * 0.8
      a.alpha = Math.min(p, out)
      break
    }
    case 'typewriter': {
      const span = Math.min(dur * 0.6, L.charCount * 0.055)
      a.chars = span > 0 ? Math.floor(L.charCount * clamp01(age / span)) : Infinity
      a.alpha = out
      break
    }
    case 'words': {
      const n = Math.max(1, L.wordCount)
      const shown = Math.min(n, Math.floor((age / (dur * 0.9)) * n) + 1)
      a.words = shown
      a.current = shown - 1
      a.alpha = out
      break
    }
    default:
      a.alpha = out
  }
  return a
}

/**
 * Draws one caption at recording time t (nothing outside its time). `settled` draws it in its
 * final state, without the entrance animation (the paused editor, so a new caption is visible).
 */
export function drawCaption(ctx: Ctx, cap: Caption, W: number, H: number, t: number, settled = false): void {
  if (t < cap.start || t >= cap.end || !cap.text.trim()) return
  const s = cap.style
  const L = layoutCaption(ctx, cap, W, H)
  if (!L.lines.length) return
  const an: Anim = settled
    ? { alpha: 1, scale: 1, dy: 0, chars: Infinity, words: Infinity, current: -1 }
    : animate(cap, L, t)
  if (an.alpha <= 0) return
  const { px, lineH, bounds } = L
  const pad = boxPadding(px)
  const radius = px * 0.28

  ctx.save()
  ctx.globalAlpha = an.alpha
  const cx = bounds.x + bounds.w / 2
  const cy = bounds.y + bounds.h / 2
  ctx.translate(cx, cy + an.dy)
  ctx.scale(an.scale, an.scale)
  ctx.translate(-cx, -cy)
  ctx.font = fontString(s, px)
  ctx.textAlign = 'left'
  ctx.textBaseline = 'middle'
  ctx.direction = 'ltr'
  ctx.lineJoin = 'round'
  ctx.miterLimit = 2

  // backgrounds
  if (s.box === 'block') {
    ctx.fillStyle = rgba(s.boxColor, s.boxOpacity)
    ctx.beginPath()
    ctx.roundRect(bounds.x - pad.x, bounds.y - pad.y, bounds.w + pad.x * 2, bounds.h + pad.y * 2, radius)
    ctx.fill()
  } else if (s.box === 'line') {
    ctx.fillStyle = rgba(s.boxColor, s.boxOpacity)
    for (const l of L.lines) {
      ctx.beginPath()
      ctx.roundRect(l.x - pad.x, l.cy - lineH / 2, l.w + pad.x * 2, lineH, radius)
      ctx.fill()
    }
  }

  const strokeW = s.stroke * px * 2
  for (const l of L.lines) {
    for (const w of l.words) {
      if (w.index >= an.words) continue
      let text = w.text
      if (an.chars !== Infinity) {
        const visible = an.chars - w.charStart
        if (visible <= 0) continue
        const chars = [...text]
        if (visible < chars.length) text = chars.slice(0, visible).join('')
      }
      const highlighted = w.accent || w.index === an.current
      const y = l.cy

      if (s.box === 'word' && highlighted) {
        ctx.fillStyle = rgba(s.boxColor, s.boxOpacity)
        ctx.beginPath()
        ctx.roundRect(w.x - px * 0.18, y - lineH * 0.42, w.w + px * 0.36, lineH * 0.84, radius)
        ctx.fill()
      }

      const color = highlighted ? s.accent : s.color
      if (s.shadow === 'hard') {
        const off = px * 0.07
        ctx.fillStyle = s.shadowColor
        if (strokeW > 0) {
          ctx.lineWidth = strokeW
          ctx.strokeStyle = s.shadowColor
          ctx.strokeText(text, w.x + off, y + off)
        }
        ctx.fillText(text, w.x + off, y + off)
      }
      if (s.shadow === 'soft') {
        ctx.shadowColor = rgba(s.shadowColor, 0.6)
        ctx.shadowBlur = px * 0.22
        ctx.shadowOffsetY = px * 0.05
      } else if (s.shadow === 'glow') {
        ctx.shadowColor = s.shadowColor
        ctx.shadowBlur = px * 0.5
      }
      if (strokeW > 0) {
        ctx.lineWidth = strokeW
        ctx.strokeStyle = s.strokeColor
        ctx.strokeText(text, w.x, y)
        if (s.shadow !== 'glow') {
          ctx.shadowColor = 'transparent'
          ctx.shadowBlur = 0
          ctx.shadowOffsetY = 0
        }
      }
      ctx.fillStyle = color
      ctx.fillText(text, w.x, y)
      if (s.shadow === 'glow') ctx.fillText(text, w.x, y)
      ctx.shadowColor = 'transparent'
      ctx.shadowBlur = 0
      ctx.shadowOffsetY = 0
    }
  }
  ctx.restore()
}

export function drawCaptions(
  ctx: Ctx,
  captions: Caption[] | undefined,
  W: number,
  H: number,
  t: number,
  settled = false
): void {
  for (const c of captions ?? []) drawCaption(ctx, c, W, H, t, settled)
}

/** Loads the bundled fonts the captions use, so the first frame is not drawn in a fallback font. */
export async function ensureCaptionFonts(captions: Caption[] | undefined): Promise<void> {
  const seen = new Set<string>()
  const loads: Promise<unknown>[] = []
  for (const c of captions ?? []) {
    const f = fontString(c.style, 32)
    if (seen.has(f)) continue
    seen.add(f)
    loads.push(document.fonts.load(f, 'أبجد هوز abc 123').catch(() => undefined))
  }
  await Promise.all(loads)
}
