import { useEffect, useRef } from 'react'
import { ALL_FORMATS, Input, UrlSource, VideoSampleSink } from 'mediabunny'
import { getStyle } from '@shared/styles'
import { CameraScratch, drawIsolatedFill, maskRegion } from '@/engine/cameraLayer'
import { loadSegmenter, PersonMask, segProfile } from '@/engine/segmenter'
import { mediaUrl } from '@/lib/media'

/**
 * Dev tool (RECAST_SEGTEST=<sessionId>): renders frames of a real camera clip through the isolation
 * pipeline, on the studio background (left) and on flat green (right), into one PNG.
 * RECAST_SILTEST_RANGE="8.3,16.7" picks the times in seconds.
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
  const pm = new PersonMask(await loadSegmenter('multiclass'), { refine: true })
  const opts = await window.recast.debug.siltestOpts()
  const times = (opts.range ? opts.range.split(',').map(Number) : [0.25, 0.5, 0.75].map((k) => k * dur)).filter((t) => t < dur)

  const canvas = new OffscreenCanvas(CELL_W * 2 + 30, (CELL_H + 10) * times.length)
  const ctx = canvas.getContext('2d')!
  ctx.fillStyle = '#111'
  ctx.fillRect(0, 0, canvas.width, canvas.height)
  const scratch = new CameraScratch()
  const style = getStyle('expert-journey')

  for (let row = 0; row < times.length; row++) {
    // warm the temporal smoothing with the few frames before the sample
    pm.reset()
    let frame = null
    let ms = 0
    let n = 0
    for await (const s of sink.samples(Math.max(0, times[row] - 0.3), times[row] + 0.001)) {
      frame?.close()
      frame = s
      const t0 = performance.now()
      pm.update(s.toCanvasImageSource(), s.displayWidth, s.displayHeight, 0.5, 0.2, true, maskRegion(s.displayWidth, s.displayHeight))
      ms += performance.now() - t0
      n++
    }
    if (!frame) continue
    const src = frame.toCanvasImageSource()
    const fw = frame.displayWidth
    const fh = frame.displayHeight
    const mask = pm.update(src, fw, fh, 0.5, 0.2, false, maskRegion(fw, fh))
    log.push(`t=${times[row].toFixed(1)}s ${(ms / Math.max(1, n)).toFixed(1)} ms/frame, coverage ${pm.coverage().toFixed(2)}`)

    // left: on the studio background, as the coach sees it; right: on flat green, which shows any fringe
    const y = row * (CELL_H + 10)
    drawIsolatedFill(
      ctx,
      { x: 0, y, w: CELL_W, h: CELL_H },
      style,
      { background: 'preset', presetId: 'studio', mirror: false, softness: 0.2 },
      { source: src, width: fw, height: fh },
      mask,
      scratch
    )
    const x = CELL_W + 30
    ctx.fillStyle = '#19c37d'
    ctx.fillRect(x, y, CELL_W, CELL_H)
    drawIsolatedFill(
      ctx,
      { x, y, w: CELL_W, h: CELL_H },
      style,
      { background: 'preset', presetId: 'studio', mirror: false, softness: 0.2 },
      { source: src, width: fw, height: fh },
      mask,
      scratch,
      false
    )
    frame.close()
  }
  input.dispose()
  log.push(
    'stages ms/frame: ' +
      (['seg', 'read0', 'read1', 'draw', 'model', 'clean', 'coeff', 'guide', 'apply', 'put'] as const).map((k) => `${k} ${(segProfile[k] / Math.max(1, segProfile.n)).toFixed(1)}`).join(', ')
  )

  const png = new Uint8Array(await (await canvas.convertToBlob({ type: 'image/png' })).arrayBuffer())
  const out = await window.recast.debug.segtestOut()
  const id = await window.recast.exporter.open(out)
  await window.recast.exporter.write(id, 0, png)
  await window.recast.exporter.close(id)
  log.push(`saved ${out}`)
}
