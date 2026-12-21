import type { Caption } from '@shared/types'
import { parseCaption } from './captions'
import type { Program } from './program'

function stamp(sec: number): string {
  const ms = Math.max(0, Math.round(sec * 1000))
  const p = (n: number, w = 2): string => String(n).padStart(w, '0')
  return `${p(Math.floor(ms / 3600000))}:${p(Math.floor(ms / 60000) % 60)}:${p(Math.floor(ms / 1000) % 60)},${p(ms % 1000, 3)}`
}

/**
 * The captions as an SRT subtitle file, timed to the exported video (removed pauses, the chosen
 * part and the intro card included). A caption cut away entirely is left out.
 */
export function buildSrt(captions: Caption[] | undefined, program: Program): string {
  const items = [...(captions ?? [])].sort((a, b) => a.start - b.start)
  const out: string[] = []
  let n = 0
  for (const c of items) {
    const a = program.outputOf(c.start)
    const b = program.outputOf(c.end)
    if (b - a < 0.05) continue
    const text = parseCaption(c.text)
      .map((line) => line.map((w) => w.text).join(' '))
      .filter(Boolean)
      .join('\n')
    if (!text) continue
    n++
    out.push(`${n}\n${stamp(a)} --> ${stamp(b)}\n${text}\n`)
  }
  return out.join('\n')
}
