import type { Project, TrimSegment } from '@shared/types'
import { activeCuts, keptSeconds } from '@/engine/silence'
import { useEditor } from './editorStore'

/** Length of a new cut made at the playhead, in seconds (its edges are then dragged). */
const NEW_TRIM = 2
export const MIN_TRIM = 0.1
/** The video never gets shorter than this. */
const MIN_KEPT = 0.5
const round = (n: number): number => Math.round(n * 1000) / 1000

let counter = 0
const newId = (): string => `trim-${Date.now().toString(36)}-${(counter++).toString(36)}`

/** Whether something is left of the video with these manual cuts. */
export function trimsFit(p: Project, trims: TrimSegment[]): boolean {
  return keptSeconds(activeCuts({ ...p, trims }), p.duration) >= MIN_KEPT
}

/** Adds a cut, joined with the manual cuts it overlaps. Returns null when nothing would be left. */
export function withTrim(p: Project, start: number, end: number): { trims: TrimSegment[]; id: string } | null {
  let a = Math.max(0, start)
  let b = Math.min(p.duration, end)
  if (b - a < MIN_TRIM) return null
  const rest: TrimSegment[] = []
  for (const t of p.trims ?? []) {
    if (t.start < b && t.end > a) {
      a = Math.min(a, t.start)
      b = Math.max(b, t.end)
    } else rest.push(t)
  }
  const id = newId()
  const trims = [...rest, { id, start: round(a), end: round(b) }].sort((x, y) => x.start - y.start)
  return trimsFit(p, trims) ? { trims, id } : null
}

function apply(start: number, end: number, clearRange: boolean): boolean {
  const s = useEditor.getState()
  if (!s.project) return false
  const r = withTrim(s.project, start, end)
  if (!r) return false
  s.update((p) => {
    p.trims = r.trims
    if (clearRange) p.range = null
  })
  s.selectTrim(r.id)
  return true
}

/** Key X: removes a short part from the playhead on; its edges are then dragged into place. */
export function trimAtPlayhead(): void {
  const s = useEditor.getState()
  const p = s.project
  if (!p) return
  s.setPlaying(false)
  const here = (p.trims ?? []).find((t) => s.time >= t.start && s.time < t.end)
  if (here) return s.selectTrim(here.id)
  const start = Math.max(0, Math.min(s.time, p.duration - 0.3))
  const next = (p.trims ?? []).find((t) => t.start > start)
  const len = Math.min(NEW_TRIM, p.duration / 4)
  if (!apply(start, Math.min(start + len, next?.start ?? Infinity), false)) alert('لا يمكن قص هذا الجزء: لن يبقى شيء من الفيديو.')
}

/** Removes the part chosen with I / O from the video. */
export function trimRange(): void {
  const r = useEditor.getState().project?.range
  if (r && !apply(r.start, r.end, true)) alert('لا يمكن حذف هذا المقطع: لن يبقى شيء من الفيديو.')
}

export function removeTrim(id: string): void {
  const s = useEditor.getState()
  s.update((p) => {
    p.trims = (p.trims ?? []).filter((t) => t.id !== id)
  })
  if (s.selectedTrimId === id) s.selectTrim(null)
}

/** Plays across a cut, to hear how the two sides join. */
export function playAcross(t: TrimSegment): void {
  const s = useEditor.getState()
  s.setPlaying(false)
  s.seek(Math.max(0, t.start - 2))
  // after the pause has reached the preview
  setTimeout(() => useEditor.getState().setPlaying(true), 80)
}
