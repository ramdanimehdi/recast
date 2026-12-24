import { useEditor } from '@/lib/editorStore'
import { formatTime } from '@/lib/media'
import { playAcross, removeTrim, trimAtPlayhead } from '@/lib/trimActions'

/** Parts removed by hand: add one, listen to the join, or bring it back. */
export function TrimPanel(): React.JSX.Element {
  const trims = useEditor((s) => s.project!.trims) ?? []
  const selected = useEditor((s) => s.selectedTrimId)
  const { selectTrim, seek } = useEditor.getState()

  return (
    <div className="mb-6 border-b border-white/5 pb-5">
      <h3 className="mb-2 text-sm font-bold">القص اليدوي</h3>
      <p className="mb-3 text-xs leading-relaxed text-ink-400">
        أخطأت في جملة؟ ضع المؤشر عند بدايتها واضغط «قص جزء»، ثم اسحب حافتَي الكتلة الحمراء. التسجيل الأصلي لا يُمس.
      </p>
      <button
        className="mb-3 w-full rounded-xl bg-red-500/85 py-2.5 text-sm font-bold text-white hover:bg-red-500"
        onClick={trimAtPlayhead}
      >
        ✂ قص جزء من المؤشر <kbd className="num ms-1 rounded bg-black/25 px-1.5 text-xs font-normal">X</kbd>
      </button>
      {trims.map((t) => (
        <div
          key={t.id}
          className={`mb-1.5 flex items-center gap-1 rounded-lg px-2 py-1.5 text-xs ${t.id === selected ? 'bg-ink-700 text-white' : 'bg-ink-800 text-ink-300'}`}
        >
          <button
            className="num flex-1 text-right hover:text-white"
            dir="ltr"
            onClick={() => {
              selectTrim(t.id)
              seek(t.start)
            }}
          >
            {formatTime(t.start, true)} – {formatTime(t.end, true)}
          </button>
          <button className="rounded px-1.5 py-0.5 hover:bg-ink-600" title="استمع إلى موضع القص" onClick={() => playAcross(t)}>
            ▶
          </button>
          <button className="rounded px-1.5 py-0.5 hover:bg-ink-600" title="إرجاع هذا الجزء" onClick={() => removeTrim(t.id)}>
            إرجاع
          </button>
        </div>
      ))}
    </div>
  )
}
