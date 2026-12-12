import type { Caption } from '@shared/types'
import { captionTemplate } from '@shared/captions'
import { useEditor } from './editorStore'

export const NEW_CAPTION_LEN = 3

let counter = 0
const newCaptionId = (): string => `cap-${Date.now().toString(36)}-${(counter++).toString(36)}`

const round = (n: number): number => Math.round(n * 1000) / 1000

/** Adds a caption with a template at the playhead and selects it. */
export function addCaption(templateId: string, text?: string): string | null {
  const s = useEditor.getState()
  const p = s.project
  if (!p) return null
  const tpl = captionTemplate(templateId)
  const start = Math.min(s.time, Math.max(0, p.duration - 0.5))
  const cap: Caption = {
    id: newCaptionId(),
    start: round(start),
    end: round(Math.min(p.duration, start + NEW_CAPTION_LEN)),
    text: text ?? tpl.sample,
    x: tpl.x,
    y: tpl.y,
    width: tpl.width,
    templateId: tpl.id,
    style: structuredClone(tpl.style)
  }
  s.update((d) => {
    d.captions = [...(d.captions ?? []), cap].sort((a, b) => a.start - b.start)
  })
  s.selectCaption(cap.id)
  return cap.id
}

export function updateCaption(id: string, fn: (c: Caption) => void, history = true): void {
  useEditor.getState().update(
    (p) => {
      const c = p.captions?.find((x) => x.id === id)
      if (c) fn(c)
    },
    { history }
  )
}

/** Gives a caption the look (and the place) of a template, keeping its text and timing. */
export function applyTemplate(id: string, templateId: string): void {
  const tpl = captionTemplate(templateId)
  updateCaption(id, (c) => {
    c.templateId = tpl.id
    c.style = structuredClone(tpl.style)
    c.x = tpl.x
    c.y = tpl.y
    c.width = tpl.width
  })
}

export function deleteCaption(id: string): void {
  const s = useEditor.getState()
  s.update((p) => {
    p.captions = (p.captions ?? []).filter((c) => c.id !== id)
  })
  if (s.selectedCaptionId === id) s.selectCaption(null)
}

export function duplicateCaption(id: string): void {
  const s = useEditor.getState()
  const src = s.project?.captions?.find((c) => c.id === id)
  if (!src || !s.project) return
  const len = src.end - src.start
  const start = Math.min(src.end, Math.max(0, s.project.duration - len))
  const copy: Caption = { ...structuredClone(src), id: newCaptionId(), start: round(start), end: round(start + len) }
  s.update((p) => {
    p.captions = [...(p.captions ?? []), copy].sort((a, b) => a.start - b.start)
  })
  s.selectCaption(copy.id)
}
