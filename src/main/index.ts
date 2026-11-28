import { mkdirSync } from 'node:fs'
import { open, type FileHandle } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  app,
  BrowserWindow,
  desktopCapturer,
  dialog,
  globalShortcut,
  ipcMain,
  screen,
  session,
  shell
} from 'electron'
import type {
  CaptureSource,
  ControlState,
  DisplayInfo,
  Project,
  RecordingOptions
} from '@shared/types'
import { InputTracker } from './input-tracker'
import { handleMediaProtocol, registerMediaScheme } from './media-protocol'
import { getPermissions, requestPermission } from './permissions'
import {
  ActiveSession,
  finalizeSession,
  listSessions,
  loadProject,
  recordingsRoot,
  saveProject,
  sessionDir,
  type TrackName
} from './sessions'

const SELFTEST = process.env.RECAST_SELFTEST === '1'
const COUNTDOWN_SECONDS = SELFTEST ? 1 : 3
const SHORTCUT_RECORD = 'CommandOrControl+Shift+R'
const SHORTCUT_PAUSE = 'CommandOrControl+Shift+P'

if (SELFTEST) {
  const dir = join(tmpdir(), `recast-selftest-${Date.now()}`)
  mkdirSync(dir, { recursive: true })
  app.setPath('videos', dir)
}

registerMediaScheme()

let mainWin: BrowserWindow | null = null
let controlWin: BrowserWindow | null = null
let pendingSourceId: string | null = null

interface Active {
  session: ActiveSession
  tracker: InputTracker
  display: DisplayInfo
  phase: 'countdown' | 'recording' | 'stopping'
  ticker: NodeJS.Timeout | null
}
let active: Active | null = null

// ───────────────────────── windows ─────────────────────────

function loadRoute(win: BrowserWindow, route: string): void {
  const devUrl = process.env.ELECTRON_RENDERER_URL
  if (devUrl) void win.loadURL(`${devUrl}#/${route}`)
  else void win.loadFile(join(__dirname, '../renderer/index.html'), { hash: `/${route}` })
}

const webPreferences = (): Electron.WebPreferences => ({
  preload: join(__dirname, '../preload/index.js'),
  sandbox: true,
  contextIsolation: true,
  // The recorder keeps running while the main window is hidden.
  backgroundThrottling: false
})

function createMainWindow(): void {
  mainWin = new BrowserWindow({
    width: 1320,
    height: 860,
    minWidth: 1040,
    minHeight: 680,
    title: 'Recast',
    backgroundColor: '#11111d',
    show: false,
    webPreferences: webPreferences()
  })
  mainWin.once('ready-to-show', () => mainWin?.show())
  mainWin.on('closed', () => {
    mainWin = null
    controlWin?.destroy()
    controlWin = null
  })
  loadRoute(mainWin, SELFTEST ? 'selftest' : 'home')
}

function getControlWindow(display: DisplayInfo): BrowserWindow {
  if (!controlWin || controlWin.isDestroyed()) {
    controlWin = new BrowserWindow({
      width: 380,
      height: 84,
      frame: false,
      transparent: true,
      resizable: false,
      movable: true,
      alwaysOnTop: true,
      skipTaskbar: true,
      fullscreenable: false,
      hasShadow: false,
      show: false,
      webPreferences: webPreferences()
    })
    controlWin.setAlwaysOnTop(true, 'screen-saver')
    controlWin.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true })
    // Keep the control bar out of the recording itself.
    controlWin.setContentProtection(true)
    loadRoute(controlWin, 'control')
  }
  const b = display.bounds
  controlWin.setPosition(Math.round(b.x + b.width / 2 - 190), Math.round(b.y + 28))
  return controlWin
}

function sendControl(state: ControlState): void {
  controlWin?.webContents.send('control:state', state)
}

function sendMain(channel: string, ...args: unknown[]): void {
  mainWin?.webContents.send(channel, ...args)
}

function showMain(): void {
  if (!mainWin) return
  if (mainWin.isMinimized()) mainWin.restore()
  mainWin.show()
  mainWin.focus()
}

// ───────────────────────── capture sources ─────────────────────────

function toDisplayInfo(d: Electron.Display): DisplayInfo {
  return {
    id: String(d.id),
    bounds: d.bounds,
    scaleFactor: d.scaleFactor,
    pixelWidth: Math.round(d.bounds.width * d.scaleFactor),
    pixelHeight: Math.round(d.bounds.height * d.scaleFactor)
  }
}

