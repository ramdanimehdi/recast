import { useEffect, useRef, useState } from 'react'
import type { Caption, CaptionAnimation, CaptionBox, CaptionShadow, CaptionStyle } from '@shared/types'
import { CAPTION_FONTS, CAPTION_TEMPLATES, type CaptionTemplate } from '@shared/captions'
import { drawCaption, ensureCaptionFonts } from '@/engine/captions'
import { useEditor } from '@/lib/editorStore'
import { formatTime } from '@/lib/media'
import { AutoCaptions } from './AutoCaptions'
import { addCaption, applyTemplate, deleteCaption, duplicateCaption, updateCaption } from '@/lib/captionActions'

const SWATCHES = ['#ffffff', '#000000', '#ffe600', '#3cff6b', '#e8610a', '#1a7a6e', '#c9a84c', '#ff4fd8', '#7df9ff', '#1a1a2e']

const ANIMATIONS: [CaptionAnimation, string][] = [
  ['none', 'بلا'],
  ['fade', 'تلاشي'],
  ['pop', 'قفزة'],
  ['slide', 'انزلاق'],
  ['typewriter', 'آلة كاتبة'],
  ['words', 'كلمة بكلمة']
]
const BOXES: [CaptionBox, string][] = [
  ['none', 'بلا'],
  ['line', 'لكل سطر'],
  ['block', 'صندوق'],
  ['word', 'خلف المميّز']
]
const SHADOWS: [CaptionShadow, string][] = [
  ['none', 'بلا'],
  ['soft', 'ناعم'],
  ['hard', 'بارز'],
  ['glow', 'توهّج']
]

/** Inspector tab "الكتابة": add captions from templates and style the selected one. */
export function CaptionPanel(): React.JSX.Element {
  const project = useEditor((s) => s.project)!
  const selectedId = useEditor((s) => s.selectedCaptionId)
  const captions = project.captions ?? []
  const c = captions.find((x) => x.id === selectedId)

  if (c) return <CaptionEditor key={c.id} c={c} />

  return (
    <div>
      <p className="mb-3 text-xs leading-relaxed text-ink-400">
        اختر قالباً فتُضاف الكتابة عند المؤشر، ثم عدّل النص والخط والألوان. تظهر الكتابة في المعاينة وفي الفيديو المصدَّر.
      </p>
      <AutoCaptions />
      <div className="mb-2 text-xs font-medium text-ink-300">القوالب</div>
      <TemplateGrid onPick={(id) => addCaption(id)} />
      {captions.length > 0 && (
        <>
          <div className="mb-2 mt-5 text-xs font-medium text-ink-300">
            الكتابات في الفيديو (<span className="num">{captions.length}</span>)
          </div>
          <div className="flex flex-col gap-1">
            {captions.map((x) => (
              <button
                key={x.id}
                className="flex items-center gap-2 rounded-lg bg-ink-800 px-3 py-2 text-start text-sm hover:bg-ink-700"
                onClick={() => {
                  useEditor.getState().selectCaption(x.id)
                  useEditor.getState().seek(x.start + 0.01)
                }}
              >
                <span className="num shrink-0 text-xs text-ink-400">{formatTime(x.start)}</span>
                <span className="truncate" dir="auto">
                  {x.text.replace(/\*/g, '').split('\n')[0] || '…'}
                </span>
              </button>
            ))}
          </div>
        </>
      )}
    </div>
  )
}

