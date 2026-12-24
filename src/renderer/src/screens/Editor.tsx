import { useEffect, useMemo, useState } from 'react'
import type { AspectRatio } from '@shared/types'
import { generateAutoZooms } from '@/engine/autoZoom'
import { ExportDialog } from '@/components/ExportDialog'
import { Inspector } from '@/components/Inspector'
import { Logo } from '@/components/Logo'
import { Preview } from '@/components/Preview'
import { Timeline } from '@/components/Timeline'
import { markSaved, useEditor } from '@/lib/editorStore'
import { formatTime } from '@/lib/media'
import { activeCuts, EditTimeline } from '@/engine/silence'
import { ensureLevels } from '@/lib/silenceActions'
import { deleteCaption } from '@/lib/captionActions'
import { setRangeEnd, setRangeStart } from '@/lib/rangeActions'
import { removeTrim, trimAtPlayhead } from '@/lib/trimActions'
import { removeBlur } from '@/lib/blurActions'

const ASPECT_OPTIONS: { v: AspectRatio; label: string }[] = [
  { v: '16:9', label: 'يوتيوب 16:9' },
  { v: '9:16', label: 'ريلز 9:16' },
  { v: '1:1', label: 'مربع 1:1' },
  { v: '4:5', label: 'انستقرام 4:5' }
]

export function Editor({ sessionId }: { sessionId: string }): React.JSX.Element {
  const project = useEditor((s) => s.project)
  const [error, setError] = useState<string | null>(null)
  const [exportOpen, setExportOpen] = useState(false)

  useEffect(() => {
    let cancelled = false
    window.recast.sessions
      .load(sessionId)
      .then(({ project: p, mouse }) => {
        if (cancelled) return
        markSaved(p)
        useEditor.getState().load(p, mouse)
        // First open: the zooms are ready on the timeline straight away.
        if (!p.autoZoomGenerated) {
          useEditor.getState().update(
            (d) => {
              d.zooms = generateAutoZooms(mouse, d.duration)
              d.autoZoomGenerated = true
            },
            { history: false }
          )
        }
        // measure the mic in the background, ready for silence removal
        void ensureLevels()
      })
      .catch((err) => setError(String(err)))
    return () => {
      cancelled = true
    }
  }, [sessionId])

  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      const target = e.target as HTMLElement
      if (target.tagName === 'INPUT' || target.tagName === 'SELECT' || target.tagName === 'TEXTAREA') return
      const s = useEditor.getState()
      const mod = e.metaKey || e.ctrlKey
      if (e.code === 'Space') {
        e.preventDefault()
        s.setPlaying(!s.playing)
      } else if ((e.key === 'Delete' || e.key === 'Backspace') && s.selectedCaptionId) {
        deleteCaption(s.selectedCaptionId)
      } else if ((e.key === 'Delete' || e.key === 'Backspace') && s.selectedTrimId) {
        removeTrim(s.selectedTrimId)
      } else if ((e.key === 'Delete' || e.key === 'Backspace') && s.selectedBlurId) {
        removeBlur(s.selectedBlurId)
      } else if (e.code === 'KeyX' && !mod) {
        trimAtPlayhead()
      } else if (e.code === 'KeyI' && !mod) {
        setRangeStart(s.time)
      } else if (e.code === 'KeyO' && !mod) {
        setRangeEnd(s.time)
      } else if ((e.key === 'Delete' || e.key === 'Backspace') && s.selectedZoomId) {
        const id = s.selectedZoomId
        s.update((p) => {
          p.zooms = p.zooms.filter((z) => z.id !== id)
        })
        s.select(null)
      } else if (mod && e.key.toLowerCase() === 'z') {
        e.preventDefault()
        if (e.shiftKey) s.redo()
        else s.undo()
      } else if (e.key === 'Escape') {
        s.select(null)
        s.selectCaption(null)
      } else if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
        const step = e.shiftKey ? 5 : 1 / 30
        s.seek(s.time + (e.key === 'ArrowRight' ? step : -step))
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  if (error) {
    return (
      <div className="grid h-full place-items-center">
        <div className="max-w-md rounded-2xl bg-ink-850 p-6 text-center">
          <p className="mb-4 text-red-300">تعذر فتح التسجيل: {error}</p>
          <button className="rounded-lg bg-ink-700 px-4 py-2" onClick={() => (window.location.hash = '/home')}>
            العودة للرئيسية
          </button>
        </div>
      </div>
    )
  }
  if (!project) {
    return <div className="grid h-full place-items-center text-ink-400">جارٍ فتح المحرر…</div>
  }

  return (
    <div className="flex h-full flex-col">
      <TopBar onExport={() => setExportOpen(true)} />
      <div className="flex min-h-0 flex-1 gap-4 p-4 pb-2">
        <Inspector />
        <div className="flex min-w-0 flex-1 flex-col gap-3">
          <div className="min-h-0 flex-1">
            <Preview />
          </div>
          <Transport />
        </div>
      </div>
      <div className="shrink-0 px-4 pb-4">
        <Timeline />
      </div>
      {exportOpen && <ExportDialog onClose={() => setExportOpen(false)} />}
    </div>
  )
}

