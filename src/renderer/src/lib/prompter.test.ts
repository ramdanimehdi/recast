import { describe, expect, it } from 'vitest'
import { countWords, readingSeconds, scrollSpeed } from './prompter'

describe('teleprompter timing', () => {
  it('counts Arabic words across lines', () => {
    expect(countWords('  مرحباً بكم\nفي هذا   الدرس ')).toBe(5)
    expect(countWords('')).toBe(0)
  })
  it('scrolls the whole text in its reading time, whatever the text size', () => {
    const text = Array(60).fill('كلمة').join(' ')
    expect(readingSeconds(text, 120)).toBeCloseTo(30)
    expect(scrollSpeed(text, 600, 120) * 30).toBeCloseTo(600)
    expect(scrollSpeed(text, 1200, 120) * 30).toBeCloseTo(1200)
    expect(scrollSpeed('', 100, 120)).toBe(0)
  })
})