async function listSources(): Promise<{ sources: CaptureSource[]; error?: string }> {
  // On macOS getSources() can hang until screen permission is granted, so race a timeout.
  const timeout = new Promise<never>((_, reject) =>
    setTimeout(() => reject(new Error('timeout')), 8000)
  )
  try {
    const raw = await Promise.race([
      desktopCapturer.getSources({ types: ['screen'], thumbnailSize: { width: 480, height: 300 } }),
      timeout
    ])
    const displays = screen.getAllDisplays()
    return {
      sources: raw.map((s, i) => ({
        id: s.id,
        name: raw.length > 1 ? `الشاشة ${i + 1}` : 'الشاشة كاملة',
        kind: 'screen' as const,
        displayId: s.display_id || String(displays[i]?.id ?? displays[0].id),
        thumbnail: s.thumbnail.toDataURL()
      }))
    }
  } catch (err) {
    return { sources: [], error: String(err) }
  }
}

// ───────────────────────── recording lifecycle ─────────────────────────

async function beginRecording(opts: RecordingOptions): Promise<{ sessionId: string; display: DisplayInfo }> {
  if (active) throw new Error('يوجد تسجيل قيد التشغيل بالفعل')
  const d =
    screen.getAllDisplays().find((x) => String(x.id) === opts.displayId) ?? screen.getPrimaryDisplay()
  const display = toDisplayInfo(d)
  const sess = await ActiveSession.create(opts, display)
  const tracker = new InputTracker(display, join(sess.dir, 'mouse.ndjson'))
  pendingSourceId = opts.sourceId
  active = { session: sess, tracker, display, phase: 'countdown', ticker: null }

  if (!SELFTEST) {
    const ctl = getControlWindow(display)
    ctl.showInactive()
    mainWin?.hide()
  }
  let left = COUNTDOWN_SECONDS
  sendControl({ phase: 'countdown', seconds: left })
  const cd = setInterval(() => {
    left -= 1
    if (!active || active.phase !== 'countdown') {
      clearInterval(cd)
      return
    }
    if (left > 0) {
      sendControl({ phase: 'countdown', seconds: left })
    } else {
      clearInterval(cd)
      sendMain('recorder:command', 'go')
    }
  }, 1000)
  return { sessionId: sess.meta.id, display }
}

function onRecorderStarted(): void {
  if (!active) return
  active.phase = 'recording'
  active.tracker.start()
  const a = active
  a.ticker = setInterval(() => {
    sendControl({ phase: 'recording', elapsed: a.tracker.now(), paused: a.tracker.paused })
  }, 250)
}

function setPaused(paused: boolean): void {
  if (!active || active.phase !== 'recording') return
  if (paused) active.tracker.pause()
  else active.tracker.resume()
  sendMain('recorder:command', paused ? 'pause' : 'resume')
  sendControl({ phase: 'recording', elapsed: active.tracker.now(), paused })
}

function requestStop(): void {
  if (!active) return
  if (active.phase === 'countdown') {
    sendMain('recorder:command', 'cancel')
    return
  }
  if (active.phase === 'recording') sendMain('recorder:command', 'stop')
}

async function finishRecording(duration: number): Promise<Project> {
  if (!active) throw new Error('لا يوجد تسجيل نشط')
  const a = active
  a.phase = 'stopping'
  if (a.ticker) clearInterval(a.ticker)
  sendControl({ phase: 'processing', message: 'جارٍ حفظ التسجيل…' })
  try {
    const mouse = await a.tracker.stop(duration)
    await a.session.closeWriters()
    const project = await finalizeSession(a.session.meta.id, mouse, (message) =>
      sendControl({ phase: 'processing', message })
    )
    return project
  } finally {
    active = null
    pendingSourceId = null
    controlWin?.hide()
    sendControl({ phase: 'idle' })
    showMain()
  }
}

async function cancelRecording(reason?: string): Promise<void> {
  if (!active) return
  const a = active
  active = null
  pendingSourceId = null
  if (a.ticker) clearInterval(a.ticker)
  await a.tracker.stop().catch(() => undefined)
  await a.session.discard().catch(() => undefined)
  controlWin?.hide()
  sendControl({ phase: 'idle' })
  showMain()
  if (reason) console.warn('[recast] recording cancelled:', reason)
}

// ───────────────────────── export file sink ─────────────────────────

const exportHandles = new Map<number, FileHandle>()
let nextHandle = 1

// ───────────────────────── IPC ─────────────────────────

