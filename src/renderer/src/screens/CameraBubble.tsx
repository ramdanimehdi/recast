import { useEffect, useRef, useState } from 'react'
import { CAMERA_SHAPES } from '@shared/camera'
import type { BubbleState, CameraShape } from '@shared/types'
import { getStyle } from '@shared/styles'
import { CameraScratch, drawIsolatedFill, maskRegion } from '@/engine/cameraLayer'
import { loadSegmenter, PersonMask } from '@/engine/segmenter'
import { cameraRecorder, getCameraStream, type TrackRecorder } from '@/lib/recorder'

const SHAPE_ORDER: CameraShape[] = ['circle', 'square', 'portrait', 'cutout']

function ShapeIcon({ shape }: { shape: CameraShape }): React.JSX.Element {
  const r = shape === 'circle' ? 9 : shape === 'square' ? 3 : 2
  const w = shape === 'portrait' || shape === 'cutout' ? 12 : 16
  return (
    <svg viewBox="0 0 20 20" className="size-4">
      {shape === 'cutout' ? (
        <path d="M10 3.5a3 3 0 1 1 0 6 3 3 0 0 1 0-6Zm-6 13c.6-3.2 3-5 6-5s5.4 1.8 6 5" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
      ) : (
        <rect x={(20 - w) / 2} y={2} width={w} height={16} rx={r} fill="none" stroke="currentColor" strokeWidth="1.8" />
      )}
    </svg>
  )
}

/**
 * The floating camera bubble shown over the screen while recording (its own window, kept out
 * of the screen capture). It previews the camera and records it to a separate file.
 */
