import { useEffect, useRef, useState } from 'react'
import { loadPrompterView, MAX_WPM, MIN_WPM, savePrompterView, scrollSpeed, type PrompterView } from '@/lib/prompter'

/** Distance from the top of the text area to the line being read. */
const READ_LINE = 44

/**
 * Teleprompter window. The script waits during the countdown, scrolls while recording, and stops
 * when the recording is paused. The wheel moves the text by hand at any time.
 */
export function Prompter(): React.JSX.Element {
  const [text, setText] = useState('')
  const [view, setView] = useState<PrompterView>(loadPrompterView)
  const [recording, setRecording] = useState(false)
  const [running, setRunning] = useState(true)
  const textRef = useRef<HTMLDivElement>(null)
  const offset = useRef(0)

  const place = (): void => {
    const el = textRef.current
    if (!el) return
    offset.current = Math.min(Math.max(0, el.offsetHeight - view.size), Math.max(0, offset.current))
    el.style.transform = `translateY(${READ_LINE - offset.current}px)`
  }

  useEffect(() => {
    document.body.classList.add('control-window')
    void window.recast.prompter.text().then(setText)
    const offState = window.recast.control.onState((s) => setRecording(s.phase === 'recording' && !s.paused))
    const offToggle = window.recast.prompter.onToggle(() => setRunning((r) => !r))
    return () => {
      offState()
      offToggle()
    }
  }, [])

  // keep the same line in place when the text size changes
  const lastHeight = useRef(0)
  useEffect(() => {
    const h = textRef.current?.offsetHeight ?? 0
    if (lastHeight.current > 0) offset.current *= h / lastHeight.current
    lastHeight.current = h
    place()
    savePrompterView(view)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [view, text])

  useEffect(() => {
    if (!recording || !running || !text) return
    let raf = 0
    let last = performance.now()
    const tick = (now: number): void => {
      const dt = Math.min(0.25, (now - last) / 1000)
      last = now
      offset.current += scrollSpeed(text, textRef.current?.offsetHeight ?? 0, view.wpm) * dt
      place()
      raf = requestAnimationFrame(tick)
    }
    raf = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(raf)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [recording, running, text, view])

  const base = 'no-drag grid h-7 min-w-7 place-items-center rounded-full px-2 text-xs'
  const btn = `${base} bg-ink-700 text-ink-200 hover:bg-ink-600`
  const speed = (d: number): void => setView((v) => ({ ...v, wpm: Math.min(MAX_WPM, Math.max(MIN_WPM, v.wpm + d)) }))
  const size = (d: number): void => setView((v) => ({ ...v, size: Math.min(56, Math.max(18, v.size + d)) }))

  return (
    <div className="flex h-screen flex-col overflow-hidden rounded-2xl border border-white/10 bg-ink-950/90">
      <div
        className="relative min-h-0 flex-1 overflow-hidden [mask-image:linear-gradient(transparent,black_16%,black_70%,transparent)]"
        onWheel={(e) => {
          offset.current += e.deltaY
          place()
        }}
      >
        <div
          ref={textRef}
          dir="auto"
          className="whitespace-pre-wrap px-8 text-center font-bold leading-[1.55] text-white"
          style={{ fontSize: view.size, transform: `translateY(${READ_LINE}px)` }}
        >
          {text}
        </div>
      </div>
      <div className="drag flex h-10 shrink-0 items-center justify-center gap-2 border-t border-white/10 px-3">
        <button className={`${base} bg-ember-500 text-white hover:bg-ember-400`} onClick={() => setRunning(!running)} title="إيقاف النص أو متابعته">
          {running ? '❚❚' : '▶'}
        </button>
        <button
          className={btn}
          title="من البداية"
          onClick={() => {
            offset.current = 0
            place()
          }}
        >
          ↺
        </button>
        <span className="mx-1 h-4 w-px bg-white/10" />
        <button className={btn} onClick={() => speed(-10)} title="أبطأ">
          −
        </button>
        <span className="text-xs text-ink-300">
          السرعة <span className="num">{view.wpm}</span>
        </span>
        <button className={btn} onClick={() => speed(10)} title="أسرع">
          +
        </button>
        <span className="mx-1 h-4 w-px bg-white/10" />
        <button className={btn} onClick={() => size(-2)} title="خط أصغر">
          أ−
        </button>
        <button className={btn} onClick={() => size(2)} title="خط أكبر">
          أ+
        </button>
      </div>
    </div>
  )
}
