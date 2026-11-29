import { useEffect, useRef } from 'react'
import { ALL_FORMATS, Input, UrlSource, VideoSampleSink } from 'mediabunny'
import { paintPreset } from '@/engine/backgrounds'
import { loadSegmenter, PersonMask } from '@/engine/segmenter'
import { mediaUrl } from '@/lib/media'

/**
 * Dev tool (RECAST_SEGTEST=<sessionId>): renders frames of a real camera clip with the previous
 * isolation pipeline (left) and the current one (right) on the studio background, into one PNG.
 */
export function SegTest({ sessionId }: { sessionId: string }): React.JSX.Element {
  const ran = useRef(false)
  useEffect(() => {
    if (ran.current) return
    ran.current = true
    const log: string[] = []
    void run(sessionId, log)
      .then(() => window.recast.debug.selftestDone({ ok: true, log }))
      .catch((err) => {
        log.push(`ERROR ${err instanceof Error ? err.stack : String(err)}`)
        void window.recast.debug.selftestDone({ ok: false, log })
      })
  }, [sessionId])
  return <div className="p-4 text-sm">segtest…</div>
}

const CELL_W = 420
const CELL_H = 560

async function run(sessionId: string, log: string[]): Promise<void> {
  const { project } = await window.recast.sessions.load(sessionId)
  if (!project.camera) throw new Error('session has no camera')
  const input = new Input({ formats: ALL_FORMATS, source: new UrlSource(mediaUrl(sessionId, project.camera.file)) })
  const track = (await input.getPrimaryVideoTrack())!
  const dur = await input.computeDuration()
  const sink = new VideoSampleSink(track)
  const before = new PersonMask(await loadSegmenter('fast'), { refine: false })
  const after = new PersonMask(await loadSegmenter('multiclass'), { refine: true })
  const times = [0.25, 0.5, 0.75].map((k) => k * dur)

  const canvas = new OffscreenCanvas(CELL_W * 2 + 30, (CELL_H + 10) * times.length)
  const ctx = canvas.getContext('2d')!
  ctx.fillStyle = '#111'
  ctx.fillRect(0, 0, canvas.width, canvas.height)

  for (let row = 0; row < times.length; row++) {
    // warm the temporal smoothing with the few frames before the sample
    let frame = null
    for await (const s of sink.samples(Math.max(0, times[row] - 0.3), times[row] + 0.001)) {
      frame?.close()
      frame = s
      const src = s.toCanvasImageSource()
      before.update(src, s.displayWidth, s.displayHeight, 0.5, 0.6, true)
      after.update(src, s.displayWidth, s.displayHeight, 0.5, 0.2, true)
    }
    if (!frame) continue
    const src = frame.toCanvasImageSource()
    const fw = frame.displayWidth
    const fh = frame.displayHeight
    const t0 = performance.now()
    const mAfter = after.update(src, fw, fh, 0.5, 0.2, true)
    const ms = performance.now() - t0
    const mBefore = before.update(src, fw, fh, 0.5, 0.6, true)
    log.push(`t=${times[row].toFixed(1)}s new pipeline ${ms.toFixed(1)} ms/frame`)

    // portrait crop of the frame, centred
    const cw = fh * (CELL_W / CELL_H)
    const cx = (fw - cw) / 2
    for (const [col, mask, blur] of [
      [0, mBefore, 0.35 * CELL_H * 0.012],
      [1, mAfter, Math.max(0.3, 0.2 * CELL_H * 0.004)]
    ] as const) {
      const x = col * (CELL_W + 30)
      const y = row * (CELL_H + 10)
      paintPreset(ctx, 'studio', { x, y, w: CELL_W, h: CELL_H })
      const person = new OffscreenCanvas(CELL_W, CELL_H)
      const p = person.getContext('2d')!
      p.drawImage(src, cx, 0, cw, fh, 0, 0, CELL_W, CELL_H)
      p.globalCompositeOperation = 'destination-in'
      p.filter = `blur(${blur}px)`
      const kx = mask.width / fw
      const ky = mask.height / fh
      p.drawImage(mask, cx * kx, 0, cw * kx, fh * ky, 0, 0, CELL_W, CELL_H)
      ctx.drawImage(person, x, y)
    }
    frame.close()
  }
  input.dispose()

  const png = new Uint8Array(await (await canvas.convertToBlob({ type: 'image/png' })).arrayBuffer())
  const out = await window.recast.debug.segtestOut()
  const id = await window.recast.exporter.open(out)
  await window.recast.exporter.write(id, 0, png)
  await window.recast.exporter.close(id)
  log.push(`saved ${out}`)
}
