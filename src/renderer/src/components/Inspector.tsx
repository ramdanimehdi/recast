import { useState } from 'react'
import { BACKGROUND_PRESETS, BUILTIN_STYLES } from '@shared/styles'
import type { BrandStyle } from '@shared/types'
import { CAMERA_SHAPES } from '@shared/camera'
import { CAMERA_PRESETS } from '@shared/backgrounds'
import type { CameraBackground, CameraShape } from '@shared/types'
import { generateAutoZooms } from '@/engine/autoZoom'
import { activeKeyframeIndex } from '@/engine/cameraLayer'
import { useEditor } from '@/lib/editorStore'
import { formatTime } from '@/lib/media'
import { backgroundCss, StylePreview } from './StylePreview'
import { keptSeconds, silenceSettings } from '@/engine/silence'
import { clearSilences, detectAndApplySilences, setSilenceEnabled } from '@/lib/silenceActions'
import type { SilenceSettings } from '@shared/types'

import { AudioPanel } from './AudioPanel'
import { BlurPanel } from './BlurPanel'
import { TrimPanel } from './TrimPanel'
import { CaptionPanel } from './CaptionPanel'
import { CardsPanel } from './CardsPanel'

export function Inspector(): React.JSX.Element {
  const tab = useEditor((s) => s.inspectorTab)
  const setTab = useEditor.getState().setInspectorTab
  return (
    <aside className="flex w-[300px] shrink-0 flex-col overflow-hidden rounded-2xl bg-ink-850">
      <div className="grid grid-cols-3 gap-1 border-b border-white/5 p-2">
        {(
          [
            ['zoom', 'التكبير'],
            ['camera', 'الكاميرا'],
            ['silence', 'القص'],
            ['blur', 'التغبيش'],
            ['captions', 'الكتابة'],
            ['audio', 'الصوت'],
            ['cards', 'البداية والنهاية'],
            ['style', 'التصميم']
          ] as const
        ).map(([k, label]) => (
          <button
            key={k}
            onClick={() => setTab(k)}
            className={`rounded-lg px-1 py-1.5 text-[12.5px] font-medium leading-tight transition ${k === 'cards' ? 'col-span-2' : ''} ${
              tab === k ? 'bg-ink-700 text-white' : 'text-ink-400 hover:text-ink-200'
            }`}
          >
            {label}
          </button>
        ))}
      </div>
      <div className="flex-1 overflow-y-auto p-4">
        {tab === 'zoom' ? (
          <ZoomPanel />
        ) : tab === 'camera' ? (
          <CameraPanel />
        ) : tab === 'silence' ? (
          <>
            <TrimPanel />
            <SilencePanel />
          </>
        ) : tab === 'blur' ? (
          <BlurPanel />
        ) : tab === 'captions' ? (
          <CaptionPanel />
        ) : tab === 'audio' ? (
          <AudioPanel />
        ) : tab === 'cards' ? (
          <CardsPanel />
        ) : (
          <StylePanel />
        )}
      </div>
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

function SilencePanel(): React.JSX.Element {
  const project = useEditor((s) => s.project)!
  const levelsState = useEditor((s) => s.levelsState)
  const levelsProgress = useEditor((s) => s.levelsProgress)
  const { update } = useEditor.getState()
  const [busy, setBusy] = useState(false)
  const [note, setNote] = useState<string | null>(null)
  const cfg = silenceSettings(project)
  const cuts = project.cuts ?? []
  const removed = cuts.reduce((s, c) => s + (c.end - c.start), 0)

  if (!project.media.mic) {
    return <p className="text-sm text-ink-400">هذا التسجيل بلا ميكروفون، فلا يمكن اكتشاف السكتات.</p>
  }

  const run = async (patch?: Partial<SilenceSettings>): Promise<void> => {
    setBusy(true)
    setNote(null)
    try {
      const r = await detectAndApplySilences(patch)
      if (!r) setNote('تعذر تحليل صوت الميكروفون.')
      else if (r.reason === 'no-speech') setNote('لم أجد كلاماً واضحاً في الميكروفون، فلم أحذف شيئاً.')
      else if (r.cuts.length === 0) setNote('لا توجد سكتات أطول من الحد المختار.')
    } finally {
      setBusy(false)
    }
  }
  const set = (patch: Partial<SilenceSettings>): void =>
    update(
      (p) => {
        p.silence = { ...silenceSettings(p), ...patch }
      },
      { history: false }
    )
  // after a slider is released, refresh the cuts if they are already on the timeline
  const refresh = (): void => {
    if (cuts.length) void run()
  }

  return (
    <div>
      <h3 className="mb-2 text-sm font-bold">السكتات</h3>
      <p className="mb-4 text-xs leading-relaxed text-ink-400">
        يحذف التوقفات الطويلة بين كلامك من الفيديو المصدَّر، ويترك نَفَساً قصيراً حول كل جملة حتى لا يُقطع الكلام. التسجيل الأصلي لا
        يُمس، ويمكنك إرجاع أي سكتة بالنقر عليها في الشريط الزمني.
      </p>

      <button
        className="mb-3 w-full rounded-xl bg-red-500/85 py-2.5 text-sm font-bold text-white hover:bg-red-500 disabled:opacity-50"
        disabled={busy || levelsState === 'error'}
        onClick={() => void run()}
      >
        {busy || levelsState === 'loading'
          ? `جارٍ تحليل الصوت… ${levelsState === 'loading' ? Math.round(levelsProgress * 100) + '%' : ''}`
          : cuts.length
            ? 'إعادة اكتشاف السكتات'
            : '✂ اكتشف السكتات واحذفها'}
      </button>
      {note && <p className="mb-3 text-xs text-gold-500">{note}</p>}

      {cuts.length > 0 && (
        <div className="mb-5 rounded-lg bg-ink-800 p-3 text-xs text-ink-300">
          <label className="mb-2 flex items-center gap-2 text-sm text-white">
            <input type="checkbox" checked={cfg.enabled} onChange={(e) => setSilenceEnabled(e.target.checked)} />
            تطبيق الحذف في المعاينة والتصدير
          </label>
          <div className="flex justify-between">
            <span>سكتات محذوفة</span>
            <span className="num">{cuts.length}</span>
          </div>
          <div className="flex justify-between">
            <span>الوقت الموفَّر</span>
            <span className="num">{formatTime(removed, true)}</span>
          </div>
          <div className="flex justify-between">
            <span>المدة الجديدة</span>
            <span className="num">{formatTime(keptSeconds([...cuts, ...(project.trims ?? [])], project.duration))}</span>
          </div>
        </div>
      )}

      <SecondsSlider
        label="أقصر سكتة تُحذف"
        value={cfg.minSilence}
        min={0.3}
        max={3}
        step={0.1}
        onChange={(v) => set({ minSilence: v })}
        onCommit={refresh}
      />
      <SecondsSlider
        label="الهامش المتروك حول الكلام"
        value={cfg.padding}
        min={0.05}
        max={0.5}
        step={0.01}
        onChange={(v) => set({ padding: v })}
        onCommit={refresh}
      />
      <Field label="الحساسية" hint={cfg.threshold < 0.22 ? 'محافظة' : cfg.threshold > 0.4 ? 'قوية' : 'متوازنة'}>
        <input
          type="range"
          className="w-full"
          min={0.1}
          max={0.55}
          step={0.01}
          value={cfg.threshold}
          onChange={(e) => set({ threshold: Number(e.target.value) })}
          onPointerUp={refresh}
          onKeyUp={refresh}
        />
        <div className="mt-1 flex justify-between text-[10px] text-ink-400">
          <span>يحذف أقل</span>
          <span>يحذف أكثر (للأصوات الهادئة)</span>
        </div>
      </Field>
      <label className="mb-5 flex items-start gap-2 text-sm">
        <input
          type="checkbox"
          className="mt-1"
          checked={cfg.keepActivity}
          onChange={(e) => {
            set({ keepActivity: e.target.checked })
            if (cuts.length) void run({ keepActivity: e.target.checked })
          }}
        />
        <span>
          لا تحذف أثناء النقر أو الكتابة
          <span className="block text-xs text-ink-400">حين تشرح على الشاشة دون كلام، يبقى ذلك الجزء.</span>
        </span>
      </label>

      {cuts.length > 0 && (
        <button className="w-full rounded-lg px-3 py-2 text-sm text-ink-300 hover:bg-ink-800" onClick={clearSilences}>
          إرجاع كل السكتات
        </button>
      )}
    </div>
  )
}

function SecondsSlider(props: {
  label: string
  value: number
  min: number
  max: number
  step: number
  onChange: (v: number) => void
  onCommit: () => void
}): React.JSX.Element {
  return (
    <Field label={props.label} hint={`${props.value.toFixed(2).replace(/0$/, '')} ث`}>
      <input
        type="range"
        className="w-full"
        min={props.min}
        max={props.max}
        step={props.step}
        value={props.value}
        onChange={(e) => props.onChange(Number(e.target.value))}
        onPointerUp={props.onCommit}
        onKeyUp={props.onCommit}
      />
    </Field>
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

const BG_OPTIONS: { v: CameraBackground; label: string }[] = [
  { v: 'original', label: 'بلا عزل' },
  { v: 'blur', label: 'تغبيش' },
  { v: 'brand', label: 'خلفية الهوية' },
  { v: 'image', label: 'صورتك' }
]

function CameraPanel(): React.JSX.Element {
  const project = useEditor((s) => s.project)!
  const time = useEditor((s) => s.time)
  const { update } = useEditor.getState()
  const cam = project.camera

  if (!cam) {
    return (
      <p className="text-sm leading-relaxed text-ink-400">
        لم تُسجَّل كاميرا في هذا التسجيل. اختر كاميرا من شاشة البداية قبل التسجيل القادم.
      </p>
    )
  }
  const idx = activeKeyframeIndex(cam.keyframes, time)
  const k = cam.keyframes[idx]
  const moves = cam.keyframes.length
  const setCam = (fn: (c: NonNullable<typeof project.camera>) => void, history = true): void =>
    update((p) => p.camera && fn(p.camera), { history })

  const uploadImage = async (file: File): Promise<void> => {
    const name = `camera-bg-${Date.now()}.${(file.name.split('.').pop() ?? 'png').toLowerCase()}`
    const saved = await window.recast.sessions.saveAsset(project.id, name, new Uint8Array(await file.arrayBuffer()))
    setCam((c) => {
      c.imageFile = saved
      c.background = 'image'
    })
  }

  return (
    <div>
      <label className="mb-5 flex items-center justify-between rounded-lg bg-ink-800 px-3 py-2.5 text-sm">
        إظهار الكاميرا في الفيديو
        <input type="checkbox" checked={cam.enabled} onChange={(e) => setCam((c) => void (c.enabled = e.target.checked))} />
      </label>

      <Field label="الشكل" hint={moves > 1 ? 'لكل التسجيل' : undefined}>
        <div className="grid grid-cols-4 gap-1.5">
          {(Object.keys(CAMERA_SHAPES) as CameraShape[]).map((sh) => (
            <button
              key={sh}
              onClick={() => setCam((c) => c.keyframes.forEach((kf) => (kf.shape = sh)))}
              className={`rounded-lg py-2 text-xs ${k.shape === sh ? 'bg-ember-500 text-white' : 'bg-ink-700 hover:bg-ink-600'}`}
            >
              {CAMERA_SHAPES[sh].label}
            </button>
          ))}
        </div>
      </Field>

      <Field label="الحجم" hint={`${Math.round(k.size * 100)}%`}>
        <input
          type="range"
          min={0.1}
          max={0.9}
          step={0.01}
          value={k.size}
          className="w-full"
          onPointerDown={() => update(() => undefined)}
          onChange={(e) => setCam((c) => void (c.keyframes[idx].size = Number(e.target.value)), false)}
        />
        <p className="mt-1 text-xs text-ink-400">اسحب الكاميرا على المعاينة لتحريكها، ومن زاويتها لتغيير حجمها.</p>
      </Field>

      {moves > 1 && (
        <div className="mb-5 rounded-lg bg-ink-800 p-3 text-xs text-ink-300">
          حرّكت الكاميرا <span className="num">{moves - 1}</span> مرة أثناء التسجيل، والفيديو يعيد نفس الحركات.
          <button
            className="mt-2 block w-full rounded-md bg-ink-700 py-1.5 text-ink-200 hover:bg-ink-600"
            onClick={() =>
              setCam((c) => {
                c.keyframes = [{ ...c.keyframes[idx], t: 0 }]
              })
            }
          >
            تثبيت هذا الموضع على كل التسجيل
          </button>
        </div>
      )}

      <Field label="خلفية المدرب (عزل الشخص)">
        <div className="grid grid-cols-2 gap-1.5">
          {BG_OPTIONS.map((b) => (
            <button
              key={b.v}
              onClick={() => setCam((c) => void (c.background = b.v))}
              className={`rounded-lg py-2 text-xs ${cam.background === b.v ? 'bg-ember-500 text-white' : 'bg-ink-700 hover:bg-ink-600'}`}
            >
              {b.label}
            </button>
          ))}
        </div>
        <div className="mt-2 grid grid-cols-4 gap-1.5">
          {CAMERA_PRESETS.map((b) => (
            <button
              key={b.id}
              title={b.name}
              onClick={() =>
                setCam((c) => {
                  c.background = 'preset'
                  c.presetId = b.id
                })
              }
              className={`overflow-hidden rounded-lg text-[10px] ring-2 ${
                cam.background === 'preset' && cam.presetId === b.id ? 'ring-ember-500' : 'ring-transparent hover:ring-ink-500'
              }`}
            >
              <span className="block h-8" style={{ background: b.css }} />
              <span className="block bg-ink-800 py-0.5">{b.name}</span>
            </button>
          ))}
        </div>
        {cam.background === 'image' && (
          <label className="mt-2 block cursor-pointer rounded-lg border border-dashed border-ink-500 p-3 text-center text-xs text-ink-300 hover:border-ember-500">
            {cam.imageFile ? 'تغيير الصورة' : 'اختر صورة خلفية'}
            <input
              type="file"
              accept="image/png,image/jpeg,image/webp"
              className="hidden"
              onChange={(e) => e.target.files?.[0] && void uploadImage(e.target.files[0])}
            />
          </label>
        )}
        <p className="mt-2 text-xs leading-relaxed text-ink-400">
          العزل يتم على جهازك بالكامل. «مقصوص» يُظهرك واقفاً فوق الشاشة بلا إطار.
        </p>
      </Field>

      {(cam.background !== 'original' || k.shape === 'cutout') && (
        <>
          <Slider
            label="حساسية العزل"
            value={cam.sensitivity}
            min={0.2}
            max={0.8}
            step={0.01}
            onBegin={() => update(() => undefined)}
            onChange={(v) => setCam((c) => void (c.sensitivity = v), false)}
          />
          <Slider
            label="نعومة الحواف"
            value={cam.softness}
            min={0}
            max={1}
            step={0.01}
            onBegin={() => update(() => undefined)}
            onChange={(v) => setCam((c) => void (c.softness = v), false)}
          />
          <p className="-mt-3 mb-5 text-xs text-ink-400">إن ظهرت حواف حول الشعر أو اليدين، خفّف الحساسية أو جرّب «تغبيش».</p>
        </>
      )}

      <label className="flex items-center justify-between rounded-lg bg-ink-800 px-3 py-2.5 text-sm">
        عكس الصورة (مثل المرآة)
        <input type="checkbox" checked={cam.mirror} onChange={(e) => setCam((c) => void (c.mirror = e.target.checked))} />
      </label>
    </div>
  )
}
