import type { RecordingOptions } from '@shared/types'
import { getMicStream, getScreenStream, Recorder } from './recorder'

type Listener = (state: FlowState) => void
export type FlowState = { busy: boolean; error: string | null; finishedSessionId: string | null }

let state: FlowState = { busy: false, error: null, finishedSessionId: null }
const listeners = new Set<Listener>()

function set(patch: Partial<FlowState>): void {
  state = { ...state, ...patch }
  listeners.forEach((l) => l(state))
}

export function subscribeFlow(l: Listener): () => void {
  listeners.add(l)
  l(state)
  return () => listeners.delete(l)
}

export function clearFlowError(): void {
  set({ error: null })
}

export interface FlowHooks {
  /** Replace the real capture (used by the self-test). */
  streams?: () => Promise<{ screen: MediaStream; mic: MediaStream | null }>
  onStarted?: () => void
  navigate?: boolean
}

/**
 * Full recording round-trip, driven from the main window (which stays alive but hidden):
 * begin → (countdown in the control bar) → go → chunks every 2 s → stop → finalize → editor.
 */
export async function startRecording(opts: RecordingOptions, hooks: FlowHooks = {}): Promise<void> {
  if (state.busy) return
  set({ busy: true, error: null, finishedSessionId: null })
  const api = window.recast.rec
  let recorder: Recorder | null = null
  let off: (() => void) | null = null

  try {
    const { display } = await api.begin(opts)
    let screen: MediaStream
    let mic: MediaStream | null = null
    try {
      if (hooks.streams) {
        ;({ screen, mic } = await hooks.streams())
      } else {
        screen = await getScreenStream(display, opts.fps)
        if (opts.micDeviceId) mic = await getMicStream(opts.micDeviceId)
      }
    } catch (err) {
      await api.cancel(String(err))
      throw new Error(describeCaptureError(err))
    }
    recorder = new Recorder(screen, mic, opts.fps)
    const rec = recorder
    console.info('[recast] capture settings', rec.screenSettings, rec.videoMime)
    // If the captured screen disappears (display unplugged…), finish cleanly.
    screen.getVideoTracks()[0]?.addEventListener('ended', () => void api.stop())

    await new Promise<void>((resolve, reject) => {
      off = api.onCommand(async (cmd) => {
        try {
          if (cmd === 'go')
            rec.start(() => {
              void api.started()
              hooks.onStarted?.()
            })
          else if (cmd === 'pause') rec.pause()
          else if (cmd === 'resume') rec.resume()
          else if (cmd === 'cancel') {
            rec.release()
            await api.cancel()
            resolve()
          } else if (cmd === 'stop') {
            const duration = await rec.stop()
            const project = await api.finished(duration)
            set({ finishedSessionId: project.id })
            if (hooks.navigate !== false) window.location.hash = `/editor/${encodeURIComponent(project.id)}`
            resolve()
          }
        } catch (err) {
          reject(err)
        }
      })
    })
  } catch (err) {
    recorder?.release()
    set({ error: err instanceof Error ? err.message : String(err) })
  } finally {
    ;(off as (() => void) | null)?.()
    set({ busy: false })
  }
}

function describeCaptureError(err: unknown): string {
  const name = err instanceof DOMException ? err.name : ''
  if (name === 'NotAllowedError') return 'لم يُسمح بتسجيل الشاشة أو الميكروفون. راجع الأذونات ثم أعد المحاولة.'
  if (name === 'NotFoundError') return 'لم يتم العثور على الجهاز المختار (الشاشة أو الميكروفون).'
  if (name === 'NotReadableError') return 'الجهاز مستخدم من برنامج آخر حالياً.'
  return `تعذر بدء الالتقاط: ${String(err)}`
}
