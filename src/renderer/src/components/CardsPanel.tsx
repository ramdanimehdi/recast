import { useEffect, useRef, useState } from 'react'
import type { TitleCard, TitleCards } from '@shared/types'
import { drawTitleCard, ensureCardFonts } from '@/engine/cards'
import { outputSize } from '@/engine/compositor'
import { cardSeconds, DEFAULT_CARDS } from '@/engine/program'
import { useEditor } from '@/lib/editorStore'

/** The logo and the outro text are remembered for the next videos. */
const DEFAULTS_KEY = 'recast.cards.defaults'

function savedDefaults(): TitleCards {
  try {
    const d = JSON.parse(localStorage.getItem(DEFAULTS_KEY) ?? 'null') as Partial<TitleCards> | null
    if (!d) return DEFAULT_CARDS
    return {
      intro: { ...DEFAULT_CARDS.intro, ...d.intro, enabled: false },
      outro: { ...DEFAULT_CARDS.outro, ...d.outro, enabled: false },
      logo: d.logo ?? null
    }
  } catch {
    return DEFAULT_CARDS
  }
}

function remember(c: TitleCards): void {
  try {
    localStorage.setItem(DEFAULTS_KEY, JSON.stringify(c))
  } catch {
    // a very large logo may not fit; the project keeps it anyway
  }
}

/** Shrinks a picked image to a PNG data URL no larger than 600 px. */
async function logoDataUrl(file: File): Promise<string> {
  const bmp = await createImageBitmap(file)
  const k = Math.min(1, 600 / Math.max(bmp.width, bmp.height))
  const c = document.createElement('canvas')
  c.width = Math.max(1, Math.round(bmp.width * k))
  c.height = Math.max(1, Math.round(bmp.height * k))
  const ctx = c.getContext('2d')!
  ctx.imageSmoothingQuality = 'high'
  ctx.drawImage(bmp, 0, 0, c.width, c.height)
  bmp.close()
  return c.toDataURL('image/png')
}

function CardPreview({ card, kind }: { card: TitleCard; kind: 'intro' | 'outro' }): React.JSX.Element {
  const project = useEditor((s) => s.project)!
  const ref = useRef<HTMLCanvasElement>(null)
  const logoSrc = project.cards?.logo ?? null
  const [logo, setLogo] = useState<HTMLImageElement | null>(null)
  useEffect(() => {
    if (!logoSrc) return setLogo(null)
    const img = new Image()
    img.onload = () => setLogo(img)
    img.src = logoSrc
  }, [logoSrc])
  useEffect(() => {
    let off = false
    void ensureCardFonts().then(() => {
      const c = ref.current
      if (off || !c) return
      const size = outputSize(project.aspect, 360)
      c.width = size.width
      c.height = size.height
      const len = cardSeconds({ ...card, enabled: true })
      drawTitleCard(c.getContext('2d')!, card, project.style, logo, c.width, c.height, len / 2, len)
    })
    return () => {
      off = true
    }
  }, [card, logo, project.aspect, project.style, kind])
  return <canvas ref={ref} className="mb-3 w-full rounded-lg ring-1 ring-white/10" />
}

