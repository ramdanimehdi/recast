import { useCallback, useEffect, useRef, useState } from 'react'
import { UpdateBanner } from '@/components/UpdateBanner'
import { BUILTIN_STYLES } from '@shared/styles'
import { CAMERA_SHAPES } from '@shared/camera'
import { CAMERA_PRESETS } from '@shared/backgrounds'
import type { CameraBackground } from '@shared/types'
import type { CameraShape, CaptureSource, PermissionState, SessionSummary } from '@shared/types'
import { formatTime } from '@/lib/media'
import { clearFlowError, startRecording, subscribeFlow, type FlowState } from '@/lib/recordingFlow'
import { countWords, loadPrompterView, readingSeconds } from '@/lib/prompter'
import { Logo } from '@/components/Logo'
import { StylePreview } from '@/components/StylePreview'

const PREFS_KEY = 'recast.home.prefs'
interface Prefs {
  sourceId?: string
  micId?: string | null
  cameraId?: string | null
  cameraShape?: CameraShape
  cameraBackground?: CameraBackground
  cameraPreset?: string
  fps?: 30 | 60
  styleId?: string
  systemAudio?: boolean
  prompter?: boolean
  prompterText?: string
}
const loadPrefs = (): Prefs => {
  try {
    return JSON.parse(localStorage.getItem(PREFS_KEY) ?? '{}') as Prefs
  } catch {
    return {}
  }
}

function prettyShortcut(s: string, platform: string): string {
  return s
    .replace('CommandOrControl', platform === 'darwin' ? '⌘' : 'Ctrl')
    .replace('Shift', platform === 'darwin' ? '⇧' : 'Shift')
    .replaceAll('+', platform === 'darwin' ? '' : '+')
}

