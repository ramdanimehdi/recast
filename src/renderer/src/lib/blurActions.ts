import type { BlurRegion } from '@shared/types'
import { buildFocusTrack, viewportAt } from '@/engine/camera'
import { frameAspectFor } from '@/engine/compositor'
import { useEditor } from './editorStore'

export const MIN_BLUR_LEN = 0.2
const NEW_BLUR = 5
const round = (n: number, k = 1000): number => Math.round(n * k) / k

let counter = 0
const newId = (): string => `blur-${Date.now().toString(36)}-${(counter++).toString(36)}`

/** Adds a hidden area in the middle of what the preview shows, from the playhead on. */
export function addBlur(wholeVideo: boolean): void {
  const s = useEditor.getState()
  const p = s.project
  if (!p || !s.mouse) return
  s.setPlaying(false)
  const { width: W, height: H } = p.videoSize
  const fa = frameAspectFor(p)
  const v = viewportAt(buildFocusTrack(s.mouse, p.zooms, p.duration, W, H, fa), p.zooms, s.time, W, H, fa)
  const w = (v.w / W) * 0.3
  const h = (v.h / H) * 0.12
  const start = wholeVideo ? 0 : Math.max(0, Math.min(s.time, p.duration - 0.5))
  const region: BlurRegion = {
    id: newId(),
    start: round(start),
    end: round(wholeVideo ? p.duration : Math.min(p.duration, start + NEW_BLUR)),
    x: round((v.x + v.w / 2) / W - w / 2, 10000),
    y: round((v.y + v.h / 2) / H - h / 2, 10000),
    w: round(w, 10000),
    h: round(h, 10000),
    kind: 'blur',
    strength: 0.5
  }
  s.update((d) => {
    d.blurs = [...(d.blurs ?? []), region].sort((a, b) => a.start - b.start)
  })
  s.selectBlur(region.id)
}

export function updateBlur(id: string, fn: (b: BlurRegion) => void, history = true): void {
  useEditor.getState().update(
    (p) => {
      const b = p.blurs?.find((x) => x.id === id)
      if (b) fn(b)
    },
    { history }
  )
}

export function removeBlur(id: string): void {
  const s = useEditor.getState()
  s.update((p) => {
    p.blurs = (p.blurs ?? []).filter((b) => b.id !== id)
  })
  if (s.selectedBlurId === id) s.selectBlur(null)
}
