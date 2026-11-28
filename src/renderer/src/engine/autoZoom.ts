import type { MouseTrack, ZoomSegment } from '@shared/types'

export interface AutoZoomOptions {
  scale: number
  /** Start the zoom this long before the first click, so the ease-in finishes on the action. */
  leadIn: number
  /** Keep the zoom at least this long after the last click of a group. */
  hold: number
  /** Clicks closer in time than this belong to the same zoom. */
  groupGap: number
  /** Two zooms separated by less than this are merged (the camera pans instead of out-and-in). */
  mergeGap: number
  minDuration: number
  maxPerMinute: number
  /** Typing bursts with at least this many keys trigger a zoom (cursor position is used). */
  typingMinKeys: number
}

export const DEFAULT_AUTO_ZOOM: AutoZoomOptions = {
  scale: 1.8,
  leadIn: 0.6,
  hold: 1.6,
  groupGap: 2.5,
  mergeGap: 1.2,
  minDuration: 2.6,
  maxPerMinute: 6,
  typingMinKeys: 4
}

interface Activity {
  t: number
  weight: number
}

let idCounter = 0
export const newZoomId = (): string => `z${Date.now().toString(36)}${(idCounter++).toString(36)}`

/** Collapses keystrokes into typing bursts (gap < 1 s). */
function typingBursts(track: MouseTrack, minKeys: number): Activity[] {
  const out: Activity[] = []
  let start = -1
  let last = -1
  let count = 0
  const flush = (): void => {
    if (count >= minKeys) out.push({ t: start, weight: 0.6 })
  }
  for (const k of track.keys) {
    if (k.kind !== 'type') continue
    if (last >= 0 && k.t - last < 1) {
      count++
    } else {
      flush()
      start = k.t
      count = 1
    }
    last = k.t
  }
  flush()
  return out
}

/**
 * Builds automatic zoom segments from the mouse track.
 * Rules (to avoid "zoom sickness"):
 *  - clicks close in time are grouped into one zoom,
 *  - every zoom lasts at least `minDuration`,
 *  - zooms separated by a short gap are merged,
 *  - at most `maxPerMinute` zooms in any 60 s window (the busiest groups win).
 */
export function generateAutoZooms(
  track: MouseTrack,
  duration: number,
  opts: AutoZoomOptions = DEFAULT_AUTO_ZOOM
): ZoomSegment[] {
  const activities: Activity[] = [
    ...track.clicks.filter((c) => c.button === 'left').map((c) => ({ t: c.t, weight: 1 })),
    ...typingBursts(track, opts.typingMinKeys)
  ].sort((a, b) => a.t - b.t)

  // 1. group activity close in time
  const groups: { first: number; last: number; weight: number }[] = []
  for (const a of activities) {
    const g = groups[groups.length - 1]
    if (g && a.t - g.last <= opts.groupGap) {
      g.last = a.t
      g.weight += a.weight
    } else {
      groups.push({ first: a.t, last: a.t, weight: a.weight })
    }
  }

  // 2. groups → time ranges
  let ranges = groups.map((g) => {
    const start = Math.max(0, g.first - opts.leadIn)
    const end = Math.min(duration, Math.max(g.last + opts.hold, start + opts.minDuration))
    return { start, end, weight: g.weight }
  })

  // 3. merge ranges that overlap or nearly touch
  const merged: typeof ranges = []
  for (const r of ranges) {
    const prev = merged[merged.length - 1]
    if (prev && r.start - prev.end < opts.mergeGap) {
      prev.end = Math.max(prev.end, r.end)
      prev.weight += r.weight
    } else {
      merged.push({ ...r })
    }
  }
  ranges = merged.filter((r) => r.end - r.start >= 0.8)

  // 4. density cap: keep the busiest ranges, then restore time order
  const kept: typeof ranges = []
  for (const r of [...ranges].sort((a, b) => b.weight - a.weight)) {
    const inWindow = kept.filter((k) => Math.abs(k.start - r.start) < 60).length
    if (inWindow < opts.maxPerMinute) kept.push(r)
  }
  kept.sort((a, b) => a.start - b.start)

  return kept.map((r) => ({
    id: newZoomId(),
    start: round3(r.start),
    end: round3(r.end),
    scale: opts.scale,
    source: 'auto' as const
  }))
}

function round3(n: number): number {
  return Math.round(n * 1000) / 1000
}
