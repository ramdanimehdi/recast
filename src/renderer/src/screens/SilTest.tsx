import { useEffect, useRef } from 'react'
import { exportProject } from '@/engine/exporter'
import { measureLevels } from '@/engine/levels'
import { activityTimes, DEFAULT_SILENCE, detectSilences, EditTimeline } from '@/engine/silence'
import { mediaUrl } from '@/lib/media'
import { CAPTION_TEMPLATES } from '@shared/captions'

/**
 * Dev tool (RECAST_SILTEST=<sessionId>): measures a real session's mic, finds the pauses and
 * exports with them removed (720p, to RECAST_SEGTEST_OUT). The session's project is not changed.
 */
export function SilTest({ sessionId }: { sessionId: string }): React.JSX.Element {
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
  return <div className="p-4 text-sm">siltest…</div>
}

async function run(sessionId: string, log: string[]): Promise<void> {
  const { project, mouse } = await window.recast.sessions.load(sessionId)
  if (!project.media.mic) throw new Error('session has no mic')
  let t0 = performance.now()
  const levels = await measureLevels(mediaUrl(sessionId, project.media.mic))
  log.push(`levels: ${levels.length} windows (${(levels.length / 100).toFixed(1)} s) in ${(performance.now() - t0).toFixed(0)} ms`)
  const settings = { ...DEFAULT_SILENCE, enabled: true }
  const r = detectSilences(levels, project.media.micOffset ?? 0, project.duration, settings, activityTimes(mouse))
  log.push(
    `noise ${r.noiseFloor.toFixed(1)} dB, voice ${r.voiceLevel.toFixed(1)} dB, threshold ${r.thresholdDb.toFixed(1)} dB${r.reason ? ' ' + r.reason : ''}`
  )
  for (const c of r.cuts) log.push(`cut ${c.start.toFixed(2)} → ${c.end.toFixed(2)} (${(c.end - c.start).toFixed(2)} s)`)
  const free = detectSilences(levels, project.media.micOffset ?? 0, project.duration, { ...settings, keepActivity: false })
  log.push(`without the click/typing guard: ${free.cuts.length} cuts, ${free.cuts.reduce((s, c) => s + c.end - c.start, 0).toFixed(1)} s`)
  log.push(`activity events: ${activityTimes(mouse).length}`)
  // RECAST_SILTEST_CUTS="5-10,20-25" forces cuts, to check the export path on its own
  const forced = await window.recast.debug.siltestCuts()
  if (forced) {
    r.cuts = forced.split(',').map((x, i) => {
      const [a, b] = x.split('-').map(Number)
      return { id: `f${i}`, start: a, end: b, source: 'silence' as const }
    })
    log.push(`forced cuts: ${forced}`)
  }
  const edit = new EditTimeline(r.cuts, project.duration)
  log.push(`duration ${project.duration.toFixed(2)} → ${edit.outDuration.toFixed(2)} s`)

  const p = structuredClone(project)
  p.cuts = r.cuts
  p.silence = settings
  p.export = { resolution: 720, fps: 30 }
  // RECAST_SILTEST_RANGE="5-15" exports only that part; RECAST_SILTEST_CAPTIONS=1 adds one caption
  // per template, 1.5 s each, from the start of the export
  const opts = await window.recast.debug.siltestOpts()
  if (opts.range) {
    const [a, b] = opts.range.split('-').map(Number)
    p.range = { start: a, end: b }
    log.push(`range ${a} → ${b}`)
  }
  if (opts.captions) {
    const from = p.range?.start ?? 0
    p.captions = CAPTION_TEMPLATES.map((tpl, i) => ({
      id: `c${i}`,
      start: from + i * 1.5,
      end: from + i * 1.5 + 1.5,
      text: tpl.sample,
      x: tpl.x,
      y: tpl.y,
      width: tpl.width,
      templateId: tpl.id,
      style: structuredClone(tpl.style)
    }))
    log.push(`captions: ${p.captions.length}`)
  }
  const out = await window.recast.debug.segtestOut()
  t0 = performance.now()
  const res = await exportProject(p, mouse, out, () => undefined, undefined, { onlyRange: !!p.range })
  log.push(`exported ${out} in ${((performance.now() - t0) / 1000).toFixed(1)} s, audio ${res.audioCodec}, warnings ${res.warnings.join('; ') || 'none'}`)
}
