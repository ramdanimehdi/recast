import type { BrandStyle, TitleCard } from '@shared/types'
import { paintBackground, type Ctx } from './compositor'

/**
 * Intro and outro cards: the brand background, the coach's logo, a title and a line under it.
 * They fade in from the brand colour and out to it, so the cut to the recording stays soft.
 */

export const CARD_FONT = 'Cairo'
const FADE = 0.45

function luminance(hex: string): number {
  const m = /^#?([0-9a-f]{6})$/i.exec(hex.trim())
  if (!m) return 0
  const v = parseInt(m[1], 16)
  const ch = [(v >> 16) & 255, (v >> 8) & 255, v & 255].map((c) => {
    const s = c / 255
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4
  })
  return 0.2126 * ch[0] + 0.7152 * ch[1] + 0.0722 * ch[2]
}

export function cardTextColor(style: BrandStyle): string {
  const cols = style.background.colors
  const avg = cols.reduce((s, c) => s + luminance(c), 0) / Math.max(1, cols.length)
  return avg > 0.45 ? '#16161f' : '#ffffff'
}

const ease = (x: number): number => 1 - (1 - Math.min(1, Math.max(0, x))) ** 3

/** Lines that fit in maxW, words wrapped greedily (the browser shapes Arabic per line). */
/**
 * Keeps a phone number, a price or a link in its own reading order inside Arabic text:
 * "0550 00 00 00" would otherwise come out as "00 00 00 0550".
 */
export function isolateLtr(text: string): string {
  return text.replace(/[+(]?[0-9A-Za-z][0-9A-Za-z .,:/@_+()\-]*[0-9A-Za-z)]|[0-9A-Za-z]/g, (m) => `\u2066${m}\u2069`)
}

function wrap(ctx: Ctx, text: string, maxW: number): string[] {
  const lines: string[] = []
  for (const para of text.split('\n')) {
    let line = ''
    for (const w of para.split(/\s+/).filter(Boolean)) {
      const next = line ? `${line} ${w}` : w
      if (line && ctx.measureText(next).width > maxW) {
        lines.push(line)
        line = w
      } else line = next
    }
    if (line) lines.push(line)
  }
  return lines
}

export async function ensureCardFonts(): Promise<void> {
  if (typeof document === 'undefined') return
  await Promise.all([document.fonts.load(`900 40px "${CARD_FONT}"`), document.fonts.load(`600 40px "${CARD_FONT}"`)]).catch(() => undefined)
}

/**
 * @param local seconds since the card started
 * @param length the card's length in seconds
 */
export function drawTitleCard(
  ctx: Ctx,
  card: TitleCard,
  style: BrandStyle,
  logo: CanvasImageSource | null,
  W: number,
  H: number,
  local: number,
  length: number
): void {
  paintBackground(ctx, style, W, H)
  const minSide = Math.min(W, H)
  const fadeIn = ease(local / FADE)
  const fadeOut = ease((length - local) / FADE)
  const alpha = Math.min(fadeIn, fadeOut)
  const rise = (1 - ease(local / (FADE * 1.6))) * minSide * 0.03
  const color = cardTextColor(style)
  const accent = style.clickRingColor

  ctx.save()
  ctx.globalAlpha = alpha
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'
  ctx.direction = 'rtl'

  const titlePx = minSide * 0.085
  const subPx = minSide * 0.042
  const maxW = W * 0.82
  ctx.font = `900 ${titlePx}px "${CARD_FONT}"`
  const titleLines = card.title.trim() ? wrap(ctx, card.title.trim(), maxW) : []
  ctx.font = `600 ${subPx}px "${CARD_FONT}"`
  const subLines = card.subtitle.trim() ? wrap(ctx, card.subtitle.trim(), maxW) : []

  const logoH = logo ? minSide * (titleLines.length || subLines.length ? 0.2 : 0.3) : 0
  const gap = minSide * 0.035
  const barH = titleLines.length && subLines.length ? minSide * 0.008 : 0
  const blockH =
    logoH +
    (logo && (titleLines.length || subLines.length) ? gap : 0) +
    titleLines.length * titlePx * 1.25 +
    (barH ? gap * 2 + barH : 0) +
    subLines.length * subPx * 1.45
  let y = H / 2 - blockH / 2 + rise

  if (logo) {
    const iw = (logo as { width: number }).width || 1
    const ih = (logo as { height: number }).height || 1
    const lw = (logoH * iw) / ih
    const w = Math.min(lw, W * 0.6)
    const h = (w * ih) / iw
    ctx.drawImage(logo, W / 2 - w / 2, y + (logoH - h) / 2, w, h)
    y += logoH + (titleLines.length || subLines.length ? gap : 0)
  }
  ctx.fillStyle = color
  ctx.font = `900 ${titlePx}px "${CARD_FONT}"`
  for (const line of titleLines) {
    ctx.fillText(isolateLtr(line), W / 2, y + (titlePx * 1.25) / 2)
    y += titlePx * 1.25
  }
  if (barH) {
    y += gap
    const bw = minSide * 0.12 * ease((local - 0.15) / FADE)
    ctx.fillStyle = accent
    ctx.beginPath()
    ctx.roundRect(W / 2 - bw / 2, y, bw, barH, barH / 2)
    ctx.fill()
    y += barH + gap
  }
  ctx.fillStyle = color
  ctx.globalAlpha = alpha * 0.85
  ctx.font = `600 ${subPx}px "${CARD_FONT}"`
  for (const line of subLines) {
    ctx.fillText(isolateLtr(line), W / 2, y + (subPx * 1.45) / 2)
    y += subPx * 1.45
  }
  ctx.restore()
}