export function CameraBubble(): React.JSX.Element {
  const [state, setState] = useState<BubbleState | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [noFrames, setNoFrames] = useState(false)
  const videoRef = useRef<HTMLVideoElement>(null)
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const [maskReady, setMaskReady] = useState(false)
  const streamRef = useRef<MediaStream | null>(null)
  const recRef = useRef<TrackRecorder | null>(null)
  const resizeRef = useRef<{ y0: number; h0: number; raf: number } | null>(null)
  const dragRef = useRef<{ dx: number; dy: number; raf: number } | null>(null)

  useEffect(() => {
    document.body.classList.add('control-window')
    return window.recast.bubble.onState(setState)
  }, [])

  // open the camera once we know which one
  useEffect(() => {
    if (!state || streamRef.current) return
    getCameraStream(state.deviceId)
      .then((s) => {
        streamRef.current = s
        if (videoRef.current) videoRef.current.srcObject = s
        // A camera without macOS permission opens but sends no picture: say so instead of a black bubble.
        setTimeout(() => {
          const v = videoRef.current
          if (v && (v.readyState < 2 || v.videoWidth === 0)) setNoFrames(true)
        }, 3000)
      })
      .catch((err) => setError(String(err)))
  }, [state])

  // recorder commands
  useEffect(() => {
    return window.recast.rec.onCommand(async (cmd) => {
      const s = streamRef.current
      if (cmd === 'go' && s && !recRef.current) {
        const r = cameraRecorder(s)
        recRef.current = r
        r.start(() => void window.recast.rec.trackStarted('camera'))
      } else if (cmd === 'pause') recRef.current?.pause()
      else if (cmd === 'resume') recRef.current?.resume()
      else if (cmd === 'stop') {
        try {
          await recRef.current?.stop()
        } finally {
          await window.recast.rec.cameraFinished()
        }
      } else if (cmd === 'cancel') {
        s?.getTracks().forEach((t) => t.stop())
        await window.recast.rec.cameraFinished()
      }
    })
  }, [])

  // Live isolation: what the coach sees in the bubble is what the video will show.
  const isolate = !!state && (state.background !== 'original' || state.shape === 'cutout')
  useEffect(() => {
    if (!state || !isolate) return
    let stop = false
    let handle = 0
    const scratch = new CameraScratch()
    const style = getStyle(state.styleId)
    void loadSegmenter()
      .then((seg) => {
        if (stop) return
        const pm = new PersonMask(seg, { refineWidth: 384 })
        setMaskReady(true)
        const tick = (): void => {
          const v = videoRef.current
          const c = canvasRef.current
          if (stop || !v || !c) return
          if (v.readyState >= 2 && v.videoWidth) {
            const dpr = Math.min(2, window.devicePixelRatio || 1)
            const W = Math.round(window.innerWidth * dpr)
            const H = Math.round(window.innerHeight * dpr)
            if (c.width !== W || c.height !== H) {
              c.width = W
              c.height = H
            }
            const ctx = c.getContext('2d')!
            ctx.clearRect(0, 0, W, H)
            const mask = pm.update(v, v.videoWidth, v.videoHeight, 0.5, 0.2, true, maskRegion(v.videoWidth, v.videoHeight))
            drawIsolatedFill(
              ctx,
              { x: 0, y: 0, w: W, h: H },
              style,
              { background: state.background === 'original' ? 'brand' : state.background, presetId: state.presetId, mirror: state.mirror, softness: 0.2 },
              { source: v, width: v.videoWidth, height: v.videoHeight },
              mask,
              scratch,
              state.shape !== 'cutout'
            )
          }
          handle = v.requestVideoFrameCallback(tick)
        }
        const v = videoRef.current
        if (v) handle = v.requestVideoFrameCallback(tick)
      })
      .catch((err) => console.error('[recast] live isolation unavailable', err))
    return () => {
      stop = true
      videoRef.current?.cancelVideoFrameCallback(handle)
      setMaskReady(false)
    }
  }, [state, isolate])

  const resizeBy = (factor: number): void => {
    void window.recast.bubble.resize(window.innerHeight * factor)
  }

  if (!state) return <div />
  const shape = CAMERA_SHAPES[state.shape]
  const radius = state.shape === 'circle' ? '50%' : `${shape.radius * 100}%`

  return (
    <div
      className="group relative h-screen w-screen select-none"
      onWheel={(e) => resizeBy(e.deltaY < 0 ? 1.08 : 1 / 1.08)}
    >
      <div
        className={`absolute inset-0 cursor-grab overflow-hidden active:cursor-grabbing ${
          state.shape === 'cutout' && maskReady ? '' : 'bg-ink-900 shadow-2xl'
        }`}
        onPointerDown={(e) => {
          e.currentTarget.setPointerCapture(e.pointerId)
          // offset between the pointer and the window's top-left corner, in screen points
          dragRef.current = { dx: e.screenX - window.screenX, dy: e.screenY - window.screenY, raf: 0 }
        }}
        onPointerMove={(e) => {
          const d = dragRef.current
          if (!d || d.raf) return
          const x = e.screenX - d.dx
          const y = e.screenY - d.dy
          d.raf = requestAnimationFrame(() => {
            d.raf = 0
            void window.recast.bubble.moveTo(x, y)
          })
        }}
        onPointerUp={() => (dragRef.current = null)}
        style={{
          borderRadius: radius,
          border: state.shape === 'cutout' ? '2px dashed rgba(232,97,10,.8)' : '3px solid rgba(255,255,255,.85)'
        }}
      >
        <video
          ref={videoRef}
          autoPlay
          muted
          playsInline
          onPlaying={() => setNoFrames(false)}
          className="h-full w-full object-cover"
          style={{ transform: state.mirror ? 'scaleX(-1)' : undefined, opacity: isolate && maskReady ? 0 : 1 }}
        />
        {isolate && <canvas ref={canvasRef} className="pointer-events-none absolute inset-0 h-full w-full" />}
        {(error || noFrames) && (
          <div className="absolute inset-0 grid place-items-center bg-ink-900/90 p-3 text-center text-[11px] leading-snug text-gold-500">
            لا تصل صورة الكاميرا. اسمح لـ Recast باستخدام الكاميرا من إعدادات النظام ← الخصوصية والأمان ← الكاميرا.
          </div>
        )}
      </div>

      {/* hover toolbar */}
      <div className="absolute inset-x-0 top-1 flex justify-center opacity-0 transition group-hover:opacity-100">
        <div className="flex items-center gap-0.5 rounded-full bg-ink-950/90 p-1 text-white shadow-lg">
          {SHAPE_ORDER.map((s) => (
            <button
              key={s}
              title={CAMERA_SHAPES[s].label}
              onClick={() => void window.recast.bubble.setShape(s)}
              className={`grid size-7 place-items-center rounded-full ${state.shape === s ? 'bg-ember-500' : 'hover:bg-white/15'}`}
            >
              <ShapeIcon shape={s} />
            </button>
          ))}
          <span className="mx-0.5 h-4 w-px bg-white/20" />
          <button title="تصغير" onClick={() => resizeBy(1 / 1.15)} className="grid size-7 place-items-center rounded-full text-lg leading-none hover:bg-white/15">
            −
          </button>
          <button title="تكبير" onClick={() => resizeBy(1.15)} className="grid size-7 place-items-center rounded-full text-lg leading-none hover:bg-white/15">
            +
          </button>
        </div>
      </div>

      {/* resize grip */}
      <div
        title="اسحب لتغيير الحجم"
        className="absolute bottom-0 right-0 size-6 cursor-nwse-resize opacity-0 transition group-hover:opacity-100"
        onPointerDown={(e) => {
          e.currentTarget.setPointerCapture(e.pointerId)
          resizeRef.current = { y0: e.screenY, h0: window.innerHeight, raf: 0 }
        }}
        onPointerMove={(e) => {
          const r = resizeRef.current
          if (!r || r.raf) return
          const screenY = e.screenY
          r.raf = requestAnimationFrame(() => {
            r.raf = 0
            void window.recast.bubble.resize(r.h0 + (screenY - r.y0) * 2)
          })
        }}
        onPointerUp={() => (resizeRef.current = null)}
      >
        <svg viewBox="0 0 24 24" className="size-6 text-white drop-shadow">
          <path d="M20 10v10H10M20 15l-5 5" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" />
        </svg>
      </div>
    </div>
  )
}
