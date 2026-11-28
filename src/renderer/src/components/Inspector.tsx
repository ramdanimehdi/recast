import { useState } from 'react'
import { BACKGROUND_PRESETS, BUILTIN_STYLES } from '@shared/styles'
import type { BrandStyle } from '@shared/types'
import { generateAutoZooms } from '@/engine/autoZoom'
import { useEditor } from '@/lib/editorStore'
import { formatTime } from '@/lib/media'
import { backgroundCss, StylePreview } from './StylePreview'

type Tab = 'zoom' | 'style'

export function Inspector(): React.JSX.Element {
  const [tab, setTab] = useState<Tab>('zoom')
  return (
    <aside className="flex w-[300px] shrink-0 flex-col overflow-hidden rounded-2xl bg-ink-850">
      <div className="flex gap-1 border-b border-white/5 p-2">
        {(
          [
            ['zoom', 'التكبير'],
            ['style', 'التصميم']
          ] as const
        ).map(([k, label]) => (
          <button
            key={k}
            onClick={() => setTab(k)}
            className={`flex-1 rounded-lg py-2 text-sm font-medium transition ${
              tab === k ? 'bg-ink-700 text-white' : 'text-ink-400 hover:text-ink-200'
            }`}
          >
            {label}
          </button>
        ))}
      </div>
      <div className="flex-1 overflow-y-auto p-4">{tab === 'zoom' ? <ZoomPanel /> : <StylePanel />}</div>
    </aside>
  )
}

function Field({ label, children, hint }: { label: string; children: React.ReactNode; hint?: string }): React.JSX.Element {
  return (
    <div className="mb-5">
      <div className="mb-2 flex items-center justify-between text-xs">
        <span className="font-medium text-ink-300">{label}</span>
        {hint && <span className="num text-ink-400">{hint}</span>}
      </div>
      {children}
    </div>
  )
}

function ZoomPanel(): React.JSX.Element {
  const project = useEditor((s) => s.project)!
  const mouse = useEditor((s) => s.mouse)!
  const selectedId = useEditor((s) => s.selectedZoomId)
  const pickCenter = useEditor((s) => s.pickCenter)
  const { update, select, seek, setPickCenter } = useEditor.getState()
  const z = project.zooms.find((x) => x.id === selectedId)

  if (z) {
    return (
      <div>
        <div className="mb-4 flex items-center justify-between">
          <h3 className="text-sm font-bold">تكبير محدد</h3>
          <button className="text-xs text-ink-400 hover:text-ink-200" onClick={() => select(null)}>
            رجوع
          </button>
        </div>
        <div className="num mb-4 rounded-lg bg-ink-800 px-3 py-2 text-xs text-ink-300">
          {formatTime(z.start, true)} → {formatTime(z.end, true)} ({(z.end - z.start).toFixed(1)}s)
        </div>
        <Field label="قوة التكبير" hint={`×${z.scale.toFixed(1)}`}>
          <input
            type="range"
            min={1.2}
            max={3}
            step={0.1}
            value={z.scale}
            className="w-full"
            onPointerDown={() => update(() => undefined)}
            onChange={(e) =>
              update(
                (p) => {
                  const zz = p.zooms.find((x) => x.id === z.id)
                  if (zz) zz.scale = Number(e.target.value)
                },
                { history: false }
              )
            }
          />
        </Field>
        <Field label="اتجاه الكاميرا">
          <div className="flex flex-col gap-2">
            <button
              className={`rounded-lg px-3 py-2 text-sm ${pickCenter ? 'bg-ember-500 text-white' : 'bg-ink-700 hover:bg-ink-600'}`}
              onClick={() => {
                seek(z.start + (z.end - z.start) / 2)
                setPickCenter(!pickCenter)
              }}
            >
              {pickCenter ? 'انقر على المعاينة…' : 'حدد المركز بالنقر على المعاينة'}
            </button>
            {z.center ? (
              <button
                className="rounded-lg px-3 py-2 text-sm text-ink-300 hover:bg-ink-800"
                onClick={() =>
                  update((p) => {
                    const zz = p.zooms.find((x) => x.id === z.id)
                    if (zz) delete zz.center
                  })
                }
              >
                إلغاء التثبيت (تتبع المؤشر)
              </button>
            ) : (
              <p className="text-xs text-ink-400">الآن: الكاميرا تتبع المؤشر بنعومة داخل التكبير.</p>
            )}
          </div>
        </Field>
        <button
          className="w-full rounded-lg bg-red-500/10 px-3 py-2 text-sm text-red-300 hover:bg-red-500/20"
          onClick={() => {
            update((p) => {
              p.zooms = p.zooms.filter((x) => x.id !== z.id)
            })
            select(null)
          }}
        >
          حذف هذا التكبير
        </button>
      </div>
    )
  }

  const leftClicks = mouse.clicks.filter((c) => c.button === 'left').length
  return (
    <div>
      <h3 className="mb-2 text-sm font-bold">التكبير التلقائي</h3>
      <p className="mb-4 text-xs leading-relaxed text-ink-400">
        بُني من <span className="num">{leftClicks}</span> نقرة وفترات الكتابة: <span className="num">{project.zooms.length}</span>{' '}
        تكبيرات. التكبير يُقتطع من الفيديو الأصلي عالي الدقة، فتبقى الكتابة حادة.
      </p>
      {!mouse.hooksAvailable && mouse.clicks.length === 0 && (
        <div className="mb-4 rounded-lg bg-gold-500/10 p-3 text-xs text-gold-500">
          لم تُسجَّل النقرات في هذا التسجيل (إذن «إمكانية الوصول» غير مفعّل على Mac). أضف التكبيرات يدوياً من الشريط
          الزمني، أو فعّل الإذن للتسجيلات القادمة.
        </div>
      )}
      <Field label="قوة كل التكبيرات">
        <div className="flex gap-1.5">
          {[1.4, 1.8, 2.2, 2.6].map((s) => (
            <button
              key={s}
              className="num flex-1 rounded-lg bg-ink-700 py-1.5 text-xs hover:bg-ink-600"
              onClick={() =>
                update((p) => {
                  p.zooms.forEach((zz) => (zz.scale = s))
                })
              }
            >
              ×{s}
            </button>
          ))}
        </div>
      </Field>
      <div className="flex flex-col gap-2">
        <button
          className="rounded-lg bg-ink-700 px-3 py-2 text-sm hover:bg-ink-600"
          onClick={() => {
            if (project.zooms.some((x) => x.source === 'manual') && !confirm('سيتم استبدال تعديلاتك اليدوية. متابعة؟')) return
            update((p) => {
              p.zooms = generateAutoZooms(mouse, p.duration)
              p.autoZoomGenerated = true
            })
          }}
        >
          إعادة توليد التكبيرات تلقائياً
        </button>
        <button
          className="rounded-lg px-3 py-2 text-sm text-ink-300 hover:bg-ink-800"
          onClick={() =>
            update((p) => {
              p.zooms = []
            })
          }
        >
          إزالة كل التكبيرات
        </button>
      </div>
      <p className="mt-6 text-xs text-ink-400">انقر على أي كتلة برتقالية في الشريط الزمني لتعديلها.</p>
    </div>
  )
}

