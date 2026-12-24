import type { CutSegment, MouseTrack, Project, SilenceSettings } from '@shared/types'

/**
 * Silence removal ("حذف السكتات").
 *
 * The mic is measured once into a loudness envelope (dB every 10 ms). Silences are the long runs
 * below a threshold placed between the room's noise floor and the coach's voice level, so it
 * adapts to every mic and room without setup. A little pause is kept on each side of a cut so
 * speech is never clipped, and nothing is cut while the coach clicks, types or scrolls (a silent
 * demo on screen is content, not dead air).
 *
 * Cuts are stored in recording time; the exporter and the preview map output time ↔ recording
 * time through an EditTimeline, so zooms, camera moves and clicks need no change.
 */

export const LEVEL_RATE = 100 // envelope windows per second

export const DEFAULT_SILENCE: SilenceSettings = {
  enabled: false,
  threshold: 0.3,
  minSilence: 0.6,
  padding: 0.15,
  keepActivity: true
}

export function silenceSettings(p: Project): SilenceSettings {
  return { ...DEFAULT_SILENCE, ...p.silence }
}

/** Everything removed from the preview and the export right now: pauses (when on) + manual cuts. */
export function activeCuts(p: Project): Range[] {
  return [...(p.silence?.enabled ? (p.cuts ?? []) : []), ...(p.trims ?? [])]
}

/** Seconds left of a recording once these parts are removed. */
export function keptSeconds(cuts: Range[], duration: number): number {
  const removed = mergeRanges(
    cuts.map((c) => ({ start: Math.max(0, c.start), end: Math.min(duration, c.end) })).filter((c) => c.end > c.start)
  )
  return duration - removed.reduce((s, r) => s + (r.end - r.start), 0)
}

/**
 * Everything left out of an export: the removed parts, plus what lies outside the chosen range
 * when only a part of the recording is exported.
 */
export function exportCuts(p: Project, onlyRange: boolean): Range[] {
  const cuts: Range[] = [...activeCuts(p)]
  const r = p.range
  if (onlyRange && r && r.end - r.start > 0.05) {
    if (r.start > 0) cuts.push({ start: 0, end: r.start })
    if (r.end < p.duration) cuts.push({ start: r.end, end: p.duration })
  }
  return cuts
}

export interface Range {
  start: number
  end: number
}

function percentile(sorted: Float32Array, q: number): number {
  if (sorted.length === 0) return -100
  return sorted[Math.min(sorted.length - 1, Math.max(0, Math.floor(q * (sorted.length - 1))))]
}

export interface DetectResult {
  cuts: CutSegment[]
  /** 'no-speech' when the mic shows no clear voice (muted mic, only noise). */
  reason?: 'no-speech'
  noiseFloor: number
  voiceLevel: number
  thresholdDb: number
}

let cutCounter = 0
const newCutId = (): string => `cut-${Date.now().toString(36)}-${(cutCounter++).toString(36)}`

/** Times (recording seconds) where the coach clicked, typed or scrolled. */
export function activityTimes(mouse: MouseTrack): number[] {
  return [...mouse.clicks.map((c) => c.t), ...mouse.keys.map((k) => k.t), ...mouse.scrolls.map((s) => s.t)].sort(
    (a, b) => a - b
  )
}

/**
 * @param levels dB per 10 ms window, in mic time
 * @param micOffset seconds the mic started after the screen (mic time + offset = recording time)
 */