function CardEditor({ kind, label, hint }: { kind: 'intro' | 'outro'; label: string; hint: string }): React.JSX.Element {
  const project = useEditor((s) => s.project)!
  const { update } = useEditor.getState()
  const cards = project.cards ?? savedDefaults()
  const card = cards[kind]
  const set = (patch: Partial<TitleCard>, history = true): void => {
    update(
      (p) => {
        const base = p.cards ?? savedDefaults()
        p.cards = { ...base, [kind]: { ...base[kind], ...patch } }
        remember(p.cards)
      },
      { history }
    )
  }
  return (
    <div className="mb-5 rounded-xl bg-ink-800 p-3">
      <label className="mb-1 flex items-center gap-2 text-sm font-bold">
        <input type="checkbox" checked={card.enabled} onChange={(e) => set({ enabled: e.target.checked })} />
        {label}
      </label>
      <p className="mb-3 text-xs text-ink-400">{hint}</p>
      {card.enabled && (
        <>
          <CardPreview card={card} kind={kind} />
          <label className="mb-1 block text-xs text-ink-400">العنوان</label>
          <input
            dir="auto"
            value={card.title}
            onFocus={() => update(() => undefined)}
            onChange={(e) => set({ title: e.target.value }, false)}
            className="mb-3 w-full rounded-lg bg-ink-700 px-3 py-2 text-sm outline-none ring-ember-500 focus:ring-1"
          />
          <label className="mb-1 block text-xs text-ink-400">السطر الثاني</label>
          <textarea
            dir="auto"
            rows={2}
            value={card.subtitle}
            onFocus={() => update(() => undefined)}
            onChange={(e) => set({ subtitle: e.target.value }, false)}
            className="mb-3 w-full resize-none rounded-lg bg-ink-700 px-3 py-2 text-sm outline-none ring-ember-500 focus:ring-1"
          />
          <div className="mb-1 flex justify-between text-xs">
            <span className="text-ink-400">المدة</span>
            <span className="num text-ink-300">{card.duration} ث</span>
          </div>
          <input
            type="range"
            className="w-full"
            min={2}
            max={8}
            step={0.5}
            value={card.duration}
            onPointerDown={() => update(() => undefined)}
            onChange={(e) => set({ duration: Number(e.target.value) }, false)}
          />
        </>
      )}
    </div>
  )
}

/** Inspector tab «البداية والنهاية»: title cards before and after the recording. */
export function CardsPanel(): React.JSX.Element {
  const project = useEditor((s) => s.project)!
  const { update } = useEditor.getState()
  const logo = project.cards?.logo ?? savedDefaults().logo
  const [error, setError] = useState<string | null>(null)
  const setLogo = (value: string | null): void =>
    update((p) => {
      p.cards = { ...(p.cards ?? savedDefaults()), logo: value }
      remember(p.cards)
    })
  return (
    <div>
      <div className="mb-5">
        <div className="mb-2 text-xs font-medium text-ink-300">شعارك (يظهر في البطاقتين)</div>
        <div className="flex items-center gap-3">
          <div className="grid size-16 shrink-0 place-items-center overflow-hidden rounded-lg bg-ink-800 ring-1 ring-white/10">
            {logo ? <img src={logo} alt="" className="max-h-full max-w-full object-contain" /> : <span className="text-xs text-ink-500">بلا</span>}
          </div>
          <div className="flex flex-col gap-1.5">
            <label className="cursor-pointer rounded-lg bg-ink-700 px-3 py-1.5 text-xs hover:bg-ink-600">
              {logo ? 'تغيير الشعار' : 'اختر صورة الشعار'}
              <input
                type="file"
                accept="image/png,image/jpeg,image/webp,image/svg+xml"
                className="hidden"
                onChange={(e) => {
                  const f = e.target.files?.[0]
                  e.target.value = ''
                  if (!f) return
                  setError(null)
                  logoDataUrl(f)
                    .then(setLogo)
                    .catch(() => setError('تعذر قراءة الصورة.'))
                }}
              />
            </label>
            {logo && (
              <button className="text-start text-xs text-ink-400 hover:text-red-300" onClick={() => setLogo(null)}>
                إزالة الشعار
              </button>
            )}
          </div>
        </div>
        {error && <p className="mt-2 text-xs text-red-300">{error}</p>}
        <p className="mt-2 text-xs text-ink-400">PNG بخلفية شفافة يعطي أجمل نتيجة. يُحفظ الشعار والنص للفيديوهات القادمة.</p>
      </div>
      <CardEditor kind="intro" label="مقدمة" hint="بطاقة قبل الفيديو: اسم الدرس أو عنوان الحلقة." />
      <CardEditor kind="outro" label="خاتمة" hint="بطاقة بعد الفيديو: دعوة للتواصل، رقم واتساب، أو رابط." />
    </div>
  )
}