function CaptionEditor({ c }: { c: Caption }): React.JSX.Element {
  const time = useEditor((s) => s.time)
  const duration = useEditor((s) => s.project!.duration)
  const textRef = useRef<HTMLTextAreaElement>(null)
  const s = c.style
  const set = (fn: (st: CaptionStyle) => void, history = true): void => updateCaption(c.id, (x) => fn(x.style), history)
  const snapshot = (): void => useEditor.getState().update(() => undefined)

  useEffect(() => {
    textRef.current?.focus()
    textRef.current?.select()
  }, [])

  return (
    <div>
      <div className="mb-3 flex items-center justify-between">
        <button className="text-xs text-ink-400 hover:text-ink-200" onClick={() => useEditor.getState().selectCaption(null)}>
          → كل الكتابات
        </button>
        <div className="flex gap-1">
          <button className="rounded-md px-2 py-1 text-xs text-ink-300 hover:bg-ink-700" onClick={() => duplicateCaption(c.id)}>
            نسخ
          </button>
          <button className="rounded-md px-2 py-1 text-xs text-red-300 hover:bg-red-500/15" onClick={() => deleteCaption(c.id)}>
            حذف
          </button>
        </div>
      </div>

      <textarea
        ref={textRef}
        dir="auto"
        rows={3}
        className="mb-1 w-full resize-none rounded-lg bg-ink-800 px-3 py-2 text-sm leading-relaxed outline-none ring-1 ring-white/5 focus:ring-ember-500 select-text"
        value={c.text}
        onFocus={snapshot}
        onChange={(e) => updateCaption(c.id, (x) => void (x.text = e.target.value), false)}
        placeholder="اكتب النص هنا"
      />
      <p className="mb-4 text-[11px] text-ink-400">ضع الكلمة بين *نجمتين* لتلوينها. Enter لسطر جديد.</p>

      <Section label="التوقيت" hint={`${formatTime(c.start, true)} – ${formatTime(c.end, true)}`}>
        <div className="flex gap-2">
          <SmallButton
            onClick={() => updateCaption(c.id, (x) => void (x.start = round(Math.min(time, x.end - 0.3))))}
          >
            البداية عند المؤشر
          </SmallButton>
          <SmallButton
            onClick={() => updateCaption(c.id, (x) => void (x.end = round(Math.min(duration, Math.max(time, x.start + 0.3)))))}
          >
            النهاية عند المؤشر
          </SmallButton>
        </div>
      </Section>

      <Section label="القالب">
        <TemplateGrid active={c.templateId} onPick={(id) => applyTemplate(c.id, id)} />
      </Section>

      <Section label="الخط">
        <div className="grid grid-cols-3 gap-1.5">
          {CAPTION_FONTS.map((f) => (
            <button
              key={f.id}
              onClick={() => set((st) => void (st.font = f.id))}
              className={`truncate rounded-lg px-1 py-1.5 text-[15px] leading-tight ${
                s.font === f.id ? 'bg-ember-500 text-white' : 'bg-ink-700 text-ink-200 hover:bg-ink-600'
              }`}
              style={{ fontFamily: `"${f.family}"`, fontWeight: f.weights[1] }}
            >
              {f.label}
            </button>
          ))}
        </div>
        <label className="mt-2 flex items-center gap-2 text-xs text-ink-300">
          <input type="checkbox" checked={s.bold} onChange={(e) => set((st) => void (st.bold = e.target.checked))} />
          خط عريض
        </label>
      </Section>

      <Slider
        label="حجم الخط"
        value={s.size}
        min={0.025}
        max={0.18}
        step={0.001}
        format={(v) => `${Math.round(v * 1000) / 10}%`}
        onStart={snapshot}
        onChange={(v) => set((st) => void (st.size = v), false)}
      />

      <Section label="الألوان">
        <ColorRow label="النص" value={s.color} onChange={(v) => set((st) => void (st.color = v))} />
        <ColorRow label="الكلمة المميّزة" value={s.accent} onChange={(v) => set((st) => void (st.accent = v))} />
      </Section>

      <Slider
        label="الحدّ الخارجي"
        value={s.stroke}
        min={0}
        max={0.2}
        step={0.005}
        format={(v) => (v === 0 ? 'بلا' : `${Math.round(v * 100)}`)}
        onStart={snapshot}
        onChange={(v) => set((st) => void (st.stroke = v), false)}
      />
      {s.stroke > 0 && (
        <div className="-mt-3 mb-5">
          <ColorRow label="لون الحدّ" value={s.strokeColor} onChange={(v) => set((st) => void (st.strokeColor = v))} />
        </div>
      )}

      <Section label="الظل">
        <Segmented options={SHADOWS} value={s.shadow} onChange={(v) => set((st) => void (st.shadow = v))} />
        {s.shadow !== 'none' && (
          <div className="mt-2">
            <ColorRow label="لون الظل" value={s.shadowColor} onChange={(v) => set((st) => void (st.shadowColor = v))} />
          </div>
        )}
      </Section>

      <Section label="الخلفية">
        <Segmented options={BOXES} value={s.box} onChange={(v) => set((st) => void (st.box = v))} />
        {s.box !== 'none' && (
          <div className="mt-2">
            <ColorRow label="لون الخلفية" value={s.boxColor} onChange={(v) => set((st) => void (st.boxColor = v))} />
            <input
              type="range"
              className="mt-2 w-full"
              min={0.1}
              max={1}
              step={0.01}
              value={s.boxOpacity}
              onPointerDown={snapshot}
              onChange={(e) => set((st) => void (st.boxOpacity = Number(e.target.value)), false)}
              title="شفافية الخلفية"
            />
          </div>
        )}
        {s.box === 'word' && (
          <p className="mt-1 text-[11px] text-ink-400">تظهر الخلفية خلف الكلمات المكتوبة بين *نجمتين*.</p>
        )}
      </Section>

      <Section label="الحركة">
        <Segmented options={ANIMATIONS} value={s.animation} onChange={(v) => set((st) => void (st.animation = v))} cols={3} />
      </Section>

      <Section label="المكان">
        <div className="mb-2 flex gap-2">
          {(
            [
              ['أعلى', 0.15],
              ['الوسط', 0.5],
              ['أسفل', 0.82]
            ] as const
          ).map(([label, y]) => (
            <SmallButton
              key={label}
              onClick={() =>
                updateCaption(c.id, (x) => {
                  x.x = 0.5
                  x.y = y
                })
              }
            >
              {label}
            </SmallButton>
          ))}
        </div>
        <Segmented
          options={[
            ['start', 'يمين'],
            ['center', 'وسط'],
            ['end', 'يسار']
          ]}
          value={s.align}
          onChange={(v) => set((st) => void (st.align = v))}
        />
        <p className="mt-1 text-[11px] text-ink-400">أو اسحب الكتابة مباشرة في المعاينة، واسحب نقطتها لتغيير الحجم.</p>
      </Section>

      <Slider
        label="عرض السطر"
        value={c.width}
        min={0.25}
        max={1}
        step={0.01}
        format={(v) => `${Math.round(v * 100)}%`}
        onStart={snapshot}
        onChange={(v) => updateCaption(c.id, (x) => void (x.width = v), false)}
      />
    </div>
  )
}