function registerIpc(): void {
  ipcMain.handle('app:info', () => ({
    platform: process.platform,
    version: app.getVersion(),
    recordingsRoot: recordingsRoot(),
    selftest: SELFTEST,
    shortcuts: { record: SHORTCUT_RECORD, pause: SHORTCUT_PAUSE }
  }))
  ipcMain.handle('sources:list', () => listSources())
  ipcMain.handle('displays:list', () => screen.getAllDisplays().map(toDisplayInfo))
  ipcMain.handle('perm:get', () => getPermissions())
  ipcMain.handle('perm:request', (_e, kind) => requestPermission(kind))

  ipcMain.handle('rec:begin', (_e, opts: RecordingOptions) => beginRecording(opts))
  ipcMain.handle('rec:started', () => onRecorderStarted())
  ipcMain.handle('rec:chunk', async (_e, track: TrackName, data: Uint8Array) => {
    if (!active) return
    if (track !== 'screen' && track !== 'mic') throw new Error('bad track')
    await active.session.appendChunk(track, data)
  })
  ipcMain.handle('rec:finished', (_e, duration: number) => finishRecording(duration))
  ipcMain.handle('rec:cancel', (_e, reason?: string) => cancelRecording(reason))
  ipcMain.handle('rec:set-paused', (_e, paused: boolean) => setPaused(paused))
  ipcMain.handle('rec:stop', () => requestStop())

  ipcMain.handle('sessions:list', () => listSessions(active?.session.meta.id ?? null))
  ipcMain.handle('sessions:load', (_e, id: string) => loadProject(id))
  ipcMain.handle('sessions:save', (_e, project: Project) => saveProject(project))
  ipcMain.handle('sessions:recover', (_e, id: string) => finalizeSession(id, null))
  ipcMain.handle('sessions:reveal', (_e, id: string) => shell.openPath(sessionDir(id)))

  ipcMain.handle('export:choose', async (_e, defaultName: string) => {
    const opts: Electron.SaveDialogOptions = {
      title: 'حفظ الفيديو',
      defaultPath: join(app.getPath('videos'), defaultName),
      filters: [{ name: 'MP4', extensions: ['mp4'] }]
    }
    const res = mainWin ? await dialog.showSaveDialog(mainWin, opts) : await dialog.showSaveDialog(opts)
    return res.canceled ? null : res.filePath
  })
  ipcMain.handle('export:open', async (_e, path: string) => {
    const fh = await open(path, 'w')
    const id = nextHandle++
    exportHandles.set(id, fh)
    return id
  })
  ipcMain.handle('export:write', async (_e, id: number, position: number, data: Uint8Array) => {
    const fh = exportHandles.get(id)
    if (!fh) throw new Error('export handle closed')
    await fh.write(data, 0, data.byteLength, position)
  })
  ipcMain.handle('export:close', async (_e, id: number) => {
    const fh = exportHandles.get(id)
    exportHandles.delete(id)
    await fh?.close()
  })
  ipcMain.handle('export:reveal', (_e, path: string) => shell.showItemInFolder(path))
  ipcMain.handle('export:selftest-path', (_e, id: string) => join(sessionDir(id), 'export.mp4'))

  if (SELFTEST) {
    ipcMain.handle('debug:inject', (_e, ev: { kind: 'click' | 'type'; x?: number; y?: number }) =>
      active?.tracker.inject(ev)
    )
    ipcMain.handle('debug:capture', async (_e, file: string) => {
      const img = await mainWin!.webContents.capturePage()
      const { writeFile } = await import('node:fs/promises')
      const out = join(app.getPath('videos'), file)
      await writeFile(out, img.toPNG())
      return out
    })
    ipcMain.handle('selftest:done', (_e, result: { ok: boolean; log: string[] }) => {
      for (const line of result.log) console.log('[selftest]', line)
      console.log(result.ok ? '[selftest] PASS' : '[selftest] FAIL')
      app.exit(result.ok ? 0 : 1)
    })
  }

  ipcMain.on('control:command', (_e, cmd: 'pause' | 'resume' | 'stop') => {
    if (cmd === 'stop') requestStop()
    else setPaused(cmd === 'pause')
  })
}

function registerShortcuts(): void {
  const ok1 = globalShortcut.register(SHORTCUT_RECORD, () => {
    if (active) requestStop()
    else sendMain('shortcut', 'record')
  })
  const ok2 = globalShortcut.register(SHORTCUT_PAUSE, () => {
    if (active?.phase === 'recording') setPaused(!active.tracker.paused)
  })
  if (!ok1 || !ok2) console.warn('[recast] a global shortcut is already taken by another app')
}

// ───────────────────────── app ─────────────────────────

if (!SELFTEST && !app.requestSingleInstanceLock()) {
  app.quit()
} else {
  app.on('second-instance', () => showMain())

  void app.whenReady().then(() => {
    handleMediaProtocol()
    session.defaultSession.setDisplayMediaRequestHandler(
      async (_req, callback) => {
        try {
          const sources = await desktopCapturer.getSources({ types: ['screen', 'window'] })
          const src = sources.find((s) => s.id === pendingSourceId)
          if (src) callback({ video: src })
          else callback({})
        } catch {
          callback({})
        }
      },
      { useSystemPicker: false }
    )
    registerIpc()
    if (!SELFTEST) registerShortcuts()
    createMainWindow()
    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) createMainWindow()
      else showMain()
    })
  })

  app.on('will-quit', () => globalShortcut.unregisterAll())
  app.on('before-quit', () => {
    // Chunks are already on disk; the session stays recoverable from the home screen.
    if (active) void active.session.closeWriters()
  })
  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin' || SELFTEST) app.quit()
  })
}
