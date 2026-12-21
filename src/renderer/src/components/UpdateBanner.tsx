import { useEffect, useState } from 'react'
import type { UpdateState } from '@shared/types'

/** «إصدار جديد متاح»: download, then restart into the new version, from inside the app. */
export function UpdateBanner(): React.JSX.Element | null {
  const [s, setS] = useState<UpdateState>({ status: 'idle' })
  const [hidden, setHidden] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [platform, setPlatform] = useState('')

  useEffect(() => {
    void window.recast.update.get().then(setS)
    void window.recast.info().then((i) => setPlatform(i.platform))
    return window.recast.update.onState(setS)
  }, [])

  if (hidden && s.status === 'available') return null
  if (s.status === 'idle' || s.status === 'none') return null

  const mb = (n: number): string => `${Math.round(n / 1048576)} م.ب`
  const install = async (): Promise<void> => {
    setError(null)
    try {
      await window.recast.update.install()
    } catch (err) {
      setError(err instanceof Error ? err.message.replace(/^.*Error: /, '') : String(err))
    }
  }

  return (
    <section className="flex items-center gap-4 rounded-2xl border border-ember-500/30 bg-ember-500/5 px-5 py-4">
      <div className="grid size-10 shrink-0 place-items-center rounded-full bg-ember-500/15 text-lg text-ember-400">↑</div>
      <div className="min-w-0 flex-1">
        {s.status === 'available' && (
          <>
            <div className="text-sm font-bold">إصدار جديد من Recast متاح: {s.version}</div>
            <div className="text-xs text-ink-400">
              حجم التحميل {mb(s.size)}. تبقى تسجيلاتك وإعداداتك كما هي.
            </div>
          </>
        )}
        {s.status === 'downloading' && (
          <>
            <div className="mb-2 text-sm font-bold">
              جارٍ تحميل الإصدار {s.version}… <span className="num">{Math.round(s.progress * 100)}%</span>
            </div>
            <div className="h-1.5 overflow-hidden rounded-full bg-ink-700">
              <div className="h-full bg-ember-500 transition-all" style={{ width: `${s.progress * 100}%` }} />
            </div>
          </>
        )}
        {s.status === 'ready' && (
          <>
            <div className="text-sm font-bold">الإصدار {s.version} جاهز للتثبيت</div>
            <div className="text-xs text-ink-400">
              {platform === 'darwin'
                ? 'يُغلق Recast ثم يفتح من جديد بالإصدار الجديد خلال ثوانٍ.'
                : 'يُغلق Recast ويبدأ برنامج التثبيت. اتبع خطواته ثم افتح Recast.'}
            </div>
          </>
        )}
        {s.status === 'error' && (
          <>
            <div className="text-sm font-bold text-red-300">تعذر تحميل التحديث</div>
            <div className="text-xs text-ink-400">{s.message}</div>
          </>
        )}
        {error && <div className="mt-1 text-xs text-red-300">{error}</div>}
      </div>
      {s.status === 'available' && (
        <>
          <button className="text-xs text-ink-400 hover:text-ink-200" onClick={() => setHidden(true)}>
            لاحقاً
          </button>
          <button
            className="rounded-lg bg-ember-500 px-4 py-2 text-sm font-bold text-white hover:bg-ember-400"
            onClick={() => void window.recast.update.download()}
          >
            تحميل التحديث
          </button>
        </>
      )}
      {s.status === 'ready' && (
        <button
          className="rounded-lg bg-ember-500 px-4 py-2 text-sm font-bold text-white hover:bg-ember-400"
          onClick={() => void install()}
        >
          {platform === 'darwin' ? 'تثبيت وإعادة التشغيل' : 'تثبيت الآن'}
        </button>
      )}
      {s.status === 'error' && (
        <button
          className="rounded-lg bg-ink-700 px-4 py-2 text-sm hover:bg-ink-600"
          onClick={() => void window.recast.update.download()}
        >
          إعادة المحاولة
        </button>
      )}
    </section>
  )
}
