import { useEffect, useRef, useState } from 'react'
import { CAPTION_TEMPLATES } from '@shared/captions'
import { asrPlan, transcribeProject, type AsrPlan } from '@/engine/transcribe'
import { useEditor } from '@/lib/editorStore'

type Phase =
  | { kind: 'idle' }
  | { kind: 'download'; got: number; total: number }
  | { kind: 'work'; label: string; progress: number }
  | { kind: 'done'; count: number }
  | { kind: 'error'; message: string }

const TEMPLATE_KEY = 'recast.autoCaptions.template'

/** «اكتب الكابشن من صوتي»: free speech-to-text on this computer (Whisper). */
export function AutoCaptions(): React.JSX.Element | null {
  const project = useEditor((s) => s.project)!
  const [plan, setPlan] = useState<AsrPlan | null>(null)
  const [ready, setReady] = useState(false)
  const [phase, setPhase] = useState<Phase>({ kind: 'idle' })
  const [templateId, setTemplateId] = useState(() => localStorage.getItem(TEMPLATE_KEY) ?? CAPTION_TEMPLATES[0].id)
  const abort = useRef<AbortController | null>(null)

  useEffect(() => {
    void asrPlan().then(async (p) => {
      setPlan(p)
      setReady((await window.recast.asr.status(p.model)).ready)
    })
    return () => abort.current?.abort()
  }, [])

  if (!project.media.mic || !plan) return null
  const busy = phase.kind === 'download' || phase.kind === 'work'
  const autoCount = (project.captions ?? []).filter((c) => c.id.startsWith('auto-')).length

  const run = async (): Promise<void> => {
    if (autoCount && !confirm(`ستُستبدل ${autoCount} كتابة تلقائية سابقة. كتاباتك اليدوية تبقى كما هي.`)) return
    localStorage.setItem(TEMPLATE_KEY, templateId)
    const ctrl = new AbortController()
    abort.current = ctrl
    try {
      if (!ready) {
        setPhase({ kind: 'download', got: 0, total: plan.downloadMb * 1e6 })
        const off = window.recast.asr.onProgress((got, total) => setPhase({ kind: 'download', got, total }))
        try {
          await window.recast.asr.download(plan.model)
        } finally {
          off()
        }
        setReady(true)
      }
      const caps = await transcribeProject(
        project,
        templateId,
        plan,
        (p) =>
          setPhase({
            kind: 'work',
            label: p.phase === 'audio' ? 'قراءة الصوت…' : p.phase === 'model' ? 'تشغيل النموذج…' : 'كتابة الكلام…',
            progress: p.progress
          }),
        ctrl.signal
      )
      useEditor.getState().update((d) => {
        d.captions = [...(d.captions ?? []).filter((c) => !c.id.startsWith('auto-')), ...caps].sort((a, b) => a.start - b.start)
      })
      setPhase({ kind: 'done', count: caps.length })
    } catch (err) {
      if (ctrl.signal.aborted) return setPhase({ kind: 'idle' })
      const msg = err instanceof Error ? err.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, '') : String(err)
      setPhase({ kind: 'error', message: msg })
    } finally {
      abort.current = null
    }
  }

  const cancel = (): void => {
    abort.current?.abort()
    if (phase.kind === 'download') void window.recast.asr.cancel()
    setPhase({ kind: 'idle' })
  }

  return (
    <div className="mb-5 rounded-xl border border-ember-500/25 bg-ember-500/5 p-3">
      <div className="mb-1 text-sm font-bold">كتابة تلقائية من صوتك</div>
      <p className="mb-3 text-xs leading-relaxed text-ink-400">
        مجانية وتعمل على جهازك، لا يخرج صوتك منه.
        {!ready && ` تحتاج تحميل نموذج Whisper مرة واحدة (حوالي ${plan.downloadMb} م.ب).`} راجع النص بعدها، خصوصاً الأسماء والكلمات
        العامية.
      </p>
      {!busy && (
        <>
          <label className="mb-1 block text-xs text-ink-400">شكل الكتابة</label>
          <select
            className="mb-3 w-full rounded-lg bg-ink-800 px-2 py-2 text-sm"
            value={templateId}
            onChange={(e) => setTemplateId(e.target.value)}
          >
            {CAPTION_TEMPLATES.map((t) => (
              <option key={t.id} value={t.id}>
                {t.name}
              </option>
            ))}
          </select>
          <button
            className="w-full rounded-lg bg-ember-500 py-2 text-sm font-bold text-white hover:bg-ember-400"
            onClick={() => void run()}
          >
            {ready ? 'اكتب الكابشن من صوتي' : 'تحميل النموذج وكتابة الكابشن'}
          </button>
        </>
      )}
      {busy && (
        <div>
          <div className="mb-1.5 flex justify-between text-xs">
            <span>{phase.kind === 'download' ? 'تحميل النموذج (مرة واحدة)…' : phase.label}</span>
            <span className="num text-ink-400">
              {phase.kind === 'download'
                ? `${Math.round(phase.got / 1e6)} / ${Math.round(phase.total / 1e6)} م.ب`
                : `${Math.round(phase.progress * 100)}%`}
            </span>
          </div>
          <div className="mb-2 h-1.5 overflow-hidden rounded-full bg-ink-700">
            <div
              className="h-full bg-ember-500 transition-all"
              style={{
                width: `${(phase.kind === 'download' ? phase.got / Math.max(1, phase.total) : phase.progress) * 100}%`
              }}
            />
          </div>
          <button className="text-xs text-ink-400 hover:text-red-300" onClick={cancel}>
            إلغاء
          </button>
        </div>
      )}
      {phase.kind === 'done' && (
        <p className="mt-2 text-xs text-emerald-300">
          أُضيفت <span className="num">{phase.count}</span> كتابة. اضغط أي واحدة لتعديل نصها أو توقيتها.
        </p>
      )}
      {phase.kind === 'error' && <p className="mt-2 text-xs text-red-300">{phase.message}</p>}
    </div>
  )
}
