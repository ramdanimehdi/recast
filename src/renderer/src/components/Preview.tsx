import { useEffect, useMemo, useRef, useState } from 'react'
import { buildFocusTrack, viewportAt } from '@/engine/camera'
import { computeLayout, drawComposite, frameAspectFor, outputSize } from '@/engine/compositor'
import { useEditor } from '@/lib/editorStore'
import { mediaUrl } from '@/lib/media'

/**
 * Live preview. Uses the exact same camera + compositor as the exporter, drawing the
 * full-resolution <video> frame, so what you see is what you export.
 */
export function Preview(): React.JSX.Element {
  const project = useEditor((s) => s.project)!
  const mouse = useEditor((s) => s.mouse)!
  const playing = useEditor((s) => s.playing)
  const seekNonce = useEditor((s) => s.seekNonce)
  const pickCenter = useEditor((s) => s.pickCenter)

  const wrapRef = useRef<HTMLDivElement>(null)
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const videoRef = useRef<HTMLVideoElement>(null)
  const audioRef = useRef<HTMLAudioElement>(null)
  const [box, setBox] = useState({ w: 0, h: 0 })

  const srcW = project.videoSize.width
  const srcH = project.videoSize.height
  const out = outputSize(project.aspect, 1080)
  const frameAspect = frameAspectFor(project)

  const focus = useMemo(
    () => buildFocusTrack(mouse, project.zooms, project.duration, srcW, srcH, frameAspect),
    [mouse, project.zooms, project.duration, srcW, srcH, frameAspect]
  )

  // fit the output aspect into the available area
  useEffect(() => {
    const el = wrapRef.current
    if (!el) return
    const ro = new ResizeObserver(() => {
      const r = el.getBoundingClientRect()
      const a = out.width / out.height
      let w = r.width
      let h = w / a
      if (h > r.height) {
        h = r.height
        w = h * a
      }
      setBox({ w: Math.floor(w), h: Math.floor(h) })
    })
    ro.observe(el)
    return () => ro.disconnect()
  }, [out.width, out.height])

  const stateRef = useRef({ project, mouse, focus, frameAspect })
  stateRef.current = { project, mouse, focus, frameAspect }

  const draw = (): void => {
    const canvas = canvasRef.current
    const video = videoRef.current
    if (!canvas || !video || canvas.width === 0) return
    const ctx = canvas.getContext('2d', { alpha: false })
    if (!ctx) return
    const { project: p, mouse: m, focus: f, frameAspect: fa } = stateRef.current
    const t = video.currentTime
    const layout = computeLayout(canvas.width, canvas.height, p.aspect, p.style, srcW, srcH)
    drawComposite(ctx, layout, p.style, {
      source: video.readyState >= 2 ? video : null,
      srcW,
      srcH,
      viewport: viewportAt(f, p.zooms, t, srcW, srcH, fa),
      clicks: m.clicks,
      t
    })
  }

  // canvas backing size = displayed size × device pixel ratio
  useEffect(() => {
    const c = canvasRef.current
    if (!c || !box.w) return
    const dpr = Math.min(window.devicePixelRatio || 1, 2)
    c.width = Math.round(box.w * dpr)
    c.height = Math.round(box.h * dpr)
    draw()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [box.w, box.h])

  // redraw when the edit changes while paused
  useEffect(() => {
    if (!playing) draw()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [project, focus, playing])

  // seeking from the timeline
  useEffect(() => {
    const v = videoRef.current
    const a = audioRef.current
    const t = useEditor.getState().time
    if (v && Math.abs(v.currentTime - t) > 0.001) v.currentTime = t
    if (a && a.readyState > 0) a.currentTime = t
  }, [seekNonce])

  // play / pause
  useEffect(() => {
    const v = videoRef.current
    const a = audioRef.current
    if (!v) return
    if (playing) {
      if (v.ended || v.currentTime >= project.duration - 0.05) v.currentTime = 0
      if (a) a.currentTime = v.currentTime
      void v.play()
      void a?.play().catch(() => undefined)
    } else {
      v.pause()
      a?.pause()
    }
  }, [playing, project.duration])

  // render loop while playing
  useEffect(() => {
    if (!playing) return
    let raf = 0
    const tick = (): void => {
      const v = videoRef.current
      const a = audioRef.current
      if (v) {
        draw()
        useEditor.getState().setTimeFromPlayback(v.currentTime)
        if (a && !a.paused && Math.abs(a.currentTime - v.currentTime) > 0.12) a.currentTime = v.currentTime
      }
      raf = requestAnimationFrame(tick)
    }
    raf = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(raf)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [playing])

  const onCanvasClick = (e: React.MouseEvent<HTMLCanvasElement>): void => {
    const s = useEditor.getState()
    if (!s.pickCenter || !s.selectedZoomId) return
    const c = e.currentTarget
    const r = c.getBoundingClientRect()
    const px = ((e.clientX - r.left) / r.width) * c.width
    const py = ((e.clientY - r.top) / r.height) * c.height
    const layout = computeLayout(c.width, c.height, project.aspect, project.style, srcW, srcH)
    const f = layout.frame
    if (px < f.x || py < f.y || px > f.x + f.w || py > f.y + f.h) return
    // Pick in the un-zoomed view so the click maps to where the user sees it.
    const v = viewportAt(focus, [], s.time, srcW, srcH, frameAspect)
    const x = (v.x + ((px - f.x) / f.w) * v.w) / srcW
    const y = (v.y + ((py - f.y) / f.h) * v.h) / srcH
    s.update((d) => {
      const z = d.zooms.find((zz) => zz.id === s.selectedZoomId)
      if (z) {
        z.center = { x: Math.round(x * 1000) / 1000, y: Math.round(y * 1000) / 1000 }
        z.source = 'manual'
      }
    })
    s.setPickCenter(false)
  }

  // While picking a centre, show the un-zoomed frame.
  useEffect(() => {
    if (!pickCenter) return
    const canvas = canvasRef.current
    const video = videoRef.current
    if (!canvas || !video) return
    const ctx = canvas.getContext('2d', { alpha: false })!
    const layout = computeLayout(canvas.width, canvas.height, project.aspect, project.style, srcW, srcH)
    drawComposite(ctx, layout, project.style, {
      source: video,
      srcW,
      srcH,
      viewport: viewportAt(focus, [], video.currentTime, srcW, srcH, frameAspect),
      clicks: [],
      t: video.currentTime
    })
  }, [pickCenter, project, focus, frameAspect, srcW, srcH])

  return (
    <div ref={wrapRef} className="relative flex h-full w-full items-center justify-center">
      <canvas
        ref={canvasRef}
        onClick={onCanvasClick}
        style={{ width: box.w, height: box.h }}
        className={`rounded-lg shadow-2xl ring-1 ring-white/5 ${pickCenter ? 'cursor-crosshair ring-2 ring-ember-500' : ''}`}
      />
      {pickCenter && (
        <div className="pointer-events-none absolute top-3 rounded-full bg-ember-500 px-4 py-1.5 text-sm font-medium text-white">
          انقر على المكان الذي تريد التكبير نحوه
        </div>
      )}
      <video
        ref={videoRef}
        src={mediaUrl(project.id, project.media.screen)}
        preload="auto"
        muted
        playsInline
        className="hidden"
        onLoadedData={draw}
        onSeeked={draw}
        onEnded={() => useEditor.getState().setPlaying(false)}
      />
      {project.media.mic && <audio ref={audioRef} src={mediaUrl(project.id, project.media.mic)} preload="auto" />}
    </div>
  )
}