export function detectSilences(
  levels: Float32Array,
  micOffset: number,
  duration: number,
  settings: SilenceSettings,
  activity: number[] = []
): DetectResult {
  const sorted = Float32Array.from(levels).sort()
  const noiseFloor = Math.max(-90, percentile(sorted, 0.1))
  const voiceLevel = percentile(sorted, 0.95)
  const thresholdDb = noiseFloor + (voiceLevel - noiseFloor) * settings.threshold
  const base = { noiseFloor, voiceLevel, thresholdDb }
  if (levels.length === 0 || voiceLevel - noiseFloor < 12) return { cuts: [], reason: 'no-speech', ...base }

  // speech windows, held open 80 ms on each side so consonants and breaths stay with the word
  const n = levels.length
  const HOLD = 8
  const speech = new Uint8Array(n)
  for (let i = 0; i < n; i++) {
    if (levels[i] > thresholdDb) {
      const a = Math.max(0, i - HOLD)
      const b = Math.min(n - 1, i + HOLD)
      for (let j = a; j <= b; j++) speech[j] = 1
    }
  }

  // silent runs in recording time
  let runs: Range[] = []
  let i = 0
  while (i < n) {
    if (speech[i]) {
      i++
      continue
    }
    let j = i
    while (j < n && !speech[j]) j++
    runs.push({ start: i / LEVEL_RATE + micOffset, end: j / LEVEL_RATE + micOffset })
    i = j
  }
  // the mic ending a little before the screen: the tail is part of the last run
  const micEnd = n / LEVEL_RATE + micOffset
  if (runs.length && Math.abs(runs[runs.length - 1].end - micEnd) < 1e-6 && micEnd < duration) {
    runs[runs.length - 1].end = duration
  }
  runs = runs
    .map((r) => ({ start: Math.max(0, r.start), end: Math.min(duration, r.end) }))
    .filter((r) => r.end > r.start)

  // keep silent demos: no cut from just before an action to a moment after it
  if (settings.keepActivity && activity.length) {
    const protect = mergeRanges(activity.map((t) => ({ start: t - 0.4, end: t + 0.8 })))
    runs = subtractRanges(runs, protect)
  }

  const cuts: CutSegment[] = []
  for (const r of runs) {
    if (r.end - r.start < settings.minSilence) continue
    // no padding needed at the very start / end of the recording
    const start = r.start <= 0.001 ? 0 : r.start + settings.padding
    const end = r.end >= duration - 0.001 ? duration : r.end - settings.padding
    if (end - start < 0.1) continue
    cuts.push({ id: newCutId(), start: round(start), end: round(end), source: 'silence' })
  }
  // never cut the whole recording
  const kept = duration - cuts.reduce((s, c) => s + (c.end - c.start), 0)
  if (kept < 0.5) return { cuts: [], reason: 'no-speech', ...base }
  return { cuts, ...base }
}

export function mergeRanges(ranges: Range[]): Range[] {
  const s = [...ranges].sort((a, b) => a.start - b.start)
  const out: Range[] = []
  for (const r of s) {
    const last = out[out.length - 1]
    if (last && r.start <= last.end) last.end = Math.max(last.end, r.end)
    else out.push({ start: r.start, end: r.end })
  }
  return out
}

/** a − b, both sorted and non-overlapping. */
export function subtractRanges(a: Range[], b: Range[]): Range[] {
  const out: Range[] = []
  let j = 0
  for (const r of a) {
    let cur = r.start
    while (j < b.length && b[j].end <= cur) j++
    let k = j
    while (k < b.length && b[k].start < r.end) {
      if (b[k].start > cur) out.push({ start: cur, end: b[k].start })
      cur = Math.max(cur, b[k].end)
      k++
    }
    if (cur < r.end) out.push({ start: cur, end: r.end })
  }
  return out
}

/**
 * Output time ↔ recording time once the cuts are removed.
 * kept[k] plays from outStart[k] in the exported video.
 */
export class EditTimeline {
  readonly kept: Range[]
  readonly outStart: number[]
  readonly outDuration: number

  constructor(
    cuts: Range[],
    readonly duration: number
  ) {
    const removed = mergeRanges(
      cuts
        .map((c) => ({ start: Math.max(0, c.start), end: Math.min(duration, c.end) }))
        .filter((c) => c.end > c.start)
    )
    this.kept = subtractRanges([{ start: 0, end: duration }], removed).filter((r) => r.end - r.start > 1e-6)
    if (this.kept.length === 0) this.kept = [{ start: 0, end: duration }]
    this.outStart = []
    let acc = 0
    for (const r of this.kept) {
      this.outStart.push(acc)
      acc += r.end - r.start
    }
    this.outDuration = acc
  }

  get hasCuts(): boolean {
    return this.outDuration < this.duration - 1e-6
  }

  /** Recording time shown at output time t. */
  toSource(t: number): number {
    const k = this.indexAtOut(t)
    const r = this.kept[k]
    return Math.min(r.end, r.start + (t - this.outStart[k]))
  }

  /** Output time of recording time t (a time inside a cut maps to where the next part starts). */
  toOutput(t: number): number {
    for (let k = 0; k < this.kept.length; k++) {
      const r = this.kept[k]
      if (t < r.start) return this.outStart[k]
      if (t <= r.end) return this.outStart[k] + (t - r.start)
    }
    return this.outDuration
  }

  /** The removed part that contains recording time t, if any. */
  cutAt(t: number): Range | null {
    let prevEnd = 0
    for (const r of this.kept) {
      if (t < r.start - 1e-6) return t >= prevEnd ? { start: prevEnd, end: r.start } : null
      if (t < r.end) return null
      prevEnd = r.end
    }
    return t >= prevEnd && prevEnd < this.duration ? { start: prevEnd, end: this.duration } : null
  }

  private indexAtOut(t: number): number {
    let lo = 0
    let hi = this.kept.length - 1
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1
      if (this.outStart[mid] <= t) lo = mid
      else hi = mid - 1
    }
    return lo
  }
}

function round(n: number): number {
  return Math.round(n * 1000) / 1000
}
