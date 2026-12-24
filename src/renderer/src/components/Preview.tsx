import { useEffect, useMemo, useRef, useState } from 'react'
import { CAMERA_SHAPES } from '@shared/camera'
import { blursAt, regionRect } from '@/engine/blur'
import { buildFocusTrack, viewportAt, type FocusTrack } from '@/engine/camera'
import { computeLayout, drawComposite, frameAspectFor, outputSize } from '@/engine/compositor'
import {
  activeKeyframeIndex,
  CameraScratch,
  cameraRect,
  cameraStateAt,
  drawCameraLayer,
  maskRegion,
  needsMask
} from '@/engine/cameraLayer'
import { loadSegmenter, PersonMask, type MaskFrame } from '@/engine/segmenter'
import { useEditor } from '@/lib/editorStore'
import { mediaUrl } from '@/lib/media'
import { activeCuts, EditTimeline } from '@/engine/silence'
import { boxPadding, captionsAt, drawCaptions, ensureCaptionFonts, layoutCaption } from '@/engine/captions'
import { updateBlur } from '@/lib/blurActions'
import { updateCaption } from '@/lib/captionActions'
import { DUCK_LEVEL } from '@/engine/audioMix'
import { Program } from '@/engine/program'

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
  const sysRef = useRef<HTMLAudioElement>(null)
  const musicRef = useRef<HTMLAudioElement>(null)
  const duckRef = useRef(1)
  const camRef = useRef<HTMLVideoElement>(null)
  const maskRef = useRef<PersonMask | null>(null)
  const lastMaskFrame = useRef<{ t: number; mask: MaskFrame | null }>({ t: -1, mask: null })
  const maskFailed = useRef(false)
  const scratch = useMemo(() => new CameraScratch(), [])
  const [bgImage, setBgImage] = useState<HTMLImageElement | null>(null)
  const [segReady, setSegReady] = useState(false)
  const [box, setBox] = useState({ w: 0, h: 0 })
  const cam = project.camera ?? null
  const micOffset = project.media.micOffset ?? 0
  const camOffset = cam?.offset ?? 0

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

  const edit = useMemo(() => new EditTimeline(activeCuts(project), project.duration), [project])
  const editRef = useRef(edit)
  editRef.current = edit
  /** Playback started inside the chosen export range stops at its end. */
  const rangeStop = useRef<number | null>(null)
  const inCut = useEditor((s) => !s.playing && edit.hasCuts && !!edit.cutAt(s.time))

  // computer sound and music follow the screen video; the music plays in output time (after the
  // intro card) and ducks while the coach speaks, like the export
  const program = useMemo(() => new Program(project, false), [project])
  const programRef = useRef(program)
  programRef.current = program
  const syncExtras = (t: number, force: boolean): void => {
    const p = stateRef.current.project
    const mix = p.mix ?? { mic: 1, system: 1 }
    const a = audioRef.current
    if (a) a.volume = Math.min(1, Math.max(0, mix.mic))
    const s = sysRef.current
    if (s && s.readyState > 0) {
      s.volume = Math.min(1, Math.max(0, mix.system))
      const st = Math.max(0, t - (p.media.systemOffset ?? 0))
      if (force || Math.abs(s.currentTime - st) > 0.12) s.currentTime = st
    }
    const m = musicRef.current
    const music = p.music
    if (m && music && m.readyState > 0 && m.duration > 0) {
      let mt = programRef.current.outputOf(t)
      const over = mt >= m.duration
      if (music.loop) mt %= m.duration
      if (over && !music.loop) {
        if (!m.paused) m.pause()
      } else {
        if (force || Math.abs(m.currentTime - mt) > 0.15) m.currentTime = mt
        if (useEditor.getState().playing && m.paused) void m.play().catch(() => undefined)
      }
      let target = 1
      const lv = useEditor.getState().levels
      if (music.duck && lv) {
        const w = Math.floor((t - (p.media.micOffset ?? 0)) * 100)
        let loud = false
        for (let k = w - 35; k <= w; k++) if (lv[k] !== undefined && lv[k] > -38) loud = true
        target = loud ? DUCK_LEVEL : 1
      }
      duckRef.current += (target - duckRef.current) * (target < duckRef.current ? 0.35 : 0.05)
      m.volume = Math.min(1, Math.max(0, music.volume * duckRef.current))
    }
  }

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
      blurs: p.blurs,
      t
    })
    const c = p.camera
    const cv = camRef.current
    if (c && c.enabled && cv && cv.readyState >= 2 && cv.videoWidth) {
      const st = cameraStateAt(c.keyframes, t)
      let mask: MaskFrame | null = null
      if (needsMask(c, st) && maskRef.current) {
        // segment only when the camera shows a new frame
        if (lastMaskFrame.current.t !== cv.currentTime || !lastMaskFrame.current.mask) {
          try {
            mask = maskRef.current.update(cv, cv.videoWidth, cv.videoHeight, c.sensitivity, c.softness, true, maskRegion(cv.videoWidth, cv.videoHeight))
          } catch (err) {
            // never let isolation take the editor down: show the camera as it is
            if (!maskFailed.current) console.error('[recast] preview isolation failed', err)
            maskFailed.current = true
            mask = null
          }
          lastMaskFrame.current = { t: cv.currentTime, mask }
        } else mask = lastMaskFrame.current.mask
      }
      drawCameraLayer(
        ctx,
        canvas.width,
        canvas.height,
        p.style,
        c,
        st,
        { source: cv, width: cv.videoWidth, height: cv.videoHeight },
        mask,
        bgImageRef.current,
        scratch
      )
    }
    // paused: captions in their final look; playing: with their animation, like the export
    drawCaptions(ctx, p.captions, canvas.width, canvas.height, t, !useEditor.getState().playing)
  }

  // captions use bundled fonts: wait for them, then redraw (and re-measure the drag handles)
  const [fontsReady, setFontsReady] = useState(0)
  useEffect(() => {
    let cancelled = false
    void ensureCaptionFonts(project.captions).then(() => {
      if (cancelled) return
      setFontsReady((n) => n + 1)
      if (!useEditor.getState().playing) draw()
    })
    return () => {
      cancelled = true
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [project.captions])

  const bgImageRef = useRef<HTMLImageElement | null>(null)
  bgImageRef.current = bgImage

  // load the segmenter when the camera needs background isolation
  const wantsMask = !!cam && cam.enabled && (cam.background !== 'original' || cam.keyframes.some((k) => k.shape === 'cutout'))
  useEffect(() => {
    if (!wantsMask || maskRef.current) return
    let cancelled = false
    loadSegmenter()
      .then((seg) => {
        if (cancelled) return
        maskRef.current = new PersonMask(seg)
        lastMaskFrame.current = { t: -1, mask: null }
        setSegReady(true)
      })
      .catch((err) => console.error('[recast] segmentation failed to load', err))
    return () => {
      cancelled = true
    }
  }, [wantsMask])

  // background image for the camera
  useEffect(() => {
    if (!cam?.imageFile) return setBgImage(null)
    const img = new Image()
    img.onload = () => setBgImage(img)
    img.src = mediaUrl(project.id, cam.imageFile)
  }, [cam?.imageFile, project.id])

  useEffect(() => {
    lastMaskFrame.current = { t: -1, mask: null }
    if (!playing) draw()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [segReady, bgImage, cam?.sensitivity, cam?.softness])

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
    if (a && a.readyState > 0) a.currentTime = Math.max(0, t - micOffset)
    const cv = camRef.current
    if (cv && cv.readyState > 0) cv.currentTime = Math.max(0, t - camOffset)
    syncExtras(t, true)
    maskRef.current?.reset()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [seekNonce])

  // play / pause
  useEffect(() => {
    const v = videoRef.current
    const a = audioRef.current
    if (!v) return
    if (playing) {
      if (v.ended || v.currentTime >= project.duration - 0.05) v.currentTime = 0
      // starting inside a removed part: play from where the export continues
      const cut = editRef.current.cutAt(v.currentTime)
      if (cut) {
        if (cut.end >= project.duration - 0.05) v.currentTime = editRef.current.kept[0].start
        else v.currentTime = cut.end
      }
      const r = project.range
      rangeStop.current = r && v.currentTime >= r.start - 0.01 && v.currentTime < r.end - 0.05 ? r.end : null
      if (a) a.currentTime = Math.max(0, v.currentTime - micOffset)
      const cv = camRef.current
      if (cv) cv.currentTime = Math.max(0, v.currentTime - camOffset)
      syncExtras(v.currentTime, true)
      void v.play()
      void a?.play().catch(() => undefined)
      void cv?.play().catch(() => undefined)
      void sysRef.current?.play().catch(() => undefined)
    } else {
      v.pause()
      a?.pause()
      camRef.current?.pause()
      sysRef.current?.pause()
      musicRef.current?.pause()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [playing, project.duration])

  // render loop while playing
  useEffect(() => {
    if (!playing) return
    let raf = 0
    const tick = (): void => {
      const v = videoRef.current
      const a = audioRef.current
      if (v) {
        // jump over removed parts, like the exported video
        const cut = editRef.current.hasCuts ? editRef.current.cutAt(v.currentTime) : null
        if (cut && !v.seeking) {
          if (cut.end >= project.duration - 0.05) {
            v.pause()
            useEditor.getState().setPlaying(false)
          } else {
            v.currentTime = cut.end
            const at = Math.max(0, cut.end - micOffset)
            if (a) a.currentTime = at
            const cv0 = camRef.current
            if (cv0) cv0.currentTime = Math.max(0, cut.end - camOffset)
            syncExtras(cut.end, true)
          }
        }
        if (rangeStop.current !== null && v.currentTime >= rangeStop.current) {
          v.pause()
          useEditor.getState().setPlaying(false)
        }
        draw()
        useEditor.getState().setTimeFromPlayback(v.currentTime)
        const at = Math.max(0, v.currentTime - micOffset)
        if (a && !a.paused && Math.abs(a.currentTime - at) > 0.12) a.currentTime = at
        const cv = camRef.current
        const ct = Math.max(0, v.currentTime - camOffset)
        if (cv && Math.abs(cv.currentTime - ct) > 0.15) cv.currentTime = ct
        syncExtras(v.currentTime, false)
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
      blurs: project.blurs,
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
      {inCut && (
        <div className="pointer-events-none absolute top-3 rounded-full bg-red-500/90 px-4 py-1.5 text-sm font-medium text-white">
          ✂ هذا الجزء محذوف من الفيديو المصدَّر
        </div>
      )}
      {pickCenter && (
        <div className="pointer-events-none absolute top-3 rounded-full bg-ember-500 px-4 py-1.5 text-sm font-medium text-white">
          انقر على المكان الذي تريد التكبير نحوه
        </div>
      )}
      <video
        ref={videoRef}
        src={mediaUrl(project.id, project.media.screen)}
        crossOrigin="anonymous"
        preload="auto"
        muted
        playsInline
        className="hidden"
        onLoadedData={draw}
        onSeeked={draw}
        onEnded={() => useEditor.getState().setPlaying(false)}
      />
      {project.media.mic && <audio ref={audioRef} src={mediaUrl(project.id, project.media.mic)} crossOrigin="anonymous" preload="auto" />}
      {project.media.system && <audio ref={sysRef} src={mediaUrl(project.id, project.media.system)} preload="auto" />}
      {project.music && <audio ref={musicRef} src={mediaUrl(project.id, project.music.file)} preload="auto" />}
      {cam && (
        <video
          ref={camRef}
          src={mediaUrl(project.id, cam.file)}
          crossOrigin="anonymous"
          preload="auto"
          muted
          playsInline
          className="hidden"
          onLoadedData={draw}
          onSeeked={() => !useEditor.getState().playing && draw()}
        />
      )}
      {!playing && !pickCenter && box.w > 0 && <BlurHandles box={box} focus={focus} />}
      {cam?.enabled && !playing && !pickCenter && box.w > 0 && <CameraHandle box={box} />}
      {!playing && !pickCenter && box.w > 0 && <CaptionHandles box={box} fontsReady={fontsReady} />}
    </div>
  )
}

/**
 * Drag the camera on the preview to move it, drag its corner to resize. Edits the camera
 * position that is in effect at the playhead (each move recorded during the take is kept).
 */
function CameraHandle({ box }: { box: { w: number; h: number } }): React.JSX.Element | null {
  const project = useEditor((s) => s.project)!
  const time = useEditor((s) => s.time)
  const drag = useRef<{ kind: 'move' | 'size'; x0: number; y0: number; kx: number; ky: number; size: number; idx: number } | null>(null)
  const cam = project.camera
  if (!cam) return null
  const st = cameraStateAt(cam.keyframes, time)
  const r = cameraRect(st, box.w, box.h)
  const minSide = Math.min(box.w, box.h)

  const begin = (e: React.PointerEvent, kind: 'move' | 'size'): void => {
    e.stopPropagation()
    e.currentTarget.setPointerCapture(e.pointerId)
    const idx = activeKeyframeIndex(cam.keyframes, time)
    const k = cam.keyframes[idx]
    useEditor.getState().update(() => undefined) // one undo step per drag
    drag.current = { kind, x0: e.clientX, y0: e.clientY, kx: k.x, ky: k.y, size: k.size, idx }
  }
  const move = (e: React.PointerEvent): void => {
    const d = drag.current
    if (!d) return
    const dx = e.clientX - d.x0
    const dy = e.clientY - d.y0
    useEditor.getState().update(
      (p) => {
        const k = p.camera?.keyframes[d.idx]
        if (!k) return
        if (d.kind === 'move') {
          k.x = Math.round(Math.min(1, Math.max(0, d.kx + dx / box.w)) * 1000) / 1000
          k.y = Math.round(Math.min(1, Math.max(0, d.ky + dy / box.h)) * 1000) / 1000
        } else {
          k.size = Math.round(Math.min(1, Math.max(0.08, d.size + (dy * 2) / minSide)) * 1000) / 1000
        }
      },
      { history: false }
    )
  }
  const end = (): void => {
    drag.current = null
  }
  const radius = st.shape === 'circle' ? '50%' : `${CAMERA_SHAPES[st.shape].radius * 100}%`

  return (
    <div
      className="pointer-events-none absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2"
      style={{ width: box.w, height: box.h }}
    >
      <div
        className="group pointer-events-auto absolute cursor-move"
        style={{ left: r.x, top: r.y, width: r.w, height: r.h, borderRadius: radius }}
        onPointerDown={(e) => begin(e, 'move')}
        onPointerMove={move}
        onPointerUp={end}
        title="اسحب لتحريك الكاميرا"
      >
        <div className="absolute inset-0 rounded-[inherit] ring-2 ring-ember-500/0 transition group-hover:ring-ember-500/90" />
        <div
          className="absolute -bottom-1.5 -right-1.5 size-4 cursor-nwse-resize rounded-full border-2 border-white bg-ember-500 opacity-0 shadow transition group-hover:opacity-100"
          onPointerDown={(e) => begin(e, 'size')}
          onPointerMove={move}
          onPointerUp={end}
          title="اسحب لتغيير الحجم"
        />
      </div>
    </div>
  )
}

type Corner = 'tl' | 'tr' | 'bl' | 'br'
const CORNERS: { k: Corner; cls: string }[] = [
  { k: 'tl', cls: 'left-0 top-0 cursor-nwse-resize' },
  { k: 'tr', cls: 'right-0 top-0 cursor-nesw-resize' },
  { k: 'bl', cls: 'left-0 bottom-0 cursor-nesw-resize' },
  { k: 'br', cls: 'right-0 bottom-0 cursor-nwse-resize' }
]

/** Hidden areas at the playhead: drag to move, drag a corner to resize. They stay on the screen's own coordinates. */
function BlurHandles({ box, focus }: { box: { w: number; h: number }; focus: FocusTrack }): React.JSX.Element | null {
  const project = useEditor((s) => s.project)!
  const time = useEditor((s) => s.time)
  const selectedId = useEditor((s) => s.selectedBlurId)
  const drag = useRef<{ id: string; corner: Corner | null; x0: number; y0: number; x: number; y: number; w: number; h: number } | null>(null)
  const visible = blursAt(project.blurs, time)
  if (!visible.length) return null
  const { width: srcW, height: srcH } = project.videoSize
  const f = computeLayout(box.w, box.h, project.aspect, project.style, srcW, srcH).frame
  const v = viewportAt(focus, project.zooms, time, srcW, srcH, frameAspectFor(project))

  const begin = (e: React.PointerEvent, id: string, corner: Corner | null): void => {
    e.stopPropagation()
    e.currentTarget.setPointerCapture(e.pointerId)
    const b = project.blurs!.find((x) => x.id === id)!
    useEditor.getState().selectBlur(id)
    useEditor.getState().update(() => undefined) // one undo step per drag
    drag.current = { id, corner, x0: e.clientX, y0: e.clientY, x: b.x, y: b.y, w: b.w, h: b.h }
  }
  const move = (e: React.PointerEvent): void => {
    const d = drag.current
    if (!d) return
    // mouse pixels → fraction of the recorded screen
    const dx = (((e.clientX - d.x0) / f.w) * v.w) / srcW
    const dy = (((e.clientY - d.y0) / f.h) * v.h) / srcH
    const r4 = (n: number): number => Math.round(n * 10000) / 10000
    const MIN = 0.01
    updateBlur(
      d.id,
      (b) => {
        if (!d.corner) {
          b.x = r4(Math.min(1 - d.w, Math.max(0, d.x + dx)))
          b.y = r4(Math.min(1 - d.h, Math.max(0, d.y + dy)))
          return
        }
        let [x1, y1, x2, y2] = [d.x, d.y, d.x + d.w, d.y + d.h]
        if (d.corner === 'tl' || d.corner === 'bl') x1 = Math.max(0, Math.min(x2 - MIN, x1 + dx))
        else x2 = Math.min(1, Math.max(x1 + MIN, x2 + dx))
        if (d.corner === 'tl' || d.corner === 'tr') y1 = Math.max(0, Math.min(y2 - MIN, y1 + dy))
        else y2 = Math.min(1, Math.max(y1 + MIN, y2 + dy))
        b.x = r4(x1)
        b.y = r4(y1)
        b.w = r4(x2 - x1)
        b.h = r4(y2 - y1)
      },
      false
    )
  }
  const end = (): void => {
    drag.current = null
  }

  return (
    <div
      className="pointer-events-none absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2"
      style={{ width: box.w, height: box.h }}
    >
      <div className="absolute overflow-hidden" style={{ left: f.x, top: f.y, width: f.w, height: f.h }}>
        {visible.map((b) => {
          const r = regionRect(b, v, { x: 0, y: 0, w: f.w, h: f.h }, srcW, srcH)
          const sel = b.id === selectedId
          return (
            <div
              key={b.id}
              className={`pointer-events-auto absolute cursor-move ${
                sel ? 'ring-2 ring-inset ring-sky-400' : 'ring-1 ring-inset ring-white/40 hover:ring-white'
              }`}
              style={{ left: r.x, top: r.y, width: r.w, height: r.h }}
              onPointerDown={(e) => begin(e, b.id, null)}
              onPointerMove={move}
              onPointerUp={end}
              title="اسحب لتحريك التغبيش، واسحب زواياه لتغيير حجمه"
            >
              {sel &&
                CORNERS.map((c) => (
                  <div
                    key={c.k}
                    className={`absolute size-3 border border-white bg-sky-400 ${c.cls}`}
                    onPointerDown={(e) => begin(e, b.id, c.k)}
                    onPointerMove={move}
                    onPointerUp={end}
                  />
                ))}
            </div>
          )
        })}
      </div>
    </div>
  )
}

let measureCtx: OffscreenCanvasRenderingContext2D | null = null

/**
 * Captions on screen at the playhead: click to select, drag to move, drag the corner to change
 * the text size. Measured with the same layout code that draws them.
 */
function CaptionHandles({ box, fontsReady }: { box: { w: number; h: number }; fontsReady: number }): React.JSX.Element | null {
  const project = useEditor((s) => s.project)!
  const time = useEditor((s) => s.time)
  const selectedId = useEditor((s) => s.selectedCaptionId)
  const drag = useRef<{ id: string; kind: 'move' | 'size'; x0: number; y0: number; x: number; y: number; size: number } | null>(null)
  const visible = captionsAt(project.captions, time)
  if (!visible.length) return null
  measureCtx ??= new OffscreenCanvas(8, 8).getContext('2d')
  if (!measureCtx) return null
  void fontsReady

  const begin = (e: React.PointerEvent, id: string, kind: 'move' | 'size'): void => {
    e.stopPropagation()
    e.currentTarget.setPointerCapture(e.pointerId)
    const c = project.captions!.find((x) => x.id === id)!
    useEditor.getState().selectCaption(id)
    useEditor.getState().update(() => undefined) // one undo step per drag
    drag.current = { id, kind, x0: e.clientX, y0: e.clientY, x: c.x, y: c.y, size: c.style.size }
  }
  const move = (e: React.PointerEvent): void => {
    const d = drag.current
    if (!d) return
    const dx = e.clientX - d.x0
    const dy = e.clientY - d.y0
    updateCaption(
      d.id,
      (c) => {
        if (d.kind === 'move') {
          c.x = Math.round(Math.min(1, Math.max(0, d.x + dx / box.w)) * 1000) / 1000
          c.y = Math.round(Math.min(1, Math.max(0, d.y + dy / box.h)) * 1000) / 1000
        } else {
          const minSide = Math.min(box.w, box.h)
          c.style.size = Math.round(Math.min(0.25, Math.max(0.02, d.size + dy / minSide / 3)) * 1000) / 1000
        }
      },
      false
    )
  }
  const end = (): void => {
    drag.current = null
  }

  return (
    <div
      className="pointer-events-none absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2"
      style={{ width: box.w, height: box.h }}
    >
      {visible.map((c) => {
        const L = layoutCaption(measureCtx!, c, box.w, box.h)
        const pad = boxPadding(L.px)
        const sel = c.id === selectedId
        return (
          <div
            key={c.id}
            className={`group pointer-events-auto absolute cursor-move rounded-md ${
              sel ? 'ring-2 ring-ember-500' : 'ring-1 ring-white/0 hover:ring-white/60'
            }`}
            style={{
              left: L.bounds.x - pad.x,
              top: L.bounds.y - pad.y,
              width: L.bounds.w + pad.x * 2,
              height: L.bounds.h + pad.y * 2
            }}
            onPointerDown={(e) => begin(e, c.id, 'move')}
            onPointerMove={move}
            onPointerUp={end}
            title="اسحب لتحريك الكتابة"
          >
            <div
              className={`absolute -bottom-1.5 -left-1.5 size-4 cursor-nesw-resize rounded-full border-2 border-white bg-ember-500 shadow transition ${
                sel ? 'opacity-100' : 'opacity-0 group-hover:opacity-100'
              }`}
              onPointerDown={(e) => begin(e, c.id, 'size')}
              onPointerMove={move}
              onPointerUp={end}
              title="اسحب لتكبير الخط أو تصغيره"
            />
          </div>
        )
      })}
    </div>
  )
}
