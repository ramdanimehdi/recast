/** Teleprompter timing. Speed is in words per minute, so it does not depend on the text size. */

export const MIN_WPM = 60
export const MAX_WPM = 240
export const DEFAULT_WPM = 120

export function countWords(text: string): number {
  return text.trim().split(/\s+/).filter(Boolean).length
}

export function readingSeconds(text: string, wpm = DEFAULT_WPM): number {
  return (countWords(text) / wpm) * 60
}

/** Pixels per second that scroll `height` px of text in the time it takes to read it. */
export function scrollSpeed(text: string, height: number, wpm: number): number {
  const s = readingSeconds(text, wpm)
  return s > 0 ? height / s : 0
}

const VIEW_KEY = 'recast.prompter.view'
export interface PrompterView {
  wpm: number
  size: number
}

/** Speed and text size are kept from one recording to the next. */
export function loadPrompterView(): PrompterView {
  let v: Partial<PrompterView> = {}
  try {
    v = JSON.parse(localStorage.getItem(VIEW_KEY) ?? '{}') as Partial<PrompterView>
  } catch {
    // start from the defaults
  }
  const num = (x: unknown, lo: number, hi: number, d: number): number =>
    typeof x === 'number' && Number.isFinite(x) ? Math.min(hi, Math.max(lo, x)) : d
  return { wpm: num(v.wpm, MIN_WPM, MAX_WPM, DEFAULT_WPM), size: num(v.size, 18, 56, 30) }
}

export function savePrompterView(v: PrompterView): void {
  localStorage.setItem(VIEW_KEY, JSON.stringify(v))
}