function StylePanel(): React.JSX.Element {
  const project = useEditor((s) => s.project)!
  const { update } = useEditor.getState()
  const style = project.style
  const set = (fn: (s: BrandStyle) => void, history = true): void => update((p) => fn(p.style), { history })

  return (
    <div>
      <Field label="قالب الهوية">
        <div className="grid grid-cols-2 gap-2">
          {BUILTIN_STYLES.map((s) => (
            <button
              key={s.id}
              className={`rounded-lg border-2 p-1 text-right ${style.id === s.id ? 'border-ember-500' : 'border-transparent hover:border-ink-600'}`}
              onClick={() =>
                update((p) => {
                  p.style = structuredClone(s)
                })
              }
            >
              <StylePreview style={s} />
              <div className="px-1 pt-1 text-[11px]">{s.name}</div>
            </button>
          ))}
        </div>
      </Field>
      <Field label="الخلفية">
        <div className="grid grid-cols-4 gap-2">
          {BACKGROUND_PRESETS.map((b) => (
            <button
              key={b.name}
              title={b.name}
              className="aspect-square rounded-lg ring-1 ring-white/10 hover:ring-white/50"
              style={{ background: backgroundCss({ ...style, background: { kind: b.kind, colors: b.colors, angle: 135 } }) }}
              onClick={() => set((s) => (s.background = { kind: b.kind, colors: [...b.colors], angle: 135 }))}
            />
          ))}
        </div>
      </Field>
      <Slider label="الهامش" value={style.padding} min={0} max={0.15} step={0.005} onBegin={() => update(() => undefined)} onChange={(v) => set((s) => (s.padding = v), false)} />
      <Slider label="الزوايا المدورة" value={style.radius} min={0} max={0.05} step={0.001} onBegin={() => update(() => undefined)} onChange={(v) => set((s) => (s.radius = v), false)} />
      <Slider label="الظل" value={style.shadow} min={0} max={1} step={0.05} onBegin={() => update(() => undefined)} onChange={(v) => set((s) => (s.shadow = v), false)} />
      <Field label="حلقة النقر">
        <div className="flex items-center gap-3">
          <label className="flex items-center gap-2 text-sm">
            <input
              type="checkbox"
              checked={style.showClickRings}
              onChange={(e) => set((s) => (s.showClickRings = e.target.checked))}
            />
            إظهار
          </label>
          <input
            type="color"
            value={style.clickRingColor}
            onChange={(e) => set((s) => (s.clickRingColor = e.target.value), false)}
            className="h-8 w-12 cursor-pointer rounded bg-transparent"
          />
        </div>
      </Field>
    </div>
  )
}

function Slider(props: {
  label: string
  value: number
  min: number
  max: number
  step: number
  onChange: (v: number) => void
  onBegin: () => void
}): React.JSX.Element {
  const pct = Math.round(((props.value - props.min) / (props.max - props.min)) * 100)
  return (
    <Field label={props.label} hint={`${pct}%`}>
      <input
        type="range"
        className="w-full"
        min={props.min}
        max={props.max}
        step={props.step}
        value={props.value}
        onPointerDown={props.onBegin}
        onChange={(e) => props.onChange(Number(e.target.value))}
      />
    </Field>
  )
}