function TopBar({ onExport }: { onExport: () => void }): React.JSX.Element {
  const project = useEditor((s) => s.project)!
  const canUndo = useEditor((s) => s.past.length > 0)
  const canRedo = useEditor((s) => s.future.length > 0)
  const { update, undo, redo } = useEditor.getState()

  return (
    <header className="drag flex h-14 shrink-0 items-center gap-4 border-b border-white/5 px-4 pt-1">
      <button
        className="no-drag rounded-lg px-2 py-1 text-sm text-ink-300 hover:bg-ink-800"
        onClick={() => {
          useEditor.getState().setPlaying(false)
          window.location.hash = '/home'
        }}
      >
        → الرئيسية
      </button>
      <Logo />
      <input
        className="no-drag w-64 rounded-lg bg-transparent px-2 py-1 text-sm font-medium outline-none hover:bg-ink-800 focus:bg-ink-800"
        value={project.name}
        onChange={(e) => update((p) => void (p.name = e.target.value), { history: false })}
      />
      <div className="no-drag mx-auto flex rounded-xl bg-ink-850 p-1">
        {ASPECT_OPTIONS.map((a) => (
          <button
            key={a.v}
            onClick={() => update((p) => void (p.aspect = a.v))}
            className={`rounded-lg px-3 py-1.5 text-xs font-medium transition ${
              project.aspect === a.v ? 'bg-ink-600 text-white' : 'text-ink-400 hover:text-ink-200'
            }`}
          >
            {a.label}
          </button>
        ))}
      </div>
      <div className="no-drag flex gap-1">
        <button disabled={!canUndo} onClick={undo} title="تراجع" className="rounded-lg px-2 py-1 text-ink-300 hover:bg-ink-800 disabled:opacity-30">
          ↶
        </button>
        <button disabled={!canRedo} onClick={redo} title="إعادة" className="rounded-lg px-2 py-1 text-ink-300 hover:bg-ink-800 disabled:opacity-30">
          ↷
        </button>
      </div>
      <button
        className="no-drag rounded-xl bg-ember-500 px-5 py-2 text-sm font-bold text-white hover:bg-ember-400"
        onClick={onExport}
      >
        تصدير
      </button>
    </header>
  )
}

function Transport(): React.JSX.Element {
  const playing = useEditor((s) => s.playing)
  const time = useEditor((s) => s.time)
  const project = useEditor((s) => s.project!)
  const duration = project.duration
  const edit = useMemo(() => new EditTimeline(activeCuts(project), duration), [project, duration])
  return (
    <div className="flex items-center justify-center gap-4">
      <span className="num w-20 text-left text-sm text-ink-300">{formatTime(time, true)}</span>
      <button
        className="grid size-11 place-items-center rounded-full bg-white text-ink-900 hover:bg-ink-200"
        onClick={() => useEditor.getState().setPlaying(!playing)}
        title="تشغيل / إيقاف (مسافة)"
      >
        {playing ? (
          <span className="flex gap-1">
            <span className="h-4 w-1.5 rounded-sm bg-ink-900" />
            <span className="h-4 w-1.5 rounded-sm bg-ink-900" />
          </span>
        ) : (
          <svg viewBox="0 0 24 24" className="ms-0.5 size-5 fill-ink-900"><path d="M8 5v14l11-7z" /></svg>
        )}
      </button>
      <span className="num w-20 text-sm text-ink-400" title={edit.hasCuts ? 'المدة بعد القص وحذف السكتات' : undefined}>
        {edit.hasCuts ? (
          <>
            {formatTime(edit.outDuration)} <span className="text-[10px] text-teal-400">✂</span>
          </>
        ) : (
          formatTime(duration)
        )}
      </span>
    </div>
  )
}