export function Home(): React.JSX.Element {
  const [info, setInfo] = useState<Awaited<ReturnType<typeof window.recast.info>> | null>(null)
  const [perms, setPerms] = useState<PermissionState | null>(null)
  const [sources, setSources] = useState<CaptureSource[]>([])
  const [sourceError, setSourceError] = useState<string | null>(null)
  const [mics, setMics] = useState<MediaDeviceInfo[]>([])
  const [cams, setCams] = useState<MediaDeviceInfo[]>([])
  const [sessions, setSessions] = useState<SessionSummary[]>([])
  const [prefs, setPrefs] = useState<Prefs>(loadPrefs)
  const [flow, setFlow] = useState<FlowState>({ busy: false, error: null, finishedSessionId: null })
  const [recovering, setRecovering] = useState<string | null>(null)
  const prefsRef = useRef(prefs)
  prefsRef.current = prefs

  const update = (p: Partial<Prefs>): void => {
    const next = { ...prefsRef.current, ...p }
    setPrefs(next)
    localStorage.setItem(PREFS_KEY, JSON.stringify(next))
  }

  const refreshSources = useCallback(async () => {
    const res = await window.recast.sources()
    setSources(res.sources)
    setSourceError(res.error ?? null)
  }, [])

  const refreshMics = useCallback(async () => {
    try {
      let devices = await navigator.mediaDevices.enumerateDevices()
      // Device names are hidden until each kind of device was opened once.
      const p = await window.recast.permissions()
      const allowed = (k: 'microphone' | 'camera'): boolean => p.platform !== 'darwin' || p[k] === 'granted'
      const needAudio = devices.some((d) => d.kind === 'audioinput' && !d.label) && allowed('microphone')
      const needVideo = devices.some((d) => d.kind === 'videoinput' && !d.label) && allowed('camera')
      if (needAudio || needVideo) {
        try {
          const s = await navigator.mediaDevices.getUserMedia({ audio: needAudio, video: needVideo })
          s.getTracks().forEach((t) => t.stop())
        } catch {
          // labels stay generic
        }
        devices = await navigator.mediaDevices.enumerateDevices()
      }
      setMics(devices.filter((d) => d.kind === 'audioinput' && d.deviceId !== 'communications'))
      setCams(devices.filter((d) => d.kind === 'videoinput'))
    } catch {
      setMics([])
      setCams([])
    }
  }, [])

  const refreshSessions = useCallback(async () => setSessions(await window.recast.sessions.list()), [])

  const refreshAll = useCallback(async () => {
    setInfo(await window.recast.info())
    setPerms(await window.recast.permissions())
    setSessions(await window.recast.sessions.list())
    await Promise.all([refreshSources(), refreshMics()])
  }, [refreshSources, refreshMics])

  useEffect(() => {
    void refreshAll()
    const onFocus = (): void => {
      void window.recast.permissions().then(setPerms)
      void window.recast.sessions.list().then(setSessions)
    }
    window.addEventListener('focus', onFocus)
    navigator.mediaDevices.addEventListener('devicechange', refreshMics)
    const offFlow = subscribeFlow(setFlow)
    return () => {
      window.removeEventListener('focus', onFocus)
      navigator.mediaDevices.removeEventListener('devicechange', refreshMics)
      offFlow()
    }
  }, [refreshAll, refreshMics])

  const selectedSource = sources.find((s) => s.id === prefs.sourceId) ?? sources[0]
  const micId =
    prefs.micId === null ? null : (mics.find((m) => m.deviceId === prefs.micId) ?? mics[0])?.deviceId ?? null
  const cameraId =
    prefs.cameraId === null || prefs.cameraId === undefined
      ? null
      : (cams.find((c) => c.deviceId === prefs.cameraId) ?? cams[0])?.deviceId ?? null
  const cameraShape = prefs.cameraShape ?? 'circle'
  const cameraBackground = prefs.cameraBackground ?? 'preset'
  const cameraPreset = prefs.cameraPreset ?? 'studio'
  const fps = prefs.fps ?? 60
  const styleId = prefs.styleId ?? BUILTIN_STYLES[0].id
  const systemAudio = prefs.systemAudio ?? false
  const prompterText = prefs.prompterText ?? ''
  const prompterOn = prefs.prompter ?? false

  const record = useCallback(() => {
    if (!selectedSource) return
    void startRecording({
      sourceId: selectedSource.id,
      displayId: selectedSource.displayId,
      micDeviceId: micId,
      cameraDeviceId: cameraId,
      cameraShape,
      cameraBackground,
      cameraPreset,
      fps,
      styleId,
      systemAudio,
      prompterText: prompterOn ? prompterText : ''
    })
  }, [selectedSource, micId, cameraId, cameraShape, cameraBackground, cameraPreset, fps, styleId, systemAudio, prompterOn, prompterText])

  const recordRef = useRef(record)
  recordRef.current = record
  useEffect(() => window.recast.rec.onShortcut(() => recordRef.current()), [])

  const missing =
    perms && perms.platform === 'darwin'
      ? [
          perms.screen !== 'granted' && {
            kind: 'screen' as const,
            title: 'تسجيل الشاشة',
            text: 'افتح الإعدادات، فعّل Recast في قائمة «تسجيل الشاشة»، ثم أعد تشغيل التطبيق.'
          },
          !perms.accessibility && {
            kind: 'accessibility' as const,
            title: 'تتبع النقرات (إمكانية الوصول)',
            text: 'يحتاجه التكبير التلقائي ليعرف أين تنقر. فعّل Recast في «إمكانية الوصول».'
          },
          perms.microphone !== 'granted' && {
            kind: 'microphone' as const,
            title: 'الميكروفون',
            text: 'لتسجيل صوتك مع الشرح.'
          },
          perms.camera !== 'granted' && {
            kind: 'camera' as const,
            title: 'الكاميرا',
            text: 'لإظهارك مع الشرح وعزل خلفيتك.'
          }
        ].filter(Boolean)
      : []

  const recover = async (id: string): Promise<void> => {
    setRecovering(id)
    try {
      const p = await window.recast.sessions.recover(id)
      window.location.hash = `/editor/${encodeURIComponent(p.id)}`
    } catch (err) {
      alert(`تعذر استرجاع التسجيل: ${String(err)}`)
      setSessions(await window.recast.sessions.list())
    } finally {
      setRecovering(null)
    }
  }

  return (
    <div className="flex h-full flex-col">
      <header className="drag flex h-14 shrink-0 items-center justify-between border-b border-white/5 px-6 pt-1">
        <Logo />
        <span className="text-sm text-ink-400">سجّل مرة واحدة، يخرج لك فيديو جاهز بشكلك أنت</span>
      </header>

      <div className="flex min-h-0 flex-1 gap-6 overflow-auto p-6">
        {/* ── setup ── */}
        <main className="flex min-w-0 flex-1 flex-col gap-5">
          <UpdateBanner />
          {missing && missing.length > 0 && (
            <section className="rounded-2xl border border-gold-500/30 bg-gold-500/5 p-5">
              <h2 className="mb-1 text-base font-bold text-gold-500">قبل أول تسجيل: الأذونات المطلوبة على Mac</h2>
              <p className="mb-4 text-sm text-ink-300">
                يطلب macOS موافقتك مرة واحدة فقط. اضغط «منح الإذن» لكل بند، ثم اضغط «إعادة تشغيل Recast» في الأسفل حتى يطبّق النظام
                الأذونات الجديدة.
              </p>
              <ol className="flex flex-col gap-2">
                {missing.map(
                  (m, i) =>
                    m && (
                      <li key={m.kind} className="flex items-center gap-4 rounded-xl bg-ink-850 p-3">
                        <span className="grid size-7 shrink-0 place-items-center rounded-full bg-ink-700 text-sm font-bold">
                          {i + 1}
                        </span>
                        <div className="flex-1">
                          <div className="text-sm font-bold text-ink-200">{m.title}</div>
                          <div className="text-xs text-ink-400">{m.text}</div>
                        </div>
                        <button
                          className="rounded-lg bg-ink-700 px-3 py-1.5 text-sm hover:bg-ink-600"
                          onClick={async () => {
                            setPerms(await window.recast.requestPermission(m.kind))
                            if (m.kind === 'microphone' || m.kind === 'camera') void refreshMics()
                          }}
                        >
                          منح الإذن
                        </button>
                      </li>
                    )
                )}
              </ol>
              <div className="mt-4 flex flex-wrap items-center gap-3">
                <button
                  className="rounded-lg bg-ember-500 px-4 py-2 text-sm font-bold text-white hover:bg-ember-400"
                  onClick={() => void window.recast.relaunch()}
                >
                  إعادة تشغيل Recast
                </button>
                <span className="text-xs text-ink-400">
                  إن كان الإذن مفعّلاً في الإعدادات ولا يزال يظهر هنا: احذف Recast من القائمة بزر (−) ثم أضفه من جديد.
                </span>
              </div>
            </section>
          )}

          <section className="rounded-2xl bg-ink-850 p-5">
            <div className="mb-3 flex items-center justify-between">
              <h2 className="text-base font-bold">ماذا تريد أن تسجّل؟</h2>
              <button className="text-xs text-ink-400 hover:text-ink-200" onClick={() => void refreshSources()}>
                تحديث
              </button>
            </div>
            {sources.length === 0 ? (
              <div className="rounded-xl border border-dashed border-ink-600 p-8 text-center text-sm text-ink-400">
                {sourceError
                  ? 'لا يمكن قراءة الشاشات بعد. تأكد من إذن «تسجيل الشاشة» ثم اضغط «تحديث».'
                  : 'جارٍ البحث عن الشاشات…'}
              </div>
            ) : (
              <div className="grid grid-cols-[repeat(auto-fill,minmax(220px,1fr))] gap-3">
                {sources.map((s) => {
                  const active = s.id === selectedSource?.id
                  return (
                    <button
                      key={s.id}
                      onClick={() => update({ sourceId: s.id })}
                      className={`group overflow-hidden rounded-xl border-2 text-right transition ${
                        active ? 'border-ember-500' : 'border-transparent hover:border-ink-600'
                      }`}
                    >
                      <img src={s.thumbnail} alt="" className="aspect-video w-full bg-black object-cover" />
                      <div className="flex items-center justify-between bg-ink-800 px-3 py-2 text-sm">
                        <span className="font-medium">{s.name}</span>
                        {active && <span className="text-xs text-ember-400">مختارة</span>}
                      </div>
                    </button>
                  )
                })}
              </div>
            )}
            <p className="mt-3 text-xs text-ink-400">
              يُسجَّل بدقة الشاشة الأصلية الكاملة (بما فيها Retina). النافذة الواحدة والمنطقة المحددة قادمتان في التحديث التالي.
            </p>
          </section>

          <div className="grid grid-cols-1 gap-5 xl:grid-cols-2">
            <section className="rounded-2xl bg-ink-850 p-5">
              <h2 className="mb-3 text-base font-bold">الصوت والكاميرا</h2>
              <label className="mb-1 block text-xs text-ink-400">الميكروفون</label>
              <select
                className="mb-4 w-full rounded-lg bg-ink-800 px-3 py-2 text-sm outline-none ring-ember-500 focus:ring-1"
                value={micId ?? ''}
                onChange={(e) => update({ micId: e.target.value || null })}
              >
                <option value="">بدون صوت</option>
                {mics.map((m, i) => (
                  <option key={m.deviceId} value={m.deviceId}>
                    {m.label || `ميكروفون ${i + 1}`}
                  </option>
                ))}
              </select>
              <label className="-mt-2 mb-4 flex cursor-pointer items-start gap-2 rounded-lg bg-ink-800 px-3 py-2 text-sm">
                <input
                  type="checkbox"
                  className="mt-1"
                  checked={systemAudio}
                  onChange={(e) => update({ systemAudio: e.target.checked })}
                />
                <span>
                  تسجيل صوت الجهاز
                  <span className="block text-xs text-ink-400">
                    صوت الفيديوهات والمكالمات على شاشتك، في مسار منفصل تضبط مستواه في المحرر.
                    {info?.platform === 'darwin' ? ' يحتاج macOS 13 أو أحدث.' : ''}
                  </span>
                </span>
              </label>
              <label className="mb-1 block text-xs text-ink-400">الكاميرا</label>
              <select
                className="mb-2 w-full rounded-lg bg-ink-800 px-3 py-2 text-sm outline-none ring-ember-500 focus:ring-1"
                value={cameraId ?? ''}
                onChange={(e) => update({ cameraId: e.target.value || null })}
              >
                <option value="">بدون كاميرا</option>
                {cams.map((c, i) => (
                  <option key={c.deviceId} value={c.deviceId}>
                    {c.label || `كاميرا ${i + 1}`}
                  </option>
                ))}
              </select>
              {cameraId && (
                <div className="mb-4">
                  <div className="mb-1.5 grid grid-cols-4 gap-1.5">
                    {(Object.keys(CAMERA_SHAPES) as CameraShape[]).map((sh) => (
                      <button
                        key={sh}
                        onClick={() => update({ cameraShape: sh })}
                        className={`rounded-lg py-1.5 text-xs transition ${
                          cameraShape === sh ? 'bg-ember-500 text-white' : 'bg-ink-800 hover:bg-ink-700'
                        }`}
                      >
                        {CAMERA_SHAPES[sh].label}
                      </button>
                    ))}
                  </div>
                  <label className="mb-1 mt-3 block text-xs text-ink-400">خلفيتك (عزل محلي على جهازك)</label>
                  <div className="mb-2 grid grid-cols-3 gap-1.5">
                    {(
                      [
                        ['original', 'بلا عزل'],
                        ['blur', 'تغبيش'],
                        ['brand', 'خلفية الهوية']
                      ] as [CameraBackground, string][]
                    ).map(([v, label]) => (
                      <button
                        key={v}
                        onClick={() => update({ cameraBackground: v })}
                        className={`rounded-lg py-1.5 text-xs transition ${
                          cameraBackground === v ? 'bg-ember-500 text-white' : 'bg-ink-800 hover:bg-ink-700'
                        }`}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                  <div className="mb-2 grid grid-cols-4 gap-1.5">
                    {CAMERA_PRESETS.map((b) => (
                      <button
                        key={b.id}
                        title={b.name}
                        onClick={() => update({ cameraBackground: 'preset', cameraPreset: b.id })}
                        className={`overflow-hidden rounded-lg text-[11px] ring-2 transition ${
                          cameraBackground === 'preset' && cameraPreset === b.id ? 'ring-ember-500' : 'ring-transparent hover:ring-ink-500'
                        }`}
                      >
                        <span className="block h-9" style={{ background: b.css }} />
                        <span className="block bg-ink-800 py-0.5">{b.name}</span>
                      </button>
                    ))}
                  </div>
                  <p className="text-xs text-ink-400">
                    تظهر الكاميرا فوق الشاشة أثناء التسجيل: اسحبها بالفأرة، وكبّرها أو صغّرها من زاويتها أو بعجلة الفأرة. لا تُحرق
                    في تسجيل الشاشة، وترى نفسك على الخلفية المختارة مباشرة، ويمكنك تغييرها لاحقاً في المحرر.
                  </p>
                </div>
              )}
              {!cameraId && <div className="mb-4" />}
              <label className="mb-1 block text-xs text-ink-400">سلاسة التسجيل</label>
              <div className="flex gap-2">
                {([60, 30] as const).map((f) => (
                  <button
                    key={f}
                    onClick={() => update({ fps: f })}
                    className={`flex-1 rounded-lg px-3 py-2 text-sm transition ${
                      fps === f ? 'bg-ember-500 text-white' : 'bg-ink-800 hover:bg-ink-700'
                    }`}
                  >
                    <span className="num">{f}</span> إطار/ث {f === 60 ? '— أنعم' : '— أخف على الجهاز'}
                  </button>
                ))}
              </div>
            </section>

            <section className="rounded-2xl bg-ink-850 p-5">
              <h2 className="mb-3 text-base font-bold">قالب الهوية</h2>
              <div className="grid grid-cols-2 gap-2">
                {BUILTIN_STYLES.map((s) => (
                  <button
                    key={s.id}
                    onClick={() => update({ styleId: s.id })}
                    className={`rounded-xl border-2 p-1.5 text-right transition ${
                      styleId === s.id ? 'border-ember-500' : 'border-transparent hover:border-ink-600'
                    }`}
                  >
                    <StylePreview style={s} />
                    <div className="px-1 pt-1.5 text-xs font-medium">{s.name}</div>
                  </button>
                ))}
              </div>
            </section>
          </div>

          <section className="rounded-2xl bg-ink-850 p-5">
            <label className="flex cursor-pointer items-start gap-2">
              <input
                type="checkbox"
                className="mt-1.5"
                checked={prompterOn}
                onChange={(e) => update({ prompter: e.target.checked })}
              />
              <span>
                <span className="text-base font-bold">الملقّن</span>
                <span className="block text-xs text-ink-400">
                  يمر نصك أعلى الشاشة قرب الكاميرا أثناء التسجيل، ولا يظهر في الفيديو.
                </span>
              </span>
            </label>
            {prompterOn && (
              <div className="mt-3">
                <textarea
                  dir="auto"
                  rows={6}
                  value={prompterText}
                  onChange={(e) => update({ prompterText: e.target.value })}
                  placeholder="الصق السكريبت هنا…"
                  className="w-full resize-y rounded-lg bg-ink-800 px-3 py-2 text-sm leading-relaxed outline-none ring-ember-500 focus:ring-1"
                />
                <p className="mt-1.5 text-xs text-ink-400">
                  {prompterText.trim() ? (
                    <>
                      <span className="num">{countWords(prompterText)}</span> كلمة · نحو{' '}
                      <span className="num">{formatTime(readingSeconds(prompterText, loadPrompterView().wpm))}</span> بالسرعة الحالية.
                      السرعة وحجم الخط تضبطهما من نافذة الملقّن، وعجلة الفأرة تحرّك النص.
                      {info && (
                        <>
                          {' '}
                          لإيقاف النص ومتابعته:{' '}
                          <kbd className="num rounded bg-ink-800 px-1.5 py-0.5">
                            {prettyShortcut(info.shortcuts.prompter, info.platform)}
                          </kbd>
                        </>
                      )}
                    </>
                  ) : (
                    'بلا نص لن يظهر الملقّن.'
                  )}
                </p>
              </div>
            )}
          </section>

          <div className="flex flex-col items-center gap-3 pb-2 pt-2">
            {flow.error && (
              <div className="flex w-full max-w-xl items-start gap-3 rounded-xl bg-red-500/10 p-3 text-sm text-red-300">
                <span className="flex-1">{flow.error}</span>
                <button className="text-xs underline" onClick={clearFlowError}>
                  إغلاق
                </button>
              </div>
            )}
            <button
              disabled={!selectedSource || flow.busy}
              onClick={record}
              className="group flex items-center gap-4 rounded-full bg-ember-500 py-4 pe-10 ps-5 text-xl font-extrabold text-white shadow-[0_10px_40px_-10px] shadow-ember-500/60 transition hover:bg-ember-400 disabled:cursor-not-allowed disabled:opacity-50"
            >
              <span className="grid size-11 place-items-center rounded-full bg-white/15">
                <span className="size-5 rounded-full bg-white" />
              </span>
              {flow.busy ? 'جارٍ التجهيز…' : 'ابدأ التسجيل'}
            </button>
            {info && (
              <p className="text-xs text-ink-400">
                اختصار من أي مكان:{' '}
                <kbd className="num rounded bg-ink-800 px-1.5 py-0.5">
                  {prettyShortcut(info.shortcuts.record, info.platform)}
                </kbd>{' '}
                للبدء والإيقاف ·{' '}
                <kbd className="num rounded bg-ink-800 px-1.5 py-0.5">
                  {prettyShortcut(info.shortcuts.pause, info.platform)}
                </kbd>{' '}
                للإيقاف المؤقت
              </p>
            )}
          </div>
        </main>

        {/* ── recent ── */}
        <aside className="flex w-80 shrink-0 flex-col gap-3">
          <h2 className="text-sm font-bold text-ink-300">تسجيلاتك</h2>
          {sessions.length === 0 && (
            <div className="rounded-xl bg-ink-850 p-4 text-sm text-ink-400">لا توجد تسجيلات بعد. أول فيديو على بعد ضغطة.</div>
          )}
          {sessions.map((s) => (
            <SessionCard key={s.id} s={s} recovering={recovering === s.id} onRecover={() => void recover(s.id)} onChanged={refreshSessions} />
          ))}
        </aside>
      </div>
    </div>
  )
}

/** One recording in the list: open, recover, rename, reveal, move to the Trash. */
function SessionCard({
  s,
  recovering,
  onRecover,
  onChanged
}: {
  s: SessionSummary
  recovering: boolean
  onRecover: () => void
  onChanged: () => Promise<void>
}): React.JSX.Element {
  const [editing, setEditing] = useState(false)
  const [name, setName] = useState(s.name)
  const [confirmDelete, setConfirmDelete] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const save = async (): Promise<void> => {
    setEditing(false)
    if (name.trim() === s.name || !name.trim()) return setName(s.name)
    try {
      await window.recast.sessions.rename(s.id, name)
      await onChanged()
    } catch (err) {
      setError(String(err))
      setName(s.name)
    }
  }
  const trash = async (): Promise<void> => {
    try {
      await window.recast.sessions.trash(s.id)
      await onChanged()
    } catch (err) {
      setError(String(err))
      setConfirmDelete(false)
    }
  }

  return (
    <div className="group rounded-xl bg-ink-850 p-3">
      {editing ? (
        <input
          autoFocus
          value={name}
          onChange={(e) => setName(e.target.value)}
          onBlur={() => void save()}
          onKeyDown={(e) => {
            if (e.key === 'Enter') void save()
            if (e.key === 'Escape') {
              setName(s.name)
              setEditing(false)
            }
          }}
          className="mb-1 w-full rounded-md bg-ink-800 px-2 py-1 text-sm outline-none ring-1 ring-ember-500"
        />
      ) : (
        <button
          title="اضغط لإعادة التسمية"
          onClick={() => setEditing(true)}
          className="mb-1 block w-full truncate text-right text-sm font-medium hover:text-ember-400"
        >
          {s.name}
        </button>
      )}
      <div className="mb-2 flex items-center gap-2 text-xs text-ink-400">
        <span className="num">{formatTime(s.duration)}</span>
        <StatusBadge status={s.status} />
      </div>
      {confirmDelete ? (
        <div className="rounded-lg bg-red-500/10 p-2 text-xs text-red-200">
          <p className="mb-2">نقل هذا التسجيل إلى سلة المهملات؟ يمكنك استرجاعه منها لاحقاً.</p>
          <div className="flex gap-2">
            <button className="rounded-md bg-red-500/80 px-3 py-1 text-white hover:bg-red-500" onClick={() => void trash()}>
              نقل إلى السلة
            </button>
            <button className="rounded-md px-2 py-1 hover:text-white" onClick={() => setConfirmDelete(false)}>
              إلغاء
            </button>
          </div>
        </div>
      ) : (
        <div className="flex items-center gap-2">
          {s.status === 'ready' && (
            <button
              className="rounded-lg bg-ink-700 px-3 py-1 text-xs hover:bg-ink-600"
              onClick={() => (window.location.hash = `/editor/${encodeURIComponent(s.id)}`)}
            >
              فتح في المحرر
            </button>
          )}
          {(s.status === 'interrupted' || s.status === 'failed') && (
            <button
              disabled={recovering}
              className="rounded-lg bg-gold-500/20 px-3 py-1 text-xs text-gold-500 hover:bg-gold-500/30"
              onClick={onRecover}
            >
              {recovering ? 'جارٍ الاسترجاع…' : 'استرجاع التسجيل'}
            </button>
          )}
          <button
            className="rounded-lg px-2 py-1 text-xs text-ink-400 hover:text-ink-200"
            onClick={() => void window.recast.sessions.reveal(s.id)}
          >
            المجلد
          </button>
          {s.status !== 'recording' && s.status !== 'processing' && (
            <button
              title="حذف"
              className="ms-auto rounded-lg px-2 py-1 text-xs text-ink-500 opacity-0 transition hover:text-red-300 group-hover:opacity-100"
              onClick={() => setConfirmDelete(true)}
            >
              حذف
            </button>
          )}
        </div>
      )}
      {error && <p className="mt-2 text-xs text-red-300">{error}</p>}
    </div>
  )
}

function StatusBadge({ status }: { status: SessionSummary['status'] }): React.JSX.Element | null {
  const map: Record<SessionSummary['status'], [string, string]> = {
    ready: ['جاهز', 'text-teal-400'],
    interrupted: ['انقطع — قابل للاسترجاع', 'text-gold-500'],
    failed: ['يحتاج استرجاع', 'text-gold-500'],
    recording: ['قيد التسجيل', 'text-ember-400'],
    processing: ['قيد المعالجة', 'text-ink-300']
  }
  const [label, cls] = map[status]
  return <span className={cls}>{label}</span>
}