/** Template previews, drawn with the real caption renderer. */
function TemplateGrid({ active, onPick }: { active?: string; onPick: (id: string) => void }): React.JSX.Element {
  const [ready, setReady] = useState(false)
  useEffect(() => {
    let cancelled = false
    void ensureCaptionFonts(CAPTION_TEMPLATES.map((t) => previewCaption(t))).then(() => !cancelled && setReady(true))
    return () => {
      cancelled = true
    }
  }, [])
  return (
    <div className="grid grid-cols-2 gap-2">
      {CAPTION_TEMPLATES.map((t) => (
        <button
          key={t.id}
          onClick={() => onPick(t.id)}
          className={`overflow-hidden rounded-lg ring-2 transition ${active === t.id ? 'ring-ember-500' : 'ring-transparent hover:ring-white/30'}`}
          title={t.name}
        >
          <TemplatePreview t={t} ready={ready} />
        </button>
      ))}
    </div>
  )
}

const PREVIEW_W = 132
const PREVIEW_H = 70

function previewCaption(t: CaptionTemplate): Caption {
  return {
    id: t.id,
    start: 0,
    end: 10,
    text: previewText(t),
    x: 0.5,
    y: 0.5,
    width: 0.94,
    templateId: t.id,
    style: { ...t.style, size: 0.3, align: 'center' }
  }
}

