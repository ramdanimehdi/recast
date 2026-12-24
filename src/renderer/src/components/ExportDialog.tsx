import { useRef, useState } from 'react'
import type { ExportSettings } from '@shared/types'
import { outputSize } from '@/engine/compositor'
import { ExportCancelled, exportProject, targetBitrate, type ExportProgress, type ExportResult } from '@/engine/exporter'
import { useEditor } from '@/lib/editorStore'
import { formatTime } from '@/lib/media'
import { Program } from '@/engine/program'
import { buildSrt } from '@/engine/srt'
import { detectAndApplySilences, setSilenceEnabled } from '@/lib/silenceActions'

type Phase = { kind: 'setup' } | { kind: 'running'; p: ExportProgress | null } | { kind: 'done'; r: ExportResult } | { kind: 'error'; msg: string }

export function ExportDialog({ onClose }: { onClose: () => void }): React.JSX.Element {
  const project = useEditor((s) => s.project)!
  const mouse = useEditor((s) => s.mouse)!
  const { update } = useEditor.getState()
  const [phase, setPhase] = useState<Phase>({ kind: 'setup' })
  const [detecting, setDetecting] = useState(false)
  const [silenceNote, setSilenceNote] = useState<string | null>(null)
  const levelsState = useEditor((s) => s.levelsState)
  const range = project.range && project.range.end - project.range.start > 0.05 ? project.range : null
  const [onlyRange, setOnlyRange] = useState(!!range)
  const useRange = onlyRange && !!range
  const program = new Program(project, useRange)
  const edit = program.edit
  const cardsLen = program.intro + program.outro
  const hasCaptions = (project.captions?.length ?? 0) > 0
  const [withSrt, setWithSrt] = useState(() => localStorage.getItem('recast.export.srt') === '1')
  const [srtPath, setSrtPath] = useState<string | null>(null)
  // length of what would be exported without the removed pauses, to show what they save
  const spanLen = useRange ? range!.end - range!.start : project.duration
  const cuts = project.cuts ?? []
  const silenceOn = !!project.silence?.enabled && cuts.length > 0
  // manual cuts overlap some pauses, so count only what the pauses themselves save
  const silenceSaved = silenceOn
    ? new Program({ ...project, silence: undefined }, useRange).edit.outDuration - edit.outDuration
    : 0
  const trims = project.trims ?? []
  const toggleSilences = async (on: boolean): Promise<void> => {
    setSilenceNote(null)
    if (!on) return setSilenceEnabled(false)
    if (cuts.length) return setSilenceEnabled(true)
    setDetecting(true)
    try {
      const r = await detectAndApplySilences()
      if (!r) setSilenceNote('تعذر تحليل صوت الميكروفون.')
      else if (r.reason === 'no-speech') setSilenceNote('لم أجد كلاماً واضحاً في الميكروفون.')
      else if (r.cuts.length === 0) setSilenceNote('لا توجد سكتات طويلة تستحق الحذف.')
    } finally {
      setDetecting(false)
    }
  }
  const abort = useRef<AbortController | null>(null)

  const settings = project.export
  const size = outputSize(project.aspect, settings.resolution)
  const setSettings = (patch: Partial<ExportSettings>): void =>
    update((p) => {
      p.export = { ...p.export, ...patch }
    })

  const run = async (): Promise<void> => {
    const safeName = project.name.replace(/[\\/:*?"<>|]/g, '-')
    const part = useRange ? ` مقطع ${formatTime(range!.start).replace(':', '.')}` : ''
    const path = await window.recast.exporter.choosePath(`${safeName}${part} ${project.aspect.replace(':', 'x')}.mp4`)
    if (!path) return
    useEditor.getState().setPlaying(false)
    abort.current = new AbortController()
    setPhase({ kind: 'running', p: null })
    try {
      const r = await exportProject(project, mouse, path, (p) => setPhase({ kind: 'running', p }), abort.current.signal, {
        onlyRange: useRange
      })
      setSrtPath(null)
      if (withSrt && hasCaptions) {
        // subtitles next to the video, same name: YouTube, Facebook and players pick them up
        const sp = path.replace(/\.mp4$/i, '') + '.srt'
        try {
          const bytes = new TextEncoder().encode('\ufeff' + buildSrt(project.captions, program))
          const id = await window.recast.exporter.open(sp)
          await window.recast.exporter.write(id, 0, bytes)
          await window.recast.exporter.close(id)
          setSrtPath(sp)
        } catch (err) {
          r.warnings.push(`تعذر حفظ ملف الترجمة: ${String(err)}`)
        }
      }
      setPhase({ kind: 'done', r })
    } catch (err) {
      if (err instanceof ExportCancelled) setPhase({ kind: 'setup' })
      else setPhase({ kind: 'error', msg: err instanceof Error ? err.message : String(err) })
    }
  }

  const running = phase.kind === 'running'
  const eta =
    phase.kind === 'running' && phase.p && phase.p.fps > 0
      ? (phase.p.totalFrames - phase.p.frame) / phase.p.fps
      : null

  return (
    <div className="fixed inset-0 z-50 grid place-items-center bg-black/60 backdrop-blur-sm">
      <div className="w-[440px] rounded-2xl bg-ink-850 p-6 shadow-2xl ring-1 ring-white/10">
        <h2 className="mb-1 text-lg font-extrabold">تصدير الفيديو</h2>
        <p className="mb-5 text-xs text-ink-400">MP4 (H.264) بمعدل بت مرتفع لتبقى الكتابة حادة، مع تسريع العتاد إن توفر.</p>

        {phase.kind === 'setup' && (
          <>
            <div className="mb-4">
              <div className="mb-2 text-xs font-medium text-ink-300">ماذا تصدّر؟</div>
              <div className="flex gap-2">
                <button
                  onClick={() => setOnlyRange(false)}
                  className={`flex-1 rounded-lg py-2 text-sm ${!useRange ? 'bg-ember-500 text-white' : 'bg-ink-700 hover:bg-ink-600'}`}
                >
                  الفيديو كاملاً
                </button>
                <button
                  onClick={() => setOnlyRange(true)}
                  disabled={!range}
                  className={`flex-1 rounded-lg py-2 text-sm disabled:opacity-40 ${useRange ? 'bg-ember-500 text-white' : 'bg-ink-700 hover:bg-ink-600'}`}
                >
                  المقطع المحدد
                  {range && (
                    <span className="num ms-2 inline-block text-xs opacity-80" dir="ltr">
                      {formatTime(range.start)}–{formatTime(range.end)}
                    </span>
                  )}
                </button>
              </div>
              {!range && (
                <p className="mt-1.5 text-xs text-ink-400">
                  لتصدير جزء فقط: حدّد مقطعاً في الشريط الزمني بزر «⟦ تحديد مقطع» أو بمفتاحَي I و O.
                </p>
              )}
            </div>
            <div className="mb-4">
              <div className="mb-2 text-xs font-medium text-ink-300">الدقة</div>
              <div className="flex gap-2">
                {([720, 1080, 2160] as const).map((r) => (
                  <button
                    key={r}
                    onClick={() => setSettings({ resolution: r })}
                    className={`flex-1 rounded-lg py-2 text-sm ${settings.resolution === r ? 'bg-ember-500 text-white' : 'bg-ink-700 hover:bg-ink-600'}`}
                  >
                    {r === 2160 ? '4K' : `${r}p`}
                  </button>
                ))}
              </div>
            </div>
            <div className="mb-4">
              <div className="mb-2 text-xs font-medium text-ink-300">الإطارات في الثانية</div>
              <div className="flex gap-2">
                {([30, 60] as const).map((f) => (
                  <button
                    key={f}
                    onClick={() => setSettings({ fps: f })}
                    className={`num flex-1 rounded-lg py-2 text-sm ${settings.fps === f ? 'bg-ember-500 text-white' : 'bg-ink-700 hover:bg-ink-600'}`}
                  >
                    {f} fps
                  </button>
                ))}
              </div>
            </div>
            {project.media.mic && (
              <div className="mb-4 rounded-lg bg-ink-800 p-3">
                <label className="flex items-center gap-2 text-sm font-medium">
                  <input
                    type="checkbox"
                    checked={silenceOn}
                    disabled={detecting || levelsState === 'error'}
                    onChange={(e) => void toggleSilences(e.target.checked)}
                  />
                  حذف السكتات تلقائياً
                  {detecting && <span className="text-xs text-ink-400">جارٍ تحليل الصوت…</span>}
                </label>
                {silenceOn && (
                  <p className="mt-1 text-xs text-ink-400">
                    <span className="num">{cuts.length}</span> سكتة · يوفّر <span className="num">{formatTime(silenceSaved, true)}</span>{' '}
                    — راجعها في الشريط الزمني أو في تبويب «القص».
                  </p>
                )}
                {silenceNote && <p className="mt-1 text-xs text-gold-500">{silenceNote}</p>}
              </div>
            )}
            {hasCaptions && (
              <label className="mb-4 flex items-start gap-2 rounded-lg bg-ink-800 p-3 text-sm">
                <input
                  type="checkbox"
                  className="mt-1"
                  checked={withSrt}
                  onChange={(e) => {
                    setWithSrt(e.target.checked)
                    localStorage.setItem('recast.export.srt', e.target.checked ? '1' : '0')
                  }}
                />
                <span>
                  ملف ترجمة SRT بجانب الفيديو
                  <span className="block text-xs text-ink-400">نص الكابشن بتوقيته، لرفعه مع الفيديو على يوتيوب أو فيسبوك.</span>
                </span>
              </label>
            )}
            <div className="mb-6 rounded-lg bg-ink-800 p-3 text-xs text-ink-300">
              <div className="flex justify-between">
                <span>المقاس</span>
                <span className="num">
                  {size.width}×{size.height} · {project.aspect}
                </span>
              </div>
              <div className="flex justify-between">
                <span>معدل البت</span>
                <span className="num">{Math.round(targetBitrate(size.width, size.height, settings.fps) / 1e6)} Mbps</span>
              </div>
              <div className="flex justify-between">
                <span>المدة</span>
                <span className="num">
                  {edit.outDuration < spanLen - 0.05
                    ? `${formatTime(program.total)} (بدل ${formatTime(spanLen + cardsLen)})`
                    : formatTime(program.total)}
                </span>
              </div>
              {trims.length > 0 && (
                <div className="flex justify-between">
                  <span>أجزاء محذوفة يدوياً</span>
                  <span className="num">{trims.length}</span>
                </div>
              )}
              {(project.blurs?.length ?? 0) > 0 && (
                <div className="flex justify-between">
                  <span>مناطق مخفية</span>
                  <span className="num">{project.blurs!.length}</span>
                </div>
              )}
              {cardsLen > 0 && (
                <div className="flex justify-between">
                  <span>البداية والنهاية</span>
                  <span>
                    {program.intro > 0 && <>مقدمة <span className="num">{program.intro}</span> ث</>}
                    {program.intro > 0 && program.outro > 0 && ' · '}
                    {program.outro > 0 && <>خاتمة <span className="num">{program.outro}</span> ث</>}
                  </span>
                </div>
              )}
              {project.music && (
                <div className="flex justify-between">
                  <span>موسيقى</span>
                  <span className="max-w-[60%] truncate">{project.music.name}</span>
                </div>
              )}
            </div>
            <div className="flex gap-2">
              <button
                className="flex-1 rounded-xl bg-ember-500 py-3 font-bold text-white hover:bg-ember-400 disabled:opacity-50"
                disabled={detecting}
                onClick={() => void run()}
              >
                اختر مكان الحفظ وصدّر
              </button>
              <button className="rounded-xl px-4 text-sm text-ink-300 hover:bg-ink-700" onClick={onClose}>
                إغلاق
              </button>
            </div>
          </>
        )}

        {running && (
          <div>
            <div className="mb-2 flex justify-between text-sm">
              <span>جارٍ التصدير…</span>
              <span className="num">{Math.round((phase.p?.progress ?? 0) * 100)}%</span>
            </div>
            <div className="mb-2 h-2 overflow-hidden rounded-full bg-ink-700">
              <div className="h-full bg-ember-500 transition-[width]" style={{ width: `${(phase.p?.progress ?? 0) * 100}%` }} />
            </div>
            <div className="mb-5 flex justify-between text-xs text-ink-400">
              <span className="num">{phase.p ? `${phase.p.fps.toFixed(0)} إطار/ث` : 'تجهيز…'}</span>
              {eta !== null && <span>متبقٍ تقريباً <span className="num">{formatTime(eta)}</span></span>}
            </div>
            <button className="w-full rounded-xl bg-ink-700 py-2.5 text-sm hover:bg-ink-600" onClick={() => abort.current?.abort()}>
              إلغاء
            </button>
          </div>
        )}

        {phase.kind === 'done' && (
          <div>
            <div className="mb-4 rounded-xl bg-teal-500/15 p-4 text-sm text-teal-400">
              الفيديو جاهز ✓ — <span className="num">{phase.r.width}×{phase.r.height}</span> في{' '}
              <span className="num">{formatTime(phase.r.seconds)}</span>
              {phase.r.audioCodec ? ` · صوت ${phase.r.audioCodec}` : ' · بلا صوت'}
              {srtPath && <div className="mt-1 text-xs">وملف الترجمة SRT بجانبه ✓</div>}
            </div>
            {phase.r.warnings.map((w) => (
              <p key={w} className="mb-2 text-xs text-gold-500">
                {w}
              </p>
            ))}
            <div className="flex gap-2">
              <button
                className="flex-1 rounded-xl bg-ember-500 py-3 font-bold text-white hover:bg-ember-400"
                onClick={() => void window.recast.exporter.reveal(phase.r.path)}
              >
                إظهار في المجلد
              </button>
              <button className="rounded-xl px-4 text-sm text-ink-300 hover:bg-ink-700" onClick={onClose}>
                تم
              </button>
            </div>
          </div>
        )}

        {phase.kind === 'error' && (
          <div>
            <div className="mb-4 rounded-xl bg-red-500/10 p-4 text-sm text-red-300">تعذر التصدير: {phase.msg}</div>
            <div className="flex gap-2">
              <button className="flex-1 rounded-xl bg-ink-700 py-2.5 text-sm hover:bg-ink-600" onClick={() => setPhase({ kind: 'setup' })}>
                رجوع
              </button>
              <button className="rounded-xl px-4 text-sm text-ink-300 hover:bg-ink-700" onClick={onClose}>
                إغلاق
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  )
}
