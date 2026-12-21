import type { Project, TitleCard, TitleCards } from '@shared/types'
import { EditTimeline, exportCuts } from './silence'

/**
 * The exported video from start to end: the intro card, the kept parts of the recording, the
 * outro card. Output time ↔ what plays there.
 */

export const DEFAULT_CARDS: TitleCards = {
  intro: { enabled: false, title: '', subtitle: '', duration: 3 },
  outro: { enabled: false, title: 'تواصل معي', subtitle: '', duration: 4 },
  logo: null
}

export function cardSeconds(c: TitleCard | null | undefined): number {
  if (!c || !c.enabled) return 0
  return Math.min(15, Math.max(1, c.duration || 0))
}

export type ProgramPart =
  | { kind: 'intro'; local: number; length: number }
  | { kind: 'main'; source: number }
  | { kind: 'outro'; local: number; length: number }

export class Program {
  readonly edit: EditTimeline
  readonly intro: number
  readonly outro: number
  readonly total: number

  constructor(project: Project, onlyRange: boolean) {
    this.edit = new EditTimeline(exportCuts(project, onlyRange), project.duration)
    this.intro = cardSeconds(project.cards?.intro)
    this.outro = cardSeconds(project.cards?.outro)
    this.total = this.intro + this.edit.outDuration + this.outro
  }

  get mainEnd(): number {
    return this.intro + this.edit.outDuration
  }

  at(t: number): ProgramPart {
    if (t < this.intro) return { kind: 'intro', local: t, length: this.intro }
    if (t >= this.mainEnd && this.outro > 0) return { kind: 'outro', local: t - this.mainEnd, length: this.outro }
    return { kind: 'main', source: this.edit.toSource(Math.min(t, this.mainEnd) - this.intro) }
  }

  /** Output time of recording time t. */
  outputOf(t: number): number {
    return this.intro + this.edit.toOutput(t)
  }
}
