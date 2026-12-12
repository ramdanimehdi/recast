import type { CaptionStyle } from './types'

/**
 * Fonts bundled with the app (Open Font License, from @fontsource) so captions export the same
 * on every machine, offline. `weights` = [regular, bold]; a font with one weight uses it for both.
 */
export interface CaptionFont {
  id: string
  family: string
  label: string
  weights: [number, number]
}

export const CAPTION_FONTS: CaptionFont[] = [
  { id: 'cairo', family: 'Cairo', label: 'القاهرة', weights: [600, 900] },
  { id: 'tajawal', family: 'Tajawal', label: 'تجوّل', weights: [500, 800] },
  { id: 'almarai', family: 'Almarai', label: 'المراعي', weights: [400, 800] },
  { id: 'changa', family: 'Changa', label: 'تشانغا', weights: [500, 800] },
  { id: 'readex', family: 'Readex Pro', label: 'ريدكس', weights: [400, 700] },
  { id: 'lalezar', family: 'Lalezar', label: 'لاله زار', weights: [400, 400] },
  { id: 'messiri', family: 'El Messiri', label: 'المسيري', weights: [700, 700] },
  { id: 'reem', family: 'Reem Kufi', label: 'ريم الكوفي', weights: [700, 700] },
  { id: 'lemonada', family: 'Lemonada', label: 'ليمونادة', weights: [700, 700] },
  { id: 'marhey', family: 'Marhey', label: 'مرحي', weights: [700, 700] },
  { id: 'rakkas', family: 'Rakkas', label: 'رقّاص', weights: [400, 400] },
  { id: 'amiri', family: 'Amiri', label: 'أميري', weights: [700, 700] },
  { id: 'ruqaa', family: 'Aref Ruqaa', label: 'رقعة', weights: [700, 700] }
]

export function captionFont(id: string): CaptionFont {
  return CAPTION_FONTS.find((f) => f.id === id) ?? CAPTION_FONTS[0]
}

export function fontWeight(style: Pick<CaptionStyle, 'font' | 'bold'>): number {
  const f = captionFont(style.font)
  return style.bold ? f.weights[1] : f.weights[0]
}

export interface CaptionTemplate {
  id: string
  name: string
  /** Where a new caption with this template goes (centre, fraction of the frame). */
  x: number
  y: number
  width: number
  sample: string
  style: CaptionStyle
}

const base: CaptionStyle = {
  font: 'cairo',
  bold: true,
  size: 0.07,
  color: '#ffffff',
  accent: '#e8610a',
  stroke: 0,
  strokeColor: '#000000',
  shadow: 'none',
  shadowColor: '#000000',
  box: 'none',
  boxColor: '#000000',
  boxOpacity: 0.75,
  animation: 'pop',
  align: 'center'
}

/** Ready-made looks, in the spirit of the caption presets of short-video apps. */
export const CAPTION_TEMPLATES: CaptionTemplate[] = [
  {
    id: 'classic',
    name: 'كلاسيك',
    x: 0.5,
    y: 0.78,
    width: 0.8,
    sample: 'نص *واضح* على أي خلفية',
    style: { ...base, stroke: 0.12, shadow: 'soft', accent: '#ffd60a' }
  },
  {
    id: 'bold-yellow',
    name: 'أصفر جريء',
    x: 0.5,
    y: 0.72,
    width: 0.8,
    sample: 'هذا *السر* الذي لا يخبرك به أحد',
    style: {
      ...base,
      font: 'lalezar',
      size: 0.085,
      color: '#ffe600',
      accent: '#3cff6b',
      stroke: 0.14,
      shadow: 'hard',
      animation: 'pop'
    }
  },
  {
    id: 'highlight',
    name: 'كلمة مميّزة',
    x: 0.5,
    y: 0.75,
    width: 0.8,
    sample: 'ثلاث خطوات *فقط*',
    style: { ...base, box: 'word', boxColor: '#e8610a', boxOpacity: 1, accent: '#ffffff', stroke: 0.06, shadow: 'soft' }
  },
  {
    id: 'karaoke',
    name: 'كلمة بكلمة',
    x: 0.5,
    y: 0.75,
    width: 0.8,
    sample: 'تظهر الكلمات واحدة تلو الأخرى',
    style: { ...base, size: 0.075, accent: '#3cff6b', stroke: 0.12, shadow: 'soft', animation: 'words' }
  },
  {
    id: 'boxed',
    name: 'صندوق',
    x: 0.5,
    y: 0.8,
    width: 0.8,
    sample: 'نص داخل صندوق داكن',
    style: { ...base, font: 'tajawal', size: 0.06, box: 'block', boxOpacity: 0.78, animation: 'fade' }
  },
  {
    id: 'subtitle',
    name: 'ترجمة',
    x: 0.5,
    y: 0.9,
    width: 0.86,
    sample: 'سطر ترجمة بسيط أسفل الفيديو',
    style: { ...base, font: 'tajawal', bold: false, size: 0.045, box: 'line', boxOpacity: 0.6, animation: 'fade' }
  },
  {
    id: 'lower-third',
    name: 'شريط سفلي',
    x: 0.3,
    y: 0.86,
    width: 0.5,
    sample: 'مهدي رمضاني\nمستشار المشاريع التدريبية',
    style: {
      ...base,
      font: 'almarai',
      size: 0.045,
      box: 'block',
      boxColor: '#e8610a',
      boxOpacity: 1,
      animation: 'slide',
      align: 'start'
    }
  },
  {
    id: 'neon',
    name: 'نيون',
    x: 0.5,
    y: 0.5,
    width: 0.8,
    sample: 'ضوء *نيون*',
    style: {
      ...base,
      font: 'changa',
      size: 0.09,
      color: '#7df9ff',
      accent: '#ff4fd8',
      shadow: 'glow',
      shadowColor: '#00e5ff',
      animation: 'fade'
    }
  },
  {
    id: 'typewriter',
    name: 'آلة كاتبة',
    x: 0.5,
    y: 0.5,
    width: 0.8,
    sample: 'تُكتب الحروف أمامك…',
    style: { ...base, font: 'readex', size: 0.06, shadow: 'soft', animation: 'typewriter' }
  },
  {
    id: 'bubble',
    name: 'فقاعة',
    x: 0.5,
    y: 0.3,
    width: 0.7,
    sample: 'سؤال *مهم*؟',
    style: {
      ...base,
      font: 'marhey',
      size: 0.065,
      color: '#1a1a2e',
      accent: '#e8610a',
      box: 'block',
      boxColor: '#ffffff',
      boxOpacity: 1,
      animation: 'pop'
    }
  },
  {
    id: 'calligraphy',
    name: 'خط عربي',
    x: 0.5,
    y: 0.5,
    width: 0.8,
    sample: 'بسم الله نبدأ',
    style: { ...base, font: 'ruqaa', size: 0.1, color: '#c9a84c', shadow: 'soft', animation: 'fade' }
  },
  {
    id: 'brand',
    name: 'هوية الخبير',
    x: 0.5,
    y: 0.8,
    width: 0.8,
    sample: 'رحلة *الخبير*',
    style: {
      ...base,
      font: 'tajawal',
      size: 0.065,
      accent: '#c9a84c',
      box: 'line',
      boxColor: '#1a7a6e',
      boxOpacity: 0.95,
      animation: 'slide'
    }
  }
]

export function captionTemplate(id: string): CaptionTemplate {
  return CAPTION_TEMPLATES.find((t) => t.id === id) ?? CAPTION_TEMPLATES[0]
}