function previewText(t: CaptionTemplate): string {
  const words = t.name.split(' ')
  return t.sample.includes('*') && words.length > 1 ? `${words[0]} *${words.slice(1).join(' ')}*` : t.name
}

function TemplatePreview({ t, ready }: { t: CaptionTemplate; ready: boolean }): React.JSX.Element {
  const ref = useRef<HTMLCanvasElement>(null)
  useEffect(() => {
    const cv = ref.current
    if (!cv) return
    const dpr = Math.min(window.devicePixelRatio || 1, 2)
    cv.width = PREVIEW_W * dpr
    cv.height = PREVIEW_H * dpr
    const ctx = cv.getContext('2d')!
    const g = ctx.createLinearGradient(0, 0, cv.width, cv.height)
    g.addColorStop(0, '#34344d')
    g.addColorStop(1, '#161625')
    ctx.fillStyle = g
    ctx.fillRect(0, 0, cv.width, cv.height)
    drawCaption(ctx, previewCaption(t), cv.width, cv.height, 9.5)
  }, [t, ready])
  return (
    <div className="relative">
      <canvas ref={ref} style={{ width: '100%', aspectRatio: `${PREVIEW_W} / ${PREVIEW_H}`, display: 'block' }} />
    </div>
  )
}

function Section({ label, hint, children }: { label: string; hint?: string; children: React.ReactNode }): React.JSX.Element {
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

function SmallButton({ onClick, children }: { onClick: () => void; children: React.ReactNode }): React.JSX.Element {
  return (
    <button className="flex-1 rounded-lg bg-ink-700 px-2 py-1.5 text-xs text-ink-200 hover:bg-ink-600" onClick={onClick}>
      {children}
    </button>
  )
}

function Segmented<T extends string>(props: {
  options: [T, string][]
  value: T
  onChange: (v: T) => void
  cols?: number
}): React.JSX.Element {
  return (
    <div className="grid gap-1 rounded-lg bg-ink-800 p-1" style={{ gridTemplateColumns: `repeat(${props.cols ?? props.options.length}, 1fr)` }}>
      {props.options.map(([v, label]) => (
        <button
          key={v}
          onClick={() => props.onChange(v)}
          className={`rounded-md px-1 py-1.5 text-xs ${props.value === v ? 'bg-ink-600 text-white' : 'text-ink-400 hover:text-ink-200'}`}
        >
          {label}
        </button>
      ))}
    </div>
  )
}

function ColorRow({ label, value, onChange }: { label: string; value: string; onChange: (v: string) => void }): React.JSX.Element {
  return (
    <div className="mb-2 flex items-center gap-2">
      <span className="w-24 shrink-0 text-xs text-ink-400">{label}</span>
      <div className="flex flex-wrap gap-1">
        {SWATCHES.map((c) => (
          <button
            key={c}
            onClick={() => onChange(c)}
            className={`size-4 rounded-full ring-1 ${value.toLowerCase() === c ? 'ring-2 ring-ember-500' : 'ring-white/20'}`}
            style={{ background: c }}
            title={c}
          />
        ))}
        <input
          type="color"
          value={value}
          onChange={(e) => onChange(e.target.value)}
          className="size-4 cursor-pointer rounded-full border-0 bg-transparent p-0"
          title="لون آخر"
        />
      </div>
    </div>
  )
}

function Slider(props: {
  label: string
  value: number
  min: number
  max: number
  step: number
  format: (v: number) => string
  onStart: () => void
  onChange: (v: number) => void
}): React.JSX.Element {
  return (
    <Section label={props.label} hint={props.format(props.value)}>
      <input
        type="range"
        className="w-full"
        min={props.min}
        max={props.max}
        step={props.step}
        value={props.value}
        onPointerDown={props.onStart}
        onChange={(e) => props.onChange(Number(e.target.value))}
      />
    </Section>
  )
}

function round(n: number): number {
  return Math.round(n * 1000) / 1000
}
