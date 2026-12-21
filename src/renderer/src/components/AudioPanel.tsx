import { useState } from 'react'
import type { MusicSettings } from '@shared/types'
import { useEditor } from '@/lib/editorStore'

function Level(props: { label: string; value: number; max?: number; onChange: (v: number) => void; onBegin: () => void }): React.JSX.Element {
  return (
    <div className="mb-4">
      <div className="mb-1.5 flex justify-between text-xs">
        <span className="font-medium text-ink-300">{props.label}</span>
        <span className="num text-ink-400">{Math.round(props.value * 100)}%</span>
      </div>
      <input
        type="range"
        className="w-full"
        min={0}
        max={props.max ?? 1.5}
        step={0.01}
        value={props.value}
        onPointerDown={props.onBegin}
        onChange={(e) => props.onChange(Number(e.target.value))}
      />
    </div>
  )
}

/** Inspector tab «الصوت»: level of each recorded track, and background music. */
export function AudioPanel(): React.JSX.Element {
  const project = useEditor((s) => s.project)!
  const { update } = useEditor.getState()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const mix = project.mix ?? { mic: 1, system: 1 }
  const music = project.music ?? null

  const begin = (): void => update(() => undefined)
  const setMix = (patch: Partial<typeof mix>): void =>
    update(
      (p) => {
        p.mix = { ...(p.mix ?? { mic: 1, system: 1 }), ...patch }
      },
      { history: false }
    )
  const setMusic = (patch: Partial<MusicSettings>, history = true): void =>
    update(
      (p) => {
        if (p.music) Object.assign(p.music, patch)
      },
      { history }
    )

  const pick = async (file: File): Promise<void> => {
    setError(null)
    setBusy(true)
    try {
      const bytes = new Uint8Array(await file.arrayBuffer())
      // check the browser can play it before keeping it
      const ok = await new Promise<boolean>((resolve) => {
        const a = new Audio()
        const url = URL.createObjectURL(file)
        a.onloadedmetadata = () => resolve(a.duration > 0)
        a.onerror = () => resolve(false)
        a.src = url
        setTimeout(() => resolve(false), 8000)
      })
      if (!ok) throw new Error('لا يمكن قراءة هذا الملف. جرّب MP3 أو M4A أو WAV.')
      const ext = (file.name.split('.').pop() ?? 'mp3').toLowerCase().replace(/[^a-z0-9]/g, '')
      const saved = await window.recast.sessions.saveAsset(project.id, `music-${Date.now()}.${ext}`, bytes)
      update((p) => {
        p.music = { file: saved, name: file.name, volume: p.music?.volume ?? 0.35, duck: p.music?.duck ?? true, loop: p.music?.loop ?? true }
      })
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div>
      <h3 className="mb-3 text-sm font-bold">مستوى الصوت</h3>
      {project.media.mic ? (
        <Level label="صوتك (الميكروفون)" value={mix.mic} onBegin={begin} onChange={(v) => setMix({ mic: v })} />
      ) : (
        <p className="mb-4 text-xs text-ink-400">سُجّل هذا الفيديو بلا ميكروفون.</p>
      )}
      {project.media.system ? (
        <Level label="صوت الجهاز" value={mix.system} onBegin={begin} onChange={(v) => setMix({ system: v })} />
      ) : (
        <p className="mb-4 text-xs leading-relaxed text-ink-400">
          لم يُسجَّل صوت الجهاز في هذا الفيديو. فعّل «تسجيل صوت الجهاز» في الشاشة الرئيسية قبل التسجيل القادم.
        </p>
      )}

      <div className="my-5 h-px bg-white/5" />
      <h3 className="mb-1 text-sm font-bold">موسيقى خلفية</h3>
      <p className="mb-3 text-xs leading-relaxed text-ink-400">
        تنخفض تلقائياً حين تتكلم وتعود بين الجمل، وتتلاشى في آخر الفيديو. استعمل موسيقى تملك حق استخدامها.
      </p>
      {music ? (
        <div className="mb-4 rounded-lg bg-ink-800 p-3">
          <div className="mb-3 flex items-center gap-2 text-sm">
            <span className="text-lg">♪</span>
            <span className="flex-1 truncate" title={music.name}>
              {music.name}
            </span>
            <button className="text-xs text-ink-400 hover:text-red-300" onClick={() => update((p) => void (p.music = null))}>
              إزالة
            </button>
          </div>
          <Level label="مستوى الموسيقى" value={music.volume} max={1} onBegin={begin} onChange={(v) => setMusic({ volume: v }, false)} />
          <label className="mb-2 flex items-center gap-2 text-sm">
            <input type="checkbox" checked={music.duck} onChange={(e) => setMusic({ duck: e.target.checked })} />
            خفضها حين أتكلم
          </label>
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" checked={music.loop} onChange={(e) => setMusic({ loop: e.target.checked })} />
            تكرارها إن كانت أقصر من الفيديو
          </label>
        </div>
      ) : null}
      <label
        className={`block cursor-pointer rounded-lg border border-dashed border-ink-500 p-3 text-center text-xs text-ink-300 hover:border-ember-500 ${busy ? 'opacity-50' : ''}`}
      >
        {busy ? 'جارٍ التحميل…' : music ? 'تغيير الموسيقى' : 'اختر ملف موسيقى (MP3، M4A، WAV)'}
        <input
          type="file"
          accept="audio/*,.mp3,.m4a,.wav,.aac,.ogg"
          className="hidden"
          disabled={busy}
          onChange={(e) => {
            const f = e.target.files?.[0]
            e.target.value = ''
            if (f) void pick(f)
          }}
        />
      </label>
      {error && <p className="mt-2 text-xs text-red-300">{error}</p>}
    </div>
  )
}
