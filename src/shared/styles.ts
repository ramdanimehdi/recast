import type { BrandStyle } from './types'

/** Built-in brand templates. "رحلة الخبير" uses the Expert Journey palette. */
export const BUILTIN_STYLES: BrandStyle[] = [
  {
    id: 'expert-journey',
    name: 'رحلة الخبير',
    background: { kind: 'gradient', colors: ['#1A1A2E', '#1A7A6E'], angle: 135 },
    padding: 0.07,
    radius: 0.018,
    shadow: 0.7,
    clickRingColor: '#E8610A',
    showClickRings: true
  },
  {
    id: 'sunset',
    name: 'غروب',
    background: { kind: 'gradient', colors: ['#E8610A', '#C9A84C'], angle: 120 },
    padding: 0.07,
    radius: 0.02,
    shadow: 0.6,
    clickRingColor: '#1A1A2E',
    showClickRings: true
  },
  {
    id: 'minimal',
    name: 'بسيط',
    background: { kind: 'color', colors: ['#F3F1EC'], angle: 0 },
    padding: 0.05,
    radius: 0.014,
    shadow: 0.35,
    clickRingColor: '#1A7A6E',
    showClickRings: true
  },
  {
    id: 'none',
    name: 'بلا إطار',
    background: { kind: 'color', colors: ['#000000'], angle: 0 },
    padding: 0,
    radius: 0,
    shadow: 0,
    clickRingColor: '#E8610A',
    showClickRings: true
  }
]

export const BACKGROUND_PRESETS: { name: string; colors: string[]; kind: 'gradient' | 'color' }[] = [
  { name: 'ليل وتيل', kind: 'gradient', colors: ['#1A1A2E', '#1A7A6E'] },
  { name: 'برتقالي ذهبي', kind: 'gradient', colors: ['#E8610A', '#C9A84C'] },
  { name: 'تيل', kind: 'gradient', colors: ['#0F4C45', '#1A7A6E'] },
  { name: 'بنفسجي', kind: 'gradient', colors: ['#3B1E54', '#9B7EBD'] },
  { name: 'سماء', kind: 'gradient', colors: ['#0B3D91', '#4FC3F7'] },
  { name: 'وردي', kind: 'gradient', colors: ['#FF6B6B', '#FFD93D'] },
  { name: 'داكن', kind: 'color', colors: ['#1A1A2E'] },
  { name: 'فاتح', kind: 'color', colors: ['#F3F1EC'] }
]

export function getStyle(id: string): BrandStyle {
  const s = BUILTIN_STYLES.find((x) => x.id === id) ?? BUILTIN_STYLES[0]
  return structuredClone(s)
}
