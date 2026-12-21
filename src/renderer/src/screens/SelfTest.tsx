import { useEffect, useRef, useState } from 'react'
import { ALL_FORMATS, Input, UrlSource, VideoSampleSink } from 'mediabunny'
import type { AspectRatio, Project } from '@shared/types'
import { generateAutoZooms } from '@/engine/autoZoom'
import { exportProject } from '@/engine/exporter'
import { mediaUrl } from '@/lib/media'
import { startRecording, subscribeFlow } from '@/lib/recordingFlow'

/**
 * End-to-end self-test (`npm run selftest`). Runs the real pipeline — MediaRecorder with 2 s
 * autosave chunks → main-process files → remux → project → auto-zoom → WebCodecs export —
 * with a synthetic screen (canvas) and a synthetic microphone (oscillator) so it needs no
 * screen permission. Clicks are injected into the real input tracker.
 */
export function SelfTest(): React.JSX.Element {
  const [log, setLog] = useState<string[]>([])
  const ran = useRef(false)

  useEffect(() => {
    if (ran.current) return
    ran.current = true
    const lines: string[] = []
    const say = (s: string): void => {
      lines.push(s)
      setLog([...lines])
      console.log('[selftest]', s)
    }
    void run(say)
      .then(async (ok) => {
        // Visual check of the real screens.
        for (const route of ['home', `editor/${encodeURIComponent(lastSession!)}`]) {
          window.location.hash = `/${route}`
          await sleep(2500)
          say(`screenshot → ${await window.recast.debug.capture(`ui-${route.split('/')[0]}.png`)}`)
        }
        return ok
      })
      .then((ok) => window.recast.debug.selftestDone({ ok, log: lines }))
      .catch((err) => {
        say(`ERROR ${err instanceof Error ? err.stack : String(err)}`)
        void window.recast.debug.selftestDone({ ok: false, log: lines })
      })
  }, [])

  return (
    <pre dir="ltr" className="h-full overflow-auto p-4 text-xs text-ink-200">
      {log.join('\n')}
    </pre>
  )
}

const RECORD_SECONDS = 8
let lastSession: string | null = null

function syntheticScreen(): { stream: MediaStream; stop: () => void } {
  const c = document.createElement('canvas')
  c.width = 1920
  c.height = 1080
  const ctx = c.getContext('2d')!
  const t0 = performance.now()
  const draw = (): void => {
    const t = (performance.now() - t0) / 1000
    ctx.fillStyle = '#f4f4f4'
    ctx.fillRect(0, 0, 1920, 1080)
    ctx.fillStyle = '#222'
    ctx.font = '28px sans-serif'
    for (let i = 0; i < 24; i++) ctx.fillText(`Line ${i + 1}: small UI text must stay sharp after zoom — ${t.toFixed(2)}s`, 60, 70 + i * 40)
    ctx.fillStyle = '#e8610a'
    ctx.fillRect(200 + Math.sin(t) * 600 + 600, 500, 160, 160)
  }
  draw()
  const timer = setInterval(draw, 1000 / 60)
  const stream = c.captureStream(60)
  return { stream, stop: () => clearInterval(timer) }
}

/** A fake webcam: a figure on a plain wall. */
function syntheticCamera(): { stream: MediaStream; stop: () => void } {
  const c = document.createElement('canvas')
  c.width = 1280
  c.height = 720
  const ctx = c.getContext('2d')!
  const draw = (): void => {
    const t = performance.now() / 1000
    ctx.fillStyle = '#6b8fa3'
    ctx.fillRect(0, 0, 1280, 720)
    ctx.fillStyle = '#c98f6b'
    ctx.beginPath()
    ctx.arc(640 + Math.sin(t) * 40, 280, 110, 0, Math.PI * 2)
    ctx.fill()
    ctx.fillStyle = '#2b2b3a'
    ctx.beginPath()
    ctx.ellipse(640 + Math.sin(t) * 40, 720, 260, 300, 0, Math.PI, 0)
    ctx.fill()
  }
  draw()
  const timer = setInterval(draw, 1000 / 30)
  return { stream: c.captureStream(30), stop: () => clearInterval(timer) }
}

