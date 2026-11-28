import { useEffect, useState } from 'react'
import type { ControlState } from '@shared/types'
import { formatTime } from '@/lib/media'

/** Floating recording bar (its own always-on-top window, excluded from the capture). */
export function ControlBar(): React.JSX.Element {
  const [state, setState] = useState<ControlState>({ phase: 'idle' })

  useEffect(() => {
    document.body.classList.add('control-window')
    return window.recast.control.onState(setState)
  }, [])

  return (
    <div className="flex h-screen items-center justify-center p-2">
      <div className="drag flex h-[64px] w-full items-center gap-3 rounded-full border border-white/10 bg-ink-950/95 px-3 shadow-2xl">
        {state.phase === 'countdown' && (
          <div className="flex w-full items-center justify-center gap-3">
            <span className="text-sm text-ink-300">يبدأ التسجيل خلال</span>
            <span key={state.seconds} className="num text-3xl font-extrabold text-ember-500">
              {state.seconds}
            </span>
          </div>
        )}

        {state.phase === 'recording' && (
          <>
            <button
              className="no-drag grid size-11 place-items-center rounded-full bg-ember-500 text-white transition hover:bg-ember-400"
              title="إيقاف وإنهاء التسجيل"
              onClick={() => window.recast.control.command('stop')}
            >
              <span className="size-4 rounded-[3px] bg-white" />
            </button>
            <div className="flex flex-1 items-center gap-2">
              <span
                className={`size-2.5 rounded-full ${state.paused ? 'bg-gold-500' : 'rec-dot bg-red-500'}`}
              />
              <span className="num text-xl font-bold text-white">{formatTime(state.elapsed)}</span>
              <span className="text-xs text-ink-400">{state.paused ? 'متوقف مؤقتاً' : 'جارٍ التسجيل'}</span>
            </div>
            <button
              className="no-drag rounded-full bg-ink-700 px-4 py-2 text-sm font-medium text-ink-200 transition hover:bg-ink-600"
              onClick={() => window.recast.control.command(state.paused ? 'resume' : 'pause')}
            >
              {state.paused ? 'استئناف' : 'إيقاف مؤقت'}
            </button>
          </>
        )}

        {state.phase === 'processing' && (
          <div className="flex w-full items-center justify-center gap-3 text-sm text-ink-200">
            <span className="size-4 animate-spin rounded-full border-2 border-ember-500 border-t-transparent" />
            {state.message}
          </div>
        )}

        {state.phase === 'idle' && <div className="w-full text-center text-sm text-ink-400">Recast</div>}
      </div>
    </div>
  )
}
