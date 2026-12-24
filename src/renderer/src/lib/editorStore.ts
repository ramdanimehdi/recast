import { create } from 'zustand'
import type { MouseTrack, Project } from '@shared/types'

export type InspectorTab = 'zoom' | 'camera' | 'silence' | 'blur' | 'captions' | 'audio' | 'cards' | 'style'

interface EditorState {
  project: Project | null
  mouse: MouseTrack | null
  selectedZoomId: string | null
  selectedCaptionId: string | null
  selectedTrimId: string | null
  selectedBlurId: string | null
  inspectorTab: InspectorTab
  time: number
  playing: boolean
  /** Bumped when the user seeks, so the preview moves the <video> element. */
  seekNonce: number
  pickCenter: boolean
  past: Project[]
  future: Project[]
  /** Mic loudness envelope (dB per 10 ms, mic time), measured once per editor session. */
  levels: Float32Array | null
  levelsState: 'idle' | 'loading' | 'ready' | 'none' | 'error'
  levelsProgress: number

  load(project: Project, mouse: MouseTrack): void
  /** Applies a change to the project, with undo history. */
  update(fn: (draft: Project) => void, opts?: { history?: boolean }): void
  undo(): void
  redo(): void
  select(id: string | null): void
  selectCaption(id: string | null): void
  selectTrim(id: string | null): void
  selectBlur(id: string | null): void
  setInspectorTab(tab: InspectorTab): void
  seek(t: number): void
  setTimeFromPlayback(t: number): void
  setPlaying(p: boolean): void
  setPickCenter(v: boolean): void
  setLevels(patch: Partial<Pick<EditorState, 'levels' | 'levelsState' | 'levelsProgress'>>): void
}

const HISTORY = 60
const NOTHING = { selectedZoomId: null, selectedCaptionId: null, selectedTrimId: null, selectedBlurId: null, pickCenter: false }

export const useEditor = create<EditorState>((set, get) => ({
  project: null,
  mouse: null,
  selectedZoomId: null,
  selectedCaptionId: null,
  selectedTrimId: null,
  selectedBlurId: null,
  inspectorTab: 'zoom',
  time: 0,
  playing: false,
  seekNonce: 0,
  pickCenter: false,
  past: [],
  future: [],
  levels: null,
  levelsState: 'idle',
  levelsProgress: 0,

  load: (project, mouse) =>
    set({
      project,
      mouse,
      selectedZoomId: null,
      selectedCaptionId: null,
      selectedTrimId: null,
      selectedBlurId: null,
      time: 0,
      playing: false,
      past: [],
      future: [],
      seekNonce: 1,
      levels: null,
      levelsState: 'idle',
      levelsProgress: 0
    }),

  update: (fn, opts) => {
    const cur = get().project
    if (!cur) return
    const draft = structuredClone(cur)
    fn(draft)
    const history = opts?.history ?? true
    set({
      project: draft,
      past: history ? [...get().past, cur].slice(-HISTORY) : get().past,
      future: history ? [] : get().future
    })
  },

  undo: () => {
    const { past, project, future } = get()
    if (!past.length || !project) return
    set({ project: past[past.length - 1], past: past.slice(0, -1), future: [project, ...future] })
  },

  redo: () => {
    const { past, project, future } = get()
    if (!future.length || !project) return
    set({ project: future[0], future: future.slice(1), past: [...past, project] })
  },

  // one thing is selected at a time, so the Delete key never has two targets
  select: (id) =>
    set({
      selectedZoomId: id,
      pickCenter: false,
      selectedTrimId: null,
      selectedBlurId: null,
      ...(id ? { selectedCaptionId: null } : {})
    }),
  selectCaption: (id) => set({ selectedCaptionId: id, ...(id ? { ...NOTHING, selectedCaptionId: id, inspectorTab: 'captions' as const } : {}) }),
  selectTrim: (id) => set({ selectedTrimId: id, ...(id ? { ...NOTHING, selectedTrimId: id, inspectorTab: 'silence' as const } : {}) }),
  selectBlur: (id) => set({ selectedBlurId: id, ...(id ? { ...NOTHING, selectedBlurId: id, inspectorTab: 'blur' as const } : {}) }),
  setInspectorTab: (tab) => set({ inspectorTab: tab }),
  seek: (t) => {
    const d = get().project?.duration ?? 0
    set({ time: Math.max(0, Math.min(d, t)), seekNonce: get().seekNonce + 1 })
  },
  setTimeFromPlayback: (t) => set({ time: t }),
  setPlaying: (p) => set({ playing: p }),
  setPickCenter: (v) => set({ pickCenter: v }),
  setLevels: (patch) => set(patch)
}))

/** Persists the project to disk (debounced) whenever it changes. */
let saveTimer: ReturnType<typeof setTimeout> | null = null
let lastSaved: Project | null = null
useEditor.subscribe((s) => {
  if (!s.project || s.project === lastSaved) return
  const p = s.project
  if (saveTimer) clearTimeout(saveTimer)
  saveTimer = setTimeout(() => {
    lastSaved = p
    void window.recast.sessions.save(p).catch((err) => console.error('[recast] save failed', err))
  }, 400)
})

export function markSaved(p: Project): void {
  lastSaved = p
}
