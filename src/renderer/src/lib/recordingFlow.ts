import type { RecordingOptions } from '@shared/types'
import {
  cameraRecorder,
  getMicStream,
  getScreenStream,
  micRecorder,
  PausableClock,
  screenRecorder,
  systemRecorder,
  type TrackRecorder
} from './recorder'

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
  streams?: () => Promise<{ screen: MediaStream; mic: MediaStream | null; camera?: MediaStream | null }>
  onStarted?: () => void
  navigate?: boolean
}

/**
 * Full recording round-trip, driven from the main window (which stays alive but hidden):
 * begin → (countdown in the control bar) → go → chunks every 2 s → stop → finalize → editor.
 *
 * On macOS the screen is recorded by the native helper in the main process; this window then
 * only records the microphone. The camera is recorded by the floating camera bubble window.
 */
export async function startRecording(opts: RecordingOptions, hooks: FlowHooks = {}): Promise<void> {
  if (state.busy) return
  set({ busy: true, error: null, finishedSessionId: null })
  const api = window.recast.rec
  const recorders: TrackRecorder[] = []
  const streams: MediaStream[] = []
  let off: (() => void) | null = null
  const releaseAll = (): void => streams.forEach((s) => s.getTracks().forEach((t) => t.stop()))

  try {
    const { display, nativeScreen } = await api.begin(opts)
    let screen: MediaStream | null = null
    let mic: MediaStream | null = null
    let camera: MediaStream | null = null
    try {
      if (hooks.streams) {
        const s = await hooks.streams()
        screen = s.screen
        mic = s.mic
        camera = s.camera ?? null
      } else {
        if (opts.micDeviceId) mic = await getMicStream(opts.micDeviceId)
        if (!nativeScreen) screen = await getScreenStream(display, opts.fps, !!opts.systemAudio)
      }
    } catch (err) {
      await api.cancel(String(err))
      throw new Error(describeCaptureError(err))
    }
    for (const s of [screen, mic, camera]) if (s) streams.push(s)
    const clock = new PausableClock()

    await new Promise<void>((resolve, reject) => {
      off = api.onCommand(async (cmd, payload) => {
        try {
          if (cmd === 'go') {
            // The native helper failed to start: capture the screen here instead.
            if (payload?.screen === 'renderer' && !screen) {
              screen = await getScreenStream(display, opts.fps, !!opts.systemAudio)
              streams.push(screen)
            }
            if (screen) {
              // the computer's sound goes to its own file; the screen recorder gets the picture only
              const sound = screen.getAudioTracks()
              if (sound.length) {
                const r = systemRecorder(new MediaStream(sound))
                recorders.push(r)
                r.start(() => void api.trackStarted('system'))
              }
              const r = screenRecorder(sound.length ? new MediaStream(screen.getVideoTracks()) : screen, opts.fps)
              recorders.push(r)
              console.info('[recast] capture settings', screen.getVideoTracks()[0]?.getSettings())
              screen.getVideoTracks()[0]?.addEventListener('ended', () => void api.stop())
              r.start(() => {
                clock.begin()
                void api.started()
                hooks.onStarted?.()
              })
            } else {
              clock.begin()
              hooks.onStarted?.()
            }
            if (mic) {
              const r = micRecorder(mic)
              recorders.push(r)
              r.start(() => void api.trackStarted('mic'))
            }
            if (camera) {
              const r = cameraRecorder(camera)
              recorders.push(r)
              r.start(() => void api.trackStarted('camera'))
            }
          } else if (cmd === 'pause') {
            clock.pause()
            recorders.forEach((r) => r.pause())
          } else if (cmd === 'resume') {
            clock.resume()
            recorders.forEach((r) => r.resume())
          } else if (cmd === 'cancel') {
            releaseAll()
            await api.cancel()
            resolve()
          } else if (cmd === 'stop') {
            await Promise.all(recorders.map((r) => r.stop()))
            if (camera) await api.cameraFinished()
            const project = await api.finished(clock.elapsed())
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
    releaseAll()
    set({ error: err instanceof Error ? err.message : String(err) })
  } finally {
    ;(off as (() => void) | null)?.()
    set({ busy: false })
  }
}

function describeCaptureError(err: unknown): string {
  const name = err instanceof DOMException ? err.name : ''
  if (name === 'NotAllowedError') return 'لم يُسمح بتسجيل الشاشة أو الميكروفون أو الكاميرا. راجع الأذونات ثم أعد المحاولة.'
  if (name === 'NotFoundError') return 'لم يتم العثور على الجهاز المختار (الشاشة أو الميكروفون أو الكاميرا).'
  if (name === 'NotReadableError') return 'الجهاز مستخدم من برنامج آخر حالياً.'
  return `تعذر بدء الالتقاط: ${String(err)}`
}
