import { useEffect, useRef, useState } from 'react'
import type { ZoomSegment } from '@shared/types'
import { newZoomId } from '@/engine/autoZoom'
import { useEditor } from '@/lib/editorStore'
import { formatTime } from '@/lib/media'

const MIN_ZOOM_LEN = 1
const NEW_ZOOM_LEN = 3

type Drag =
  | { kind: 'seek' }
  | { kind: 'move'; id: string; offset: number; before: number; after: number; len: number; moved: boolean }
  | { kind: 'resize-start'; id: string; min: number; max: number }
  | { kind: 'resize-end'; id: string; min: number; max: number }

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

  // ticks every 1/2/5/10/30/60 s depending on density
  const step = [1, 2, 5, 10, 15, 30, 60, 120].find((s) => s * pps >= 70) ?? 300
  const ticks: number[] = []
  for (let t = 0; t <= duration; t += step) ticks.push(t)

  return (
    <div className="flex flex-col gap-2" dir="ltr">
      <div className="flex items-center justify-between px-1 text-xs text-ink-400" dir="rtl">
        <div className="flex items-center gap-3">
          <button
            className="rounded-md bg-ink-700 px-2.5 py-1 text-ink-200 hover:bg-ink-600"
            onClick={() => addZoomAt(time)}
          >
            + تكبير عند المؤشر
          </button>
          <span>اسحب الكتلة لتحريكها، وحوافها لتغيير مدتها. انقر نقراً مزدوجاً على المسار لإضافة تكبير.</span>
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

          {/* playhead */}
          <div className="pointer-events-none absolute inset-y-0 w-0" style={{ left: xOf(time) }}>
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
