import { useEffect, useMemo, useRef, useState } from 'react'
import type { BlurRegion, ZoomSegment } from '@shared/types'
import { newZoomId } from '@/engine/autoZoom'
import { useEditor } from '@/lib/editorStore'
import { formatTime } from '@/lib/media'
import { LEVEL_RATE } from '@/engine/silence'
import { detectAndApplySilences, setSilenceEnabled } from '@/lib/silenceActions'
import { addCaption } from '@/lib/captionActions'
import { setRangeEnd, setRangeStart } from '@/lib/rangeActions'
import { MIN_TRIM, trimAtPlayhead, trimRange, trimsFit } from '@/lib/trimActions'
import { addBlur, MIN_BLUR_LEN } from '@/lib/blurActions'

const MIN_ZOOM_LEN = 1
const MIN_CAPTION_LEN = 0.3
const MIN_RANGE = 0.5
const NEW_ZOOM_LEN = 3

type Drag =
  | { kind: 'seek' }
  | { kind: 'move'; id: string; offset: number; before: number; after: number; len: number; moved: boolean }
  | { kind: 'resize-start'; id: string; min: number; max: number }
  | { kind: 'resize-end'; id: string; min: number; max: number }
  | { kind: 'cap-move'; id: string; offset: number; len: number }
  | { kind: 'cap-start'; id: string }
  | { kind: 'cap-end'; id: string }
  | { kind: 'trim-move'; id: string; offset: number; len: number }
  | { kind: 'trim-start'; id: string }
  | { kind: 'trim-end'; id: string }
  | { kind: 'blur-move'; id: string; offset: number; len: number }
  | { kind: 'blur-start'; id: string }
  | { kind: 'blur-end'; id: string }
  | { kind: 'range-start' }
  | { kind: 'range-end' }
  | { kind: 'range-move'; offset: number; len: number }

/** Puts regions that overlap in time on separate rows, so each stays reachable. */
function lanes(blurs: BlurRegion[]): { lane: Map<string, number>; count: number } {
  const ends: number[] = []
  const lane = new Map<string, number>()
  for (const b of [...blurs].sort((x, y) => x.start - y.start)) {
    let i = ends.findIndex((e) => e <= b.start)
    if (i < 0) i = ends.length
    ends[i] = b.end
    lane.set(b.id, i)
  }
  return { lane, count: ends.length }
}

/** Neighbouring limits so zoom blocks never overlap. */
function limits(zooms: ZoomSegment[], id: string, duration: number): { before: number; after: number } {
  const sorted = [...zooms].sort((a, b) => a.start - b.start)
  const i = sorted.findIndex((z) => z.id === id)
  return { before: i > 0 ? sorted[i - 1].end : 0, after: i < sorted.length - 1 ? sorted[i + 1].start : duration }
}

/**
 * Time runs left→right (like every video player, also in Arabic UIs).
 * Each zoom is a block: drag to move, drag its edges to change its length, click to select.
 */
