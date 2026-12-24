import { useEditor } from '@/lib/editorStore'
import { formatTime } from '@/lib/media'
import { addBlur, MIN_BLUR_LEN, removeBlur, updateBlur } from '@/lib/blurActions'

/** Hides private parts of the screen (numbers, emails, balances) in the preview and the export. */
export function BlurPanel(): React.JSX.Element {
  const project = useEditor((s) => s.project)!
  const selectedId = useEditor((s) => s.selectedBlurId)
  const { selectBlur, seek, update } = useEditor.getState()
  const blurs = project.blurs ?? []
  const b = blurs.find((x) => x.id === selectedId)

  return (
    <div>
      <h3 className="mb-2 text-sm font-bold">إخفاء جزء من الشاشة</h3>
      <p className="mb-3 text-xs leading-relaxed text-ink-400">
        يخفي رقماً أو إيميلاً أو رصيداً ظهر في التسجيل. ضع المؤشر عند ظهوره، أضف التغبيش، ثم اسحبه على المعاينة فوق المكان.
      </p>
      <div className="mb-4 flex gap-2">
        <button
          className="flex-1 rounded-lg bg-ember-500 py-2 text-sm font-bold text-white hover:bg-ember-400"
          onClick={() => addBlur(false)}
        >
          + من المؤشر
        </button>
        <button className="flex-1 rounded-lg bg-ink-700 py-2 text-sm hover:bg-ink-600" onClick={() => addBlur(true)}>
          + طوال الفيديو
        </button>
      </div>

      {blurs.map((x) => (
        <div
          key={x.id}
          className={`mb-1.5 flex items-center gap-1 rounded-lg px-2 py-1.5 text-xs ${x.id === selectedId ? 'bg-ink-700 text-white' : 'bg-ink-800 text-ink-300'}`}
        >
          <button
            className="num flex-1 text-right hover:text-white"
            dir="ltr"
            onClick={() => {
              selectBlur(x.id)
              seek(x.start)
            }}
          >
            {formatTime(x.start, true)} – {formatTime(x.end, true)}
          </button>
          <button className="rounded px-1.5 py-0.5 hover:bg-ink-600" onClick={() => removeBlur(x.id)}>
            حذف
          </button>
        </div>
      ))}

      {b && (
        <div className="mt-4 rounded-xl bg-ink-800 p-3">
          <div className="mb-3 grid grid-cols-2 gap-1.5">
            {(
              [
                ['blur', 'تغبيش'],
                ['solid', 'إخفاء كامل']
              ] as const
            ).map(([k, label]) => (
              <button
                key={k}
                onClick={() => updateBlur(b.id, (x) => void (x.kind = k))}
                className={`rounded-lg py-1.5 text-xs ${b.kind === k ? 'bg-sky-500 text-white' : 'bg-ink-700 hover:bg-ink-600'}`}
              >
                {label}
              </button>
            ))}
          </div>
          {b.kind === 'blur' && (
            <label className="mb-3 block text-xs text-ink-300">
              القوة
              <input
                type="range"
                className="mt-1 w-full"
                min={0}
                max={1}
                step={0.05}
                value={b.strength}
                onPointerDown={() => update(() => undefined)}
                onChange={(e) => updateBlur(b.id, (x) => void (x.strength = Number(e.target.value)), false)}
              />
            </label>
          )}
          <div className="mb-1 text-xs text-ink-300">المدة</div>
          <div className="grid grid-cols-3 gap-1.5 text-xs">
            <button
              className="rounded-lg bg-ink-700 py-1.5 hover:bg-ink-600"
              onClick={() => updateBlur(b.id, (x) => void (x.start = Math.min(useEditor.getState().time, x.end - MIN_BLUR_LEN)))}
            >
              يبدأ هنا
            </button>
            <button
              className="rounded-lg bg-ink-700 py-1.5 hover:bg-ink-600"
              onClick={() => updateBlur(b.id, (x) => void (x.end = Math.max(useEditor.getState().time, x.start + MIN_BLUR_LEN)))}
            >
              ينتهي هنا
            </button>
            <button
              className="rounded-lg bg-ink-700 py-1.5 hover:bg-ink-600"
              onClick={() =>
                updateBlur(b.id, (x) => {
                  x.start = 0
                  x.end = project.duration
                })
              }
            >
              كل الفيديو
            </button>
          </div>
        </div>
      )}
      <p className="mt-4 text-xs leading-relaxed text-ink-400">
        المنطقة ثابتة على الشاشة وتتبع التكبير، لكنها لا تتبع الصفحة إن مرّرتها. لكلمات المرور والأرقام الحساسة اختر «إخفاء كامل».
      </p>
    </div>
  )
}
