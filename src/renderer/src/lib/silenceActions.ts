import type { SilenceSettings } from '@shared/types'
import { measureLevels } from '@/engine/levels'
import { activityTimes, detectSilences, silenceSettings, type DetectResult } from '@/engine/silence'
import { useEditor } from './editorStore'
import { mediaUrl } from './media'

let measuring: Promise<Float32Array | null> | null = null

/** Measures the mic once per opened project (in the background, right after the editor opens). */
export function ensureLevels(): Promise<Float32Array | null> {
  const s = useEditor.getState()
  if (s.levels) return Promise.resolve(s.levels)
  if (measuring) return measuring
  const p = s.project
  if (!p?.media.mic) {
    s.setLevels({ levelsState: 'none' })
    return Promise.resolve(null)
  }
  const projectId = p.id
  s.setLevels({ levelsState: 'loading', levelsProgress: 0 })
  measuring = measureLevels(mediaUrl(p.id, p.media.mic), (levelsProgress) => {
    if (useEditor.getState().project?.id === projectId) useEditor.getState().setLevels({ levelsProgress })
  })
    .then((levels) => {
      if (useEditor.getState().project?.id !== projectId) return null
      useEditor.getState().setLevels({ levels, levelsState: levels.length ? 'ready' : 'none', levelsProgress: 1 })
      return levels
    })
    .catch((err) => {
      console.error('[recast] mic analysis failed', err)
      if (useEditor.getState().project?.id === projectId) useEditor.getState().setLevels({ levelsState: 'error' })
      return null
    })
    .finally(() => {
      measuring = null
    })
  return measuring
}

/**
 * Finds the pauses with the current settings and turns silence removal on.
 * Returns null when the mic could not be analysed.
 */
export async function detectAndApplySilences(patch?: Partial<SilenceSettings>): Promise<DetectResult | null> {
  const levels = await ensureLevels()
  const s = useEditor.getState()
  if (!levels || !s.project || !s.mouse) return null
  const settings = { ...silenceSettings(s.project), ...patch, enabled: true }
  const activity = settings.keepActivity ? activityTimes(s.mouse) : []
  const result = detectSilences(levels, s.project.media.micOffset ?? 0, s.project.duration, settings, activity)
  s.update((p) => {
    p.silence = { ...settings, enabled: result.cuts.length > 0 }
    p.cuts = result.cuts
  })
  return result
}

export function setSilenceEnabled(enabled: boolean): void {
  useEditor.getState().update((p) => {
    p.silence = { ...silenceSettings(p), enabled }
  })
}

export function clearSilences(): void {
  useEditor.getState().update((p) => {
    p.cuts = []
    p.silence = { ...silenceSettings(p), enabled: false }
  })
}