export function Timeline(): React.JSX.Element {
  const project = useEditor((s) => s.project)!
  const mouse = useEditor((s) => s.mouse)!
  const time = useEditor((s) => s.time)
  const selected = useEditor((s) => s.selectedZoomId)
  const selectedCaption = useEditor((s) => s.selectedCaptionId)
  const selectedTrim = useEditor((s) => s.selectedTrimId)
  const selectedBlur = useEditor((s) => s.selectedBlurId)
  const levels = useEditor((s) => s.levels)
  const levelsState = useEditor((s) => s.levelsState)
  const [detecting, setDetecting] = useState(false)
  const { seek, select, update } = useEditor.getState()

  const scrollRef = useRef<HTMLDivElement>(null)
  const [viewW, setViewW] = useState(800)
  const [zoomLevel, setZoomLevel] = useState(1) // 1 = whole recording fits
  const drag = useRef<Drag | null>(null)

  const duration = Math.max(project.duration, 0.1)
  const width = viewW * zoomLevel
  const pps = width / duration
  const xOf = (t: number): number => t * pps
  const tOf = (clientX: number): number => {
    const el = scrollRef.current!
    const r = el.getBoundingClientRect()
    return Math.max(0, Math.min(duration, (clientX - r.left + el.scrollLeft) / pps))
  }

  useEffect(() => {
    const el = scrollRef.current
    if (!el) return
    const ro = new ResizeObserver(() => setViewW(el.clientWidth - 2))
    ro.observe(el)
    return () => ro.disconnect()
  }, [])

  // keep the playhead visible while playing
  useEffect(() => {
    const el = scrollRef.current
    if (!el || zoomLevel === 1) return
    const x = xOf(time)
    if (x < el.scrollLeft || x > el.scrollLeft + el.clientWidth - 40) el.scrollLeft = x - 60
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [time])

  useEffect(() => {
    const onMove = (e: PointerEvent): void => {
      const d = drag.current
      if (!d) return
      const t = tOf(e.clientX)
      if (d.kind === 'seek') {
        seek(t)
        return
      }
      if (d.kind === 'range-start' || d.kind === 'range-end' || d.kind === 'range-move') {
        update(
          (p) => {
            const r = p.range
            if (!r) return
            if (d.kind === 'range-start') r.start = round(Math.max(0, Math.min(r.end - MIN_RANGE, t)))
            else if (d.kind === 'range-end') r.end = round(Math.min(duration, Math.max(r.start + MIN_RANGE, t)))
            else {
              const start = Math.max(0, Math.min(duration - d.len, t - d.offset))
              r.start = round(start)
              r.end = round(start + d.len)
            }
          },
          { history: false }
        )
        if (d.kind !== 'range-move') seek(t)
        return
      }
      if (d.kind === 'trim-move' || d.kind === 'trim-start' || d.kind === 'trim-end') {
        const p0 = useEditor.getState().project!
        const all = p0.trims ?? []
        const cur = all.find((x) => x.id === d.id)
        if (!cur) return
        const prevEnd = Math.max(0, ...all.filter((x) => x.id !== d.id && x.end <= cur.start).map((x) => x.end))
        const nextStart = Math.min(duration, ...all.filter((x) => x.id !== d.id && x.start >= cur.end).map((x) => x.start))
        const next = { ...cur }
        if (d.kind === 'trim-move') {
          next.start = round(Math.max(prevEnd, Math.min(nextStart - d.len, t - d.offset)))
          next.end = round(next.start + d.len)
        } else if (d.kind === 'trim-start') next.start = round(Math.max(prevEnd, Math.min(cur.end - MIN_TRIM, t)))
        else next.end = round(Math.min(nextStart, Math.max(cur.start + MIN_TRIM, t)))
        const trims = all.map((x) => (x.id === d.id ? next : x))
        // never let a cut swallow the whole video
        if (!trimsFit(p0, trims)) return
        update((p) => void (p.trims = trims), { history: false })
        // show the frame at the edge being moved
        if (d.kind !== 'trim-move') seek(d.kind === 'trim-start' ? next.start : next.end)
        return
      }
      if (d.kind === 'blur-move' || d.kind === 'blur-start' || d.kind === 'blur-end') {
        update(
          (p) => {
            const b = p.blurs?.find((x) => x.id === d.id)
            if (!b) return
            if (d.kind === 'blur-move') {
              b.start = round(Math.max(0, Math.min(duration - d.len, t - d.offset)))
              b.end = round(b.start + d.len)
            } else if (d.kind === 'blur-start') b.start = round(Math.max(0, Math.min(b.end - MIN_BLUR_LEN, t)))
            else b.end = round(Math.min(duration, Math.max(b.start + MIN_BLUR_LEN, t)))
          },
          { history: false }
        )
        if (d.kind !== 'blur-move') seek(t)
        return
      }
      if (d.kind === 'cap-move' || d.kind === 'cap-start' || d.kind === 'cap-end') {
        update(
          (p) => {
            const c = p.captions?.find((x) => x.id === d.id)
            if (!c) return
            if (d.kind === 'cap-move') {
              const start = Math.max(0, Math.min(duration - d.len, t - d.offset))
              c.start = round(start)
              c.end = round(start + d.len)
            } else if (d.kind === 'cap-start') c.start = round(Math.max(0, Math.min(c.end - MIN_CAPTION_LEN, t)))
            else c.end = round(Math.min(duration, Math.max(c.start + MIN_CAPTION_LEN, t)))
          },
          { history: false }
        )
        return
      }
      update(
        (p) => {
          const z = p.zooms.find((zz) => zz.id === d.id)
          if (!z) return
          if (d.kind === 'move') {
            const start = Math.max(d.before, Math.min(d.after - d.len, t - d.offset))
            z.start = round(start)
            z.end = round(start + d.len)
            d.moved = true
          } else if (d.kind === 'resize-start') {
            z.start = round(Math.max(d.min, Math.min(d.max, t)))
          } else {
            z.end = round(Math.max(d.min, Math.min(d.max, t)))
          }
        },
        { history: false }
      )
    }
    const onUp = (): void => {
      drag.current = null
    }
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
    return () => {
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pps])

  const beginZoomDrag = (e: React.PointerEvent, z: ZoomSegment, kind: 'move' | 'resize-start' | 'resize-end'): void => {
    e.stopPropagation()
    select(z.id)
    // one history entry for the whole drag
    update(() => undefined)
    const { before, after } = limits(project.zooms, z.id, duration)
    const t = tOf(e.clientX)
    if (kind === 'move') {
      drag.current = { kind, id: z.id, offset: t - z.start, before, after, len: z.end - z.start, moved: false }
    } else if (kind === 'resize-start') {
      drag.current = { kind, id: z.id, min: before, max: z.end - MIN_ZOOM_LEN }
    } else {
      drag.current = { kind, id: z.id, min: z.start + MIN_ZOOM_LEN, max: after }
    }
  }

  const beginCaptionDrag = (e: React.PointerEvent, id: string, kind: 'cap-move' | 'cap-start' | 'cap-end'): void => {
    e.stopPropagation()
    useEditor.getState().selectCaption(id)
    update(() => undefined)
    const c = project.captions!.find((x) => x.id === id)!
    drag.current =
      kind === 'cap-move' ? { kind, id, offset: tOf(e.clientX) - c.start, len: c.end - c.start } : { kind, id }
  }

  const beginTrimDrag = (e: React.PointerEvent, id: string, kind: 'trim-move' | 'trim-start' | 'trim-end'): void => {
    e.stopPropagation()
    useEditor.getState().selectTrim(id)
    update(() => undefined)
    const c = project.trims!.find((x) => x.id === id)!
    drag.current = kind === 'trim-move' ? { kind, id, offset: tOf(e.clientX) - c.start, len: c.end - c.start } : { kind, id }
  }

  const beginBlurDrag = (e: React.PointerEvent, id: string, kind: 'blur-move' | 'blur-start' | 'blur-end'): void => {
    e.stopPropagation()
    useEditor.getState().selectBlur(id)
    update(() => undefined)
    const c = project.blurs!.find((x) => x.id === id)!
    drag.current = kind === 'blur-move' ? { kind, id, offset: tOf(e.clientX) - c.start, len: c.end - c.start } : { kind, id }
  }

  const beginRangeDrag = (e: React.PointerEvent, kind: 'range-start' | 'range-end' | 'range-move'): void => {
    e.stopPropagation()
    const r = project.range
    if (!r) return
    update(() => undefined)
    drag.current =
      kind === 'range-move' ? { kind, offset: tOf(e.clientX) - r.start, len: r.end - r.start } : { kind }
  }

  const addZoomAt = (t: number): void => {
    const others = [...project.zooms].sort((a, b) => a.start - b.start)
    let start = Math.max(0, t - 0.5)
    let end = Math.min(duration, start + NEW_ZOOM_LEN)
    for (const z of others) {
      if (z.start < end && z.end > start) {
        // collides: try to fit right after it
        start = z.end
        end = Math.min(duration, start + NEW_ZOOM_LEN)
      }
    }
    if (end - start < MIN_ZOOM_LEN || others.some((z) => z.start < end && z.end > start)) return
    const id = newZoomId()
    update((p) => {
      p.zooms.push({ id, start: round(start), end: round(end), scale: 1.8, source: 'manual' })
      p.zooms.sort((a, b) => a.start - b.start)
    })
    select(id)
  }

  const cuts = project.cuts ?? []
  const range = project.range ?? null
  const trims = project.trims ?? []
  const blurs = project.blurs ?? []
  const blurLanes = lanes(blurs)
  const blurH = blurs.length ? blurLanes.count * 24 + 9 : 0
  const captions = project.captions ?? []
  const cutsOn = !!project.silence?.enabled
  const removedSec = cuts.reduce((sum, c) => sum + (c.end - c.start), 0)
  const micOffset = project.media.micOffset ?? 0

  // waveform path in (seconds, 0..1) coordinates
  const wave = useMemo(() => {
    if (!levels || levels.length === 0) return null
    const bins = Math.min(levels.length, 3000)
    const per = levels.length / bins
    const top: string[] = []
    const bottom: string[] = []
    for (let b = 0; b < bins; b++) {
      let m = -100
      const i1 = Math.min(levels.length, Math.floor((b + 1) * per))
      for (let i = Math.floor(b * per); i < i1; i++) if (levels[i] > m) m = levels[i]
      const h = Math.max(0.02, Math.min(1, (m + 62) / 52)) * 0.46
      const x = (micOffset + (b * per) / LEVEL_RATE).toFixed(3)
      top.push(`${x},${(0.5 - h).toFixed(3)}`)
      bottom.push(`${x},${(0.5 + h).toFixed(3)}`)
    }
    return `M${top.join('L')}L${bottom.reverse().join('L')}Z`
  }, [levels, micOffset])

  const removeCut = (id: string): void =>
    update((p) => {
      p.cuts = (p.cuts ?? []).filter((c) => c.id !== id)
    })

  // ticks every 1/2/5/10/30/60 s depending on density
  const step = [1, 2, 5, 10, 15, 30, 60, 120].find((s) => s * pps >= 70) ?? 300
  const ticks: number[] = []
  for (let t = 0; t <= duration; t += step) ticks.push(t)

  return (
    <div className="flex flex-col gap-2" dir="ltr">
      <div className="flex items-center justify-between px-1 text-xs text-ink-400" dir="rtl">
        <div className="flex flex-wrap items-center gap-2">
          <button
            className="rounded-md bg-ink-700 px-2.5 py-1 text-ink-200 hover:bg-ink-600"
            onClick={() => addZoomAt(time)}
          >
            + تكبير عند المؤشر
          </button>
          <button
            className="rounded-md bg-red-500/80 px-2.5 py-1 font-medium text-white hover:bg-red-500"
            onClick={trimAtPlayhead}
            title="يحذف جزءاً من الفيديو بدءاً من المؤشر، ثم اسحب حافتيه لضبطه (X)"
          >
            ✂ قص جزء
          </button>
          <button
            className="rounded-md bg-ink-700 px-2.5 py-1 text-ink-200 hover:bg-ink-600"
            onClick={() => addBlur(false)}
            title="يخفي منطقة من الشاشة: رقم، إيميل، رصيد"
          >
            + تغبيش
          </button>
          {project.media.mic && (
            <button
              className="rounded-md bg-red-500/80 px-2.5 py-1 font-medium text-white hover:bg-red-500 disabled:opacity-50"
              disabled={detecting || levelsState === 'error'}
              onClick={async () => {
                setDetecting(true)
                try {
                  const r = await detectAndApplySilences()
                  if (r && r.reason === 'no-speech') alert('لم أجد كلاماً واضحاً في الميكروفون، فلم أحذف شيئاً.')
                  else if (r && r.cuts.length === 0) alert('لا توجد سكتات طويلة تستحق الحذف.')
                } finally {
                  setDetecting(false)
                }
              }}
              title="يكتشف السكتات الطويلة ويحذفها من الفيديو المصدَّر"
            >
              {detecting || levelsState === 'loading' ? 'جارٍ تحليل الصوت…' : '✂ حذف السكتات'}
            </button>
          )}
          {range ? (
            <span className="flex items-center gap-1 rounded-md bg-gold-500/15 px-2 py-0.5 text-gold-500">
              المقطع المحدد <span className="num">{formatTime(range.start, true)} – {formatTime(range.end, true)}</span>
              <button className="rounded px-1 hover:bg-gold-500/20" onClick={() => setRangeStart(time)} title="البداية عند المؤشر (I)">
                ⇤
              </button>
              <button className="rounded px-1 hover:bg-gold-500/20" onClick={() => setRangeEnd(time)} title="النهاية عند المؤشر (O)">
                ⇥
              </button>
              <button
                className="rounded bg-red-500/80 px-1.5 text-white hover:bg-red-500"
                onClick={trimRange}
                title="حذف هذا المقطع من الفيديو"
              >
                ✂ احذفه
              </button>
              <button
                className="rounded px-1 hover:bg-gold-500/20"
                onClick={() => update((p) => void (p.range = null))}
                title="إلغاء التحديد"
              >
                ✕
              </button>
            </span>
          ) : (
            <button
              className="rounded-md bg-gold-500/80 px-2.5 py-1 font-medium text-ink-950 hover:bg-gold-500"
              onClick={() => setRangeStart(time)}
              title="حدّد جزءاً من التسجيل لتصديره وحده (I للبداية، O للنهاية)"
            >
              ⟦ تحديد مقطع
            </button>
          )}
          {cuts.length > 0 && (
            <label className="flex items-center gap-1.5 text-ink-300">
              <input type="checkbox" checked={cutsOn} onChange={(e) => setSilenceEnabled(e.target.checked)} />
              السكتات (<span className="num">{cuts.length}</span> · <span className="num">−{formatTime(removedSec)}</span>)
            </label>
          )}
          <span className="hidden 2xl:inline">اسحب الكتلة لتحريكها وحوافها لتغيير مدتها، وانقر مرتين على المسار لإضافة عنصر.</span>
        </div>
        <label className="flex items-center gap-2">
          تقريب الشريط
          <input
            type="range"
            min={1}
            max={Math.max(1, Math.min(40, duration / 4))}
            step={0.1}
            value={zoomLevel}
            onChange={(e) => setZoomLevel(Number(e.target.value))}
            className="w-28"
          />
        </label>
      </div>

      <div ref={scrollRef} className="relative overflow-x-auto overflow-y-hidden rounded-xl bg-ink-950 ring-1 ring-white/5">
        <div className="relative" style={{ width }}>
          {/* ruler */}
          <div
            className="relative h-6 cursor-pointer border-b border-white/5"
            onPointerDown={(e) => {
              drag.current = { kind: 'seek' }
              seek(tOf(e.clientX))
            }}
          >
            {ticks.map((t) => (
              <div key={t} className="absolute top-0 h-full border-l border-white/10" style={{ left: xOf(t) }}>
                <span className="num absolute left-1 top-1 text-[10px] text-ink-400">{formatTime(t)}</span>
              </div>
            ))}
            {range && (
              <div
                className="absolute inset-y-0.5 cursor-grab rounded-sm bg-gold-500/35 ring-1 ring-gold-500 active:cursor-grabbing"
                style={{ left: xOf(range.start), width: Math.max(4, xOf(range.end) - xOf(range.start)) }}
                onPointerDown={(e) => beginRangeDrag(e, 'range-move')}
                title="المقطع الذي سيُصدَّر — اسحبه أو اسحب حافتيه"
              >
                <span
                  className="absolute inset-y-0 -left-1 w-2.5 cursor-ew-resize rounded-sm bg-gold-500"
                  onPointerDown={(e) => beginRangeDrag(e, 'range-start')}
                />
                <span
                  className="absolute inset-y-0 -right-1 w-2.5 cursor-ew-resize rounded-sm bg-gold-500"
                  onPointerDown={(e) => beginRangeDrag(e, 'range-end')}
                />
              </div>
            )}
          </div>

          {/* screen clip */}
          <div
            className="relative h-9 cursor-pointer"
            onPointerDown={(e) => {
              drag.current = { kind: 'seek' }
              seek(tOf(e.clientX))
              select(null)
            }}
          >
            <div className="absolute inset-y-1.5 left-0 right-0 rounded-md bg-teal-500/25 ring-1 ring-teal-500/40">
              <span className="absolute left-2 top-1/2 -translate-y-1/2 text-[11px] text-teal-400" dir="rtl">
                الشاشة
              </span>
            </div>
            {/* parts removed by hand */}
            {trims.map((c) => {
              const sel = c.id === selectedTrim
              const w = Math.max(6, xOf(c.end) - xOf(c.start))
              return (
                <div
                  key={c.id}
                  className={`absolute inset-y-1 z-10 flex cursor-grab items-center overflow-hidden rounded-md text-[11px] font-bold text-white active:cursor-grabbing ${
                    sel ? 'bg-red-500 ring-2 ring-white/80' : 'bg-red-600/80 ring-1 ring-red-400 hover:bg-red-500'
                  }`}
                  style={{ left: xOf(c.start), width: w }}
                  onPointerDown={(e) => beginTrimDrag(e, c.id, 'trim-move')}
                  title={`جزء محذوف ${(c.end - c.start).toFixed(1)} ث — اسحب حافتيه، أو اضغط Delete لإرجاعه`}
                >
                  <span
                    className="absolute inset-y-0 left-0 w-2 cursor-ew-resize bg-white/25 hover:bg-white/60"
                    onPointerDown={(e) => beginTrimDrag(e, c.id, 'trim-start')}
                  />
                  {w > 52 && <span className="num pointer-events-none mx-auto">✂ {(c.end - c.start).toFixed(1)}s</span>}
                  <span
                    className="absolute inset-y-0 right-0 w-2 cursor-ew-resize bg-white/25 hover:bg-white/60"
                    onPointerDown={(e) => beginTrimDrag(e, c.id, 'trim-end')}
                  />
                </div>
              )
            })}
            {/* click markers */}
            {mouse.clicks
              .filter((c) => c.button === 'left')
              .map((c, i) => (
                <span
                  key={i}
                  className="absolute bottom-1.5 h-2 w-[2px] rounded bg-ember-400/80"
                  style={{ left: xOf(c.t) }}
                />
              ))}
          </div>

          {/* zoom track */}
          <div
            className="relative h-12 border-t border-white/5"
            onPointerDown={(e) => {
              select(null)
              drag.current = { kind: 'seek' }
              seek(tOf(e.clientX))
            }}
            onDoubleClick={(e) => addZoomAt(tOf(e.clientX))}
          >
            {project.zooms.map((z) => {
              const sel = z.id === selected
              const w = Math.max(6, xOf(z.end) - xOf(z.start))
              return (
                <div
                  key={z.id}
                  className={`absolute inset-y-1.5 flex cursor-grab items-center overflow-hidden rounded-md text-[11px] font-bold active:cursor-grabbing ${
                    sel
                      ? 'bg-ember-500 text-white ring-2 ring-white/80'
                      : 'bg-ember-500/40 text-white/90 ring-1 ring-ember-500/70 hover:bg-ember-500/60'
                  }`}
                  style={{ left: xOf(z.start), width: w }}
                  onPointerDown={(e) => beginZoomDrag(e, z, 'move')}
                  onDoubleClick={(e) => e.stopPropagation()}
                  title={`تكبير ×${z.scale.toFixed(1)}`}
                >
                  <span
                    className="absolute inset-y-0 left-0 w-2 cursor-ew-resize bg-white/0 hover:bg-white/30"
                    onPointerDown={(e) => beginZoomDrag(e, z, 'resize-start')}
                  />
                  {w > 44 && (
                    <span className="num pointer-events-none mx-auto px-2">
                      ×{z.scale.toFixed(1)}
                      {z.center ? ' •' : ''}
                    </span>
                  )}
                  <span
                    className="absolute inset-y-0 right-0 w-2 cursor-ew-resize bg-white/0 hover:bg-white/30"
                    onPointerDown={(e) => beginZoomDrag(e, z, 'resize-end')}
                  />
                </div>
              )
            })}
          </div>

          {/* captions */}
          <div
            className="relative h-10 border-t border-white/5"
            onPointerDown={(e) => {
              useEditor.getState().selectCaption(null)
              drag.current = { kind: 'seek' }
              seek(tOf(e.clientX))
            }}
            onDoubleClick={(e) => {
              seek(tOf(e.clientX))
              addCaption(captions.length ? captions[captions.length - 1].templateId : 'classic')
            }}
          >
            {captions.length === 0 && (
              <span className="pointer-events-none absolute left-2 top-1/2 -translate-y-1/2 text-[11px] text-ink-500" dir="rtl">
                الكتابة — انقر مرتين لإضافة نص
              </span>
            )}
            {captions.map((c) => {
              const sel = c.id === selectedCaption
              const w = Math.max(6, xOf(c.end) - xOf(c.start))
              return (
                <div
                  key={c.id}
                  className={`absolute inset-y-1.5 flex cursor-grab items-center overflow-hidden rounded-md text-[11px] active:cursor-grabbing ${
                    sel
                      ? 'bg-violet-500 text-white ring-2 ring-white/80'
                      : 'bg-violet-500/40 text-white/90 ring-1 ring-violet-400/70 hover:bg-violet-500/60'
                  }`}
                  style={{ left: xOf(c.start), width: w }}
                  onPointerDown={(e) => beginCaptionDrag(e, c.id, 'cap-move')}
                  onDoubleClick={(e) => e.stopPropagation()}
                  title={c.text}
                >
                  <span
                    className="absolute inset-y-0 left-0 w-2 cursor-ew-resize hover:bg-white/30"
                    onPointerDown={(e) => beginCaptionDrag(e, c.id, 'cap-start')}
                  />
                  {w > 30 && (
                    <span className="pointer-events-none mx-2 truncate" dir="auto">
                      {c.text.replace(/\*/g, '').split('\n')[0]}
                    </span>
                  )}
                  <span
                    className="absolute inset-y-0 right-0 w-2 cursor-ew-resize hover:bg-white/30"
                    onPointerDown={(e) => beginCaptionDrag(e, c.id, 'cap-end')}
                  />
                </div>
              )
            })}
          </div>

          {/* hidden areas (the row appears with the first one) */}
          {blurs.length > 0 && (
            <div
              className="relative border-t border-white/5"
              style={{ height: blurH }}
              onPointerDown={(e) => {
                useEditor.getState().selectBlur(null)
                drag.current = { kind: 'seek' }
                seek(tOf(e.clientX))
              }}
            >
              {blurs.map((b) => {
                const sel = b.id === selectedBlur
                const w = Math.max(6, xOf(b.end) - xOf(b.start))
                return (
                  <div
                    key={b.id}
                    className={`absolute flex h-5 cursor-grab items-center overflow-hidden rounded-md text-[11px] active:cursor-grabbing ${
                      sel
                        ? 'bg-sky-500 text-white ring-2 ring-white/80'
                        : 'bg-sky-500/30 text-white/90 ring-1 ring-sky-400/70 hover:bg-sky-500/50'
                    }`}
                    style={{ left: xOf(b.start), width: w, top: 6 + (blurLanes.lane.get(b.id) ?? 0) * 24 }}
                    onPointerDown={(e) => beginBlurDrag(e, b.id, 'blur-move')}
                    title="منطقة مخفية من الشاشة"
                  >
                    <span
                      className="absolute inset-y-0 left-0 w-2 cursor-ew-resize hover:bg-white/30"
                      onPointerDown={(e) => beginBlurDrag(e, b.id, 'blur-start')}
                    />
                    {w > 60 && (
                      <span className="pointer-events-none mx-2 truncate" dir="rtl">
                        {b.kind === 'solid' ? 'إخفاء كامل' : 'تغبيش'}
                      </span>
                    )}
                    <span
                      className="absolute inset-y-0 right-0 w-2 cursor-ew-resize hover:bg-white/30"
                      onPointerDown={(e) => beginBlurDrag(e, b.id, 'blur-end')}
                    />
                  </div>
                )
              })}
            </div>
          )}

          {/* mic + removed pauses */}
          {project.media.mic && (
            <div
              className="relative h-10 cursor-pointer border-t border-white/5"
              onPointerDown={(e) => {
                drag.current = { kind: 'seek' }
                seek(tOf(e.clientX))
                select(null)
              }}
            >
              {wave ? (
                <svg
                  className="pointer-events-none absolute inset-y-1 left-0"
                  style={{ width }}
                  height={32}
                  viewBox={`0 0 ${duration} 1`}
                  preserveAspectRatio="none"
                >
                  <path d={wave} className="fill-sky-400/50" />
                </svg>
              ) : (
                <span className="absolute left-2 top-1/2 -translate-y-1/2 text-[11px] text-ink-400" dir="rtl">
                  {levelsState === 'loading' ? 'جارٍ تحليل الصوت…' : 'الصوت'}
                </span>
              )}
              {cuts.map((c) => (
                <div
                  key={c.id}
                  className={`absolute inset-y-0.5 cursor-pointer rounded-sm ${
                    cutsOn
                      ? 'bg-[repeating-linear-gradient(135deg,rgba(239,68,68,0.55)_0_4px,rgba(239,68,68,0.25)_4px_8px)] ring-1 ring-red-500/80 hover:ring-white'
                      : 'border border-dashed border-red-500/60 hover:border-white/70'
                  }`}
                  style={{ left: xOf(c.start), width: Math.max(2, xOf(c.end) - xOf(c.start)) }}
                  title={`سكتة ${(c.end - c.start).toFixed(1)} ث — انقر لإرجاعها`}
                  onPointerDown={(e) => e.stopPropagation()}
                  onClick={() => removeCut(c.id)}
                />
              ))}
            </div>
          )}

          {/* removed pauses dim the tracks above */}
          {cutsOn &&
            cuts.map((c) => (
              <div
                key={`dim-${c.id}`}
                className="pointer-events-none absolute top-6 bg-black/45"
                style={{ left: xOf(c.start), width: xOf(c.end) - xOf(c.start), height: 126 + blurH }}
              />
            ))}
          {trims.map((c) => (
            <div
              key={`dim-${c.id}`}
              className="pointer-events-none absolute bottom-0 top-6 bg-black/60"
              style={{ left: xOf(c.start), width: xOf(c.end) - xOf(c.start) }}
            />
          ))}

          {/* outside the chosen part */}
          {range && (
            <>
              <div className="pointer-events-none absolute bottom-0 left-0 top-6 bg-black/50" style={{ width: xOf(range.start) }} />
              <div className="pointer-events-none absolute bottom-0 right-0 top-6 bg-black/50" style={{ left: xOf(range.end) }} />
            </>
          )}

          {/* playhead */}
          <div className="pointer-events-none absolute inset-y-0 z-20 w-0" style={{ left: xOf(time) }}>
            <div className="absolute -left-[5px] top-0 size-[10px] rotate-45 rounded-[2px] bg-white" />
            <div className="absolute inset-y-0 -left-px w-[2px] bg-white" />
          </div>
        </div>
      </div>
    </div>
  )
}

function round(n: number): number {
  return Math.round(n * 1000) / 1000
}
