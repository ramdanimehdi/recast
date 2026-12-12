import { useEditor } from './editorStore'

/** Default length of a new export range, in seconds. */
const NEW_RANGE = 10
const MIN_RANGE = 0.5
const round = (n: number): number => Math.round(n * 1000) / 1000

/** Marks where the part to export begins (key I). Creates the range when there is none. */
export function setRangeStart(t: number): void {
  useEditor.getState().update((p) => {
    const d = p.duration
    const r = p.range
    const start = Math.max(0, Math.min(t, d - MIN_RANGE))
    const end = r && r.end - start >= MIN_RANGE ? r.end : Math.min(d, start + NEW_RANGE)
    p.range = { start: round(start), end: round(end) }
  })
}

/** Marks where the part to export ends (key O). Creates the range when there is none. */
export function setRangeEnd(t: number): void {
  useEditor.getState().update((p) => {
    const d = p.duration
    const r = p.range
    const end = Math.min(d, Math.max(t, MIN_RANGE))
    const start = r && end - r.start >= MIN_RANGE ? r.start : Math.max(0, end - NEW_RANGE)
    p.range = { start: round(start), end: round(end) }
  })
}

export function clearRange(): void {
  useEditor.getState().update((p) => {
    p.range = null
  })
}
