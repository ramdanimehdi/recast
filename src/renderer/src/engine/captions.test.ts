import { describe, expect, it } from 'vitest'
import { captionsAt, parseCaption } from './captions'
import { EditTimeline, exportCuts } from './silence'
import type { Caption, Project } from '@shared/types'
import { CAPTION_TEMPLATES } from '@shared/captions'

describe('parseCaption', () => {
  it('splits lines and words and marks *starred* words', () => {
    expect(parseCaption('ثلاث خطوات *فقط*\nابدأ الآن')).toEqual([
      [
        { text: 'ثلاث', accent: false },
        { text: 'خطوات', accent: false },
        { text: 'فقط', accent: true }
      ],
      [
        { text: 'ابدأ', accent: false },
        { text: 'الآن', accent: false }
      ]
    ])
  })

  it('keeps the accent across several words', () => {
    const words = parseCaption('هذا *السر الكبير* اليوم')[0]
    expect(words.map((w) => w.accent)).toEqual([false, true, true, false])
  })
})

describe('captionsAt', () => {
  const cap = (start: number, end: number, text = 'نص'): Caption => ({
    id: `${start}`,
    start,
    end,
    text,
    x: 0.5,
    y: 0.5,
    width: 0.8,
    templateId: 'classic',
    style: CAPTION_TEMPLATES[0].style
  })
  it('returns the captions on screen and skips empty ones', () => {
    const list = [cap(0, 2), cap(1, 3), cap(1, 3, '  ')]
    expect(captionsAt(list, 1.5).map((c) => c.id)).toEqual(['0', '1'])
    expect(captionsAt(list, 2)).toHaveLength(1)
  })
})

describe('exportCuts (range)', () => {
  const project = {
    duration: 60,
    range: { start: 10, end: 25 },
    cuts: [{ id: 'a', start: 15, end: 17, source: 'silence' }],
    silence: { enabled: true }
  } as unknown as Project

  it('exports only the chosen part, without its removed pauses', () => {
    const tl = new EditTimeline(exportCuts(project, true), project.duration)
    expect(tl.kept).toEqual([
      { start: 10, end: 15 },
      { start: 17, end: 25 }
    ])
    expect(tl.outDuration).toBeCloseTo(13)
    expect(tl.toSource(0)).toBeCloseTo(10)
  })

  it('ignores the range when exporting everything', () => {
    const tl = new EditTimeline(exportCuts(project, false), project.duration)
    expect(tl.outDuration).toBeCloseTo(58)
  })
})
