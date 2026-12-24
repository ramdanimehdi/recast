import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron'
import type {
  BubbleState,
  CameraShape,
  CaptureSource,
  ControlState,
  DisplayInfo,
  MouseTrack,
  PermissionState,
  Project,
  RecordingOptions,
  AsrModelId,
  AsrModelStatus,
  SessionSummary,
  UpdateState
} from '@shared/types'

function on<T extends unknown[]>(channel: string, cb: (...args: T) => void): () => void {
  const listener = (_e: IpcRendererEvent, ...args: unknown[]): void => cb(...(args as T))
  ipcRenderer.on(channel, listener)
  return () => ipcRenderer.removeListener(channel, listener)
}

const api = {
  info: (): Promise<{
    platform: string
    version: string
    recordingsRoot: string
    selftest: boolean
    shortcuts: { record: string; pause: string; prompter: string }
  }> => ipcRenderer.invoke('app:info'),

  relaunch: (): Promise<void> => ipcRenderer.invoke('app:relaunch'),
  asr: {
    status: (id: AsrModelId): Promise<AsrModelStatus> => ipcRenderer.invoke('asr:status', id),
    download: (id: AsrModelId): Promise<void> => ipcRenderer.invoke('asr:download', id),
    cancel: (): Promise<void> => ipcRenderer.invoke('asr:cancel'),
    remove: (id: AsrModelId): Promise<void> => ipcRenderer.invoke('asr:delete', id),
    onProgress: (cb: (got: number, total: number) => void) => on('asr:progress', cb)
  },
  update: {
    get: (): Promise<UpdateState> => ipcRenderer.invoke('update:get'),
    check: (): Promise<UpdateState> => ipcRenderer.invoke('update:check'),
    download: (): Promise<UpdateState> => ipcRenderer.invoke('update:download'),
    install: (): Promise<void> => ipcRenderer.invoke('update:install'),
    onState: (cb: (s: UpdateState) => void) => on('update:state', cb)
  },
  sources: (): Promise<{ sources: CaptureSource[]; error?: string }> => ipcRenderer.invoke('sources:list'),
  displays: (): Promise<DisplayInfo[]> => ipcRenderer.invoke('displays:list'),
  permissions: (): Promise<PermissionState> => ipcRenderer.invoke('perm:get'),
  requestPermission: (kind: 'screen' | 'microphone' | 'camera' | 'accessibility'): Promise<PermissionState> =>
    ipcRenderer.invoke('perm:request', kind),

  rec: {
    begin: (opts: RecordingOptions): Promise<{ sessionId: string; display: DisplayInfo; nativeScreen: boolean }> =>
      ipcRenderer.invoke('rec:begin', opts),
    started: (): Promise<void> => ipcRenderer.invoke('rec:started'),
    trackStarted: (track: 'mic' | 'camera' | 'system'): Promise<void> => ipcRenderer.invoke('rec:track-started', track),
    cameraFinished: (): Promise<void> => ipcRenderer.invoke('rec:camera-finished'),
    chunk: (track: 'screen' | 'mic' | 'camera' | 'system', data: Uint8Array): Promise<void> =>
      ipcRenderer.invoke('rec:chunk', track, data),
    finished: (duration: number): Promise<Project> => ipcRenderer.invoke('rec:finished', duration),
    cancel: (reason?: string): Promise<void> => ipcRenderer.invoke('rec:cancel', reason),
    setPaused: (paused: boolean): Promise<void> => ipcRenderer.invoke('rec:set-paused', paused),
    stop: (): Promise<void> => ipcRenderer.invoke('rec:stop'),
    onCommand: (
      cb: (cmd: 'go' | 'stop' | 'pause' | 'resume' | 'cancel', payload?: { screen: 'native' | 'renderer' }) => void
    ) => on('recorder:command', cb),
    onShortcut: (cb: (name: 'record') => void) => on('shortcut', cb)
  },

  control: {
    onState: (cb: (s: ControlState) => void) => on('control:state', cb),
    command: (cmd: 'pause' | 'resume' | 'stop'): void => ipcRenderer.send('control:command', cmd)
  },

  prompter: {
    text: (): Promise<string> => ipcRenderer.invoke('prompter:text'),
    onToggle: (cb: () => void) => on('prompter:toggle', cb)
  },

  bubble: {
    onState: (cb: (s: BubbleState) => void) => on('bubble:state', cb),
    resize: (height: number): Promise<void> => ipcRenderer.invoke('bubble:resize', height),
    moveTo: (x: number, y: number): Promise<void> => ipcRenderer.invoke('bubble:move', x, y),
    setShape: (shape: CameraShape): Promise<void> => ipcRenderer.invoke('bubble:shape', shape)
  },

  sessions: {
    saveAsset: (id: string, name: string, data: Uint8Array): Promise<string> =>
      ipcRenderer.invoke('sessions:asset', id, name, data),
    list: (): Promise<SessionSummary[]> => ipcRenderer.invoke('sessions:list'),
    load: (id: string): Promise<{ project: Project; mouse: MouseTrack }> => ipcRenderer.invoke('sessions:load', id),
    save: (project: Project): Promise<void> => ipcRenderer.invoke('sessions:save', project),
    recover: (id: string): Promise<Project> => ipcRenderer.invoke('sessions:recover', id),
    reveal: (id: string): Promise<string> => ipcRenderer.invoke('sessions:reveal', id),
    rename: (id: string, name: string): Promise<void> => ipcRenderer.invoke('sessions:rename', id, name),
    trash: (id: string): Promise<void> => ipcRenderer.invoke('sessions:trash', id)
  },

  exporter: {
    choosePath: (defaultName: string): Promise<string | null> => ipcRenderer.invoke('export:choose', defaultName),
    open: (path: string): Promise<number> => ipcRenderer.invoke('export:open', path),
    write: (id: number, position: number, data: Uint8Array): Promise<void> =>
      ipcRenderer.invoke('export:write', id, position, data),
    close: (id: number): Promise<void> => ipcRenderer.invoke('export:close', id),
    reveal: (path: string): Promise<void> => ipcRenderer.invoke('export:reveal', path),
    selftestPath: (sessionId: string): Promise<string> => ipcRenderer.invoke('export:selftest-path', sessionId)
  },

  debug: {
    inject: (ev: { kind: 'click' | 'type'; x?: number; y?: number }): Promise<void> =>
      ipcRenderer.invoke('debug:inject', ev),
    capture: (file: string): Promise<string> => ipcRenderer.invoke('debug:capture', file),
    segtestOut: (): Promise<string> => ipcRenderer.invoke('segtest:out'),
    siltestCuts: (): Promise<string> => ipcRenderer.invoke('siltest:cuts'),
    siltestOpts: (): Promise<{ range: string; captions: boolean }> => ipcRenderer.invoke('siltest:opts'),
    selftestDone: (result: { ok: boolean; log: string[] }): Promise<void> =>
      ipcRenderer.invoke('selftest:done', result)
  }
}

export type RecastApi = typeof api

contextBridge.exposeInMainWorld('recast', api)