function syntheticMic(): { stream: MediaStream; stop: () => void } {
  const ac = new AudioContext({ sampleRate: 48000 })
  const osc = ac.createOscillator()
  osc.frequency.value = 440
  const dest = ac.createMediaStreamDestination()
  osc.connect(dest)
  osc.start()
  return { stream: dest.stream, stop: () => void ac.close() }
}

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))

async function run(say: (s: string) => void): Promise<boolean> {
  let ok = true
  const check = (cond: boolean, msg: string): void => {
    say(`${cond ? 'ok  ' : 'FAIL'} ${msg}`)
    if (!cond) ok = false
  }

  const displays = await window.recast.displays()
  const scr = syntheticScreen()
  const mic = syntheticMic()
  const cam = syntheticCamera()
  let sessionId: string | null = null
  const off = subscribeFlow((s) => {
    if (s.finishedSessionId) sessionId = s.finishedSessionId
    if (s.error) say(`flow error: ${s.error}`)
  })

  let startedAt = 0
  const flow = startRecording(
    {
      sourceId: 'synthetic',
      displayId: displays[0].id,
      micDeviceId: 'synthetic',
      cameraDeviceId: 'synthetic',
      cameraShape: 'circle',
      cameraBackground: 'preset',
      cameraPreset: 'tech',
      fps: 60,
      styleId: 'expert-journey'
    },
    {
      streams: async () => ({ screen: scr.stream, mic: mic.stream, camera: cam.stream }),
      onStarted: () => (startedAt = performance.now()),
      navigate: false
    }
  )
  while (!startedAt) await sleep(50)
  say('recording started')
  const at = async (sec: number): Promise<void> => {
    const wait = startedAt + sec * 1000 - performance.now()
    if (wait > 0) await sleep(wait)
  }
  await at(1.0)
  await window.recast.debug.inject({ kind: 'click', x: 0.2, y: 0.25 })
  await at(1.6)
  await window.recast.debug.inject({ kind: 'click', x: 0.25, y: 0.3 })
  await at(6.0)
  await window.recast.debug.inject({ kind: 'click', x: 0.75, y: 0.7 })
  await at(6.4)
  for (let i = 0; i < 6; i++) {
    await window.recast.debug.inject({ kind: 'type' })
    await sleep(120)
  }
  await at(RECORD_SECONDS)
  await window.recast.rec.stop()
  await flow
  off()
  scr.stop()
  mic.stop()
  cam.stop()

  lastSession = sessionId
  check(!!sessionId, `session finalized (${sessionId})`)
  if (!sessionId) return false

  const { project, mouse } = await window.recast.sessions.load(sessionId)
  say(`project: ${JSON.stringify({ duration: project.duration, videoSize: project.videoSize, media: project.media })}`)
  check(Math.abs(project.duration - RECORD_SECONDS) < 1, `duration ≈ ${RECORD_SECONDS}s (got ${project.duration.toFixed(2)})`)
  check(project.videoSize.width === 1920 && project.videoSize.height === 1080, 'full resolution kept (1920×1080)')
  check(project.media.screen.endsWith('.mp4') || project.media.screen.endsWith('.webm'), `screen remuxed → ${project.media.screen}`)
  check(project.media.mic !== null, 'mic recorded as separate file')
  // ≥ 3: the global hook also records any real click made on the machine during the test
  check(mouse.clicks.length >= 3, `injected clicks in mouse.json (got ${mouse.clicks.length})`)
  check(mouse.moves.length > 0, `cursor samples recorded (${mouse.moves.length})`)
  check(mouse.keys.filter((k) => k.kind === 'type').length === 6, 'typing events recorded without key content')
  check(!!project.camera && project.camera.file.length > 0, `camera recorded as separate file (${project.camera?.file})`)
  check((project.camera?.keyframes.length ?? 0) >= 1, 'camera layout keyframes present')
  check(Math.abs(project.camera?.offset ?? 9) < 0.5, `camera offset small (${project.camera?.offset.toFixed(3)}s)`)
  check(project.camera?.background === 'preset' && project.camera?.presetId === 'tech', 'background chosen before recording is kept')

  // background isolation engine loads and runs on a frame
  try {
    const { loadSegmenter, PersonMask } = await import('@/engine/segmenter')
    const seg = await loadSegmenter()
    const pm = new PersonMask(seg)
    const probe = syntheticCamera()
    const v = document.createElement('video')
    v.muted = true
    v.srcObject = probe.stream
    await v.play()
    await sleep(200)
    const m = pm.update(v, v.videoWidth, v.videoHeight, 0.5, 0.35, false)
    probe.stop()
    check(m.canvas.width > 0 && m.canvas.height > 0, `segmentation mask produced (${m.canvas.width}x${m.canvas.height}, coverage ${pm.coverage().toFixed(2)})`)
  } catch (err) {
    check(false, `segmentation engine: ${String(err)}`)
  }

  const zooms = generateAutoZooms(mouse, project.duration)
  say(`auto zooms: ${JSON.stringify(zooms.map((z) => [z.start, z.end, z.scale]))}`)
  check(zooms.length >= 2, `auto zooms generated from clicks/typing (${zooms.length})`)

  for (const aspect of ['16:9', '9:16'] as AspectRatio[]) {
    const p: Project = {
      ...project,
      zooms,
      aspect,
      export: { resolution: 1080, fps: 30 },
      camera: project.camera
        ? {
            ...project.camera,
            background: aspect === '16:9' ? 'preset' : 'blur',
            keyframes: project.camera.keyframes.map((k) => ({ ...k, shape: aspect === '16:9' ? 'circle' : 'portrait' }))
          }
        : null
    }
    const out = (await window.recast.exporter.selftestPath(sessionId)).replace('export.mp4', `export-${aspect.replace(':', 'x')}.mp4`)
    const file = out.split(/[\\/]/).pop()!
    const t = performance.now()
    const res = await exportProject(p, mouse, out, () => undefined)
    say(`export ${aspect}: ${res.width}x${res.height} audio=${res.audioCodec} in ${((performance.now() - t) / 1000).toFixed(1)}s ${res.warnings.join(' ')}`)

    const input = new Input({ formats: ALL_FORMATS, source: new UrlSource(mediaUrl(sessionId, file)) })
    const vt = await input.getPrimaryVideoTrack()
    const atk = await input.getPrimaryAudioTrack()
    const dur = await input.computeDuration()
    check(!!vt && (await vt.getCodec()) === 'avc', `${aspect}: H.264 video track`)
    check(!!vt && (await vt.getDisplayWidth()) === res.width && (await vt.getDisplayHeight()) === res.height, `${aspect}: size ${res.width}x${res.height}`)
    check(!!atk && (await atk.getCodec()) === 'aac', `${aspect}: AAC audio track (${atk ? await atk.getCodec() : 'none'})`)
    check(Math.abs(dur - project.duration) < 0.5, `${aspect}: duration ${dur.toFixed(2)}s`)
    if (vt) {
      const sample = await new VideoSampleSink(vt).getSample(2)
      check(!!sample, `${aspect}: frame decodes at t=2s`)
      if (sample) {
        // Save a snapshot for visual inspection.
        const c = new OffscreenCanvas(sample.displayWidth, sample.displayHeight)
        sample.draw(c.getContext('2d')!, 0, 0)
        const png = new Uint8Array(await (await c.convertToBlob({ type: 'image/png' })).arrayBuffer())
        const id = await window.recast.exporter.open(out.replace('.mp4', '-t2.png'))
        await window.recast.exporter.write(id, 0, png)
        await window.recast.exporter.close(id)
        sample.close()
      }
    }
    input.dispose()
  }
  return ok
}
