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
  shell,
  systemPreferences
} from 'electron'
import type {
  CaptureSource,
  ControlState,
  DisplayInfo,
  Project,
  RecordingOptions
} from '@shared/types'
import type { CameraShape } from '@shared/types'
import { Prompter } from './prompter'
import { CameraBubble, layoutPath } from './bubble'
import { InputTracker } from './input-tracker'
import { NativeScreenCapture, nativeHelperPath } from './native-capture'
import { handleMediaProtocol, registerMediaScheme } from './media-protocol'
import { getPermissions, requestPermission } from './permissions'
import { cancelModelDownload, deleteModel, downloadModel, modelStatus } from './models'
import { checkForUpdate, downloadUpdate, installUpdate, onUpdateState, updateState } from './updater'
import {
  ActiveSession,
  finalizeSession,
  listSessions,
  loadProject,
  recordingsRoot,
  renameSession,
  saveProject,
  sessionDir,
  type TrackName
} from './sessions'

const SELFTEST = process.env.RECAST_SELFTEST === '1'
/** Dev tool: compare isolation quality on a real session's camera clip (see screens/SegTest.tsx). */
const SEGTEST = process.env.RECAST_SEGTEST ?? ''
/** Dev tool: silence removal + export on a real session (see screens/SilTest.tsx). */
const SILTEST = process.env.RECAST_SILTEST ?? ''
const COUNTDOWN_SECONDS = SELFTEST ? 1 : 3
const SHORTCUT_RECORD = 'CommandOrControl+Shift+R'
const SHORTCUT_PAUSE = 'CommandOrControl+Shift+P'
/** Stops / continues the teleprompter; taken only while one is on screen. */
const SHORTCUT_PROMPTER = 'CommandOrControl+Shift+Space'

// A development copy must never share the single-instance lock or settings with the
// installed app, otherwise opening the installed Recast just focuses the dev window.
if (!app.isPackaged) app.setPath('userData', join(app.getPath('appData'), 'Recast Dev'))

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
  opts: RecordingOptions
  phase: 'countdown' | 'recording' | 'stopping'
  ticker: NodeJS.Timeout | null
  native: NativeScreenCapture | null
  bubble: CameraBubble | null
  prompter: Prompter | null
  /** performance.now() when each track really started, to line them up afterwards. */
  starts: Partial<Record<'screen' | 'mic' | 'camera' | 'system', number>>
  cameraDone: Promise<void>
  resolveCameraDone: () => void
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
  const uiShot = !app.isPackaged ? process.env.RECAST_UISHOT : undefined
  if (!app.isPackaged) {
    // dev: renderer warnings and errors in the terminal
    mainWin.webContents.on('console-message', (e) => {
      if (e.level === 'warning' || e.level === 'error') console.log(`[renderer ${e.level}] ${e.message}`)
    })
  }
  loadRoute(
    mainWin,
    SELFTEST
      ? 'selftest'
      : SEGTEST
        ? `segtest/${encodeURIComponent(SEGTEST)}`
        : SILTEST
          ? `siltest/${encodeURIComponent(SILTEST)}`
          : uiShot && uiShot !== 'home'
            ? `editor/${encodeURIComponent(uiShot)}`
            : 'home'
  )
  if (uiShot) void runUiShot(mainWin)
}

/**
 * Dev tool (unpackaged only): RECAST_UISHOT=<sessionId> opens the editor, then runs the steps in
 * the JSON file RECAST_UISHOT_STEPS ([{ js?, wait?, shot?, win? }]) and saves the screenshots.
 * RECAST_UISHOT=home starts on the home screen; win: 'prompter' | 'control' acts on that window.
 */
async function runUiShot(win: BrowserWindow): Promise<void> {
  const { readFile, writeFile } = await import('node:fs/promises')
  const steps: { js?: string; wait?: number; shot?: string; win?: 'prompter' | 'control' }[] = JSON.parse(
    await readFile(process.env.RECAST_UISHOT_STEPS ?? '', 'utf8')
  )
  await new Promise<void>((r) => win.webContents.once('did-finish-load', () => r()))
  const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms))
  await sleep(3000)
  for (const step of steps) {
    const target = step.win === 'prompter' ? active?.prompter?.win : step.win === 'control' ? controlWin : win
    if (!target || target.isDestroyed()) {
      console.log('[uishot] no window', step.win)
      continue
    }
    if (step.js) console.log('[uishot]', JSON.stringify(await target.webContents.executeJavaScript(step.js).catch((e) => String(e))))
    await sleep(step.wait ?? 600)
    if (step.shot) await writeFile(step.shot, (await target.webContents.capturePage()).toPNG())
  }
  app.exit(0)
}

function getControlWindow(display: DisplayInfo, below = 0): BrowserWindow {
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
  controlWin.setPosition(Math.round(b.x + b.width / 2 - 190), Math.round(b.y + 28 + below))
  return controlWin
}

function sendControl(state: ControlState): void {
  controlWin?.webContents.send('control:state', state)
  active?.prompter?.send('control:state', state)
}

/** Whether a point of the screen is on one of Recast's floating windows. */
function overOwnWindow(p: { x: number; y: number }): boolean {
  return [controlWin, active?.bubble?.win, active?.prompter?.win].some((w) => {
    if (!w || w.isDestroyed() || !w.isVisible()) return false
    const b = w.getBounds()
    return p.x >= b.x && p.x < b.x + b.width && p.y >= b.y && p.y < b.y + b.height
  })
}

function closePrompter(a: Active): void {
  if (!a.prompter) return
  a.prompter.close()
  a.prompter = null
  globalShortcut.unregister(SHORTCUT_PROMPTER)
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

function sendBubble(channel: string, ...args: unknown[]): void {
  const w = active?.bubble?.win
  if (w && !w.isDestroyed()) w.webContents.send(channel, ...args)
}

/** Recorder windows: the main window (screen fallback + mic) and the camera bubble. */
function sendRecorders(cmd: string, payload?: unknown): void {
  sendMain('recorder:command', cmd, payload)
  sendBubble('recorder:command', cmd, payload)
}

async function beginRecording(
  opts: RecordingOptions
): Promise<{ sessionId: string; display: DisplayInfo; nativeScreen: boolean }> {
  if (active) throw new Error('يوجد تسجيل قيد التشغيل بالفعل')
  await ensureMediaAccess(opts)
  const d =
    screen.getAllDisplays().find((x) => String(x.id) === opts.displayId) ?? screen.getPrimaryDisplay()
  const display = toDisplayInfo(d)
  const sess = await ActiveSession.create({ ...opts, prompterText: undefined }, display)
  const tracker = new InputTracker(display, join(sess.dir, 'mouse.ndjson'), overOwnWindow)
  const helper = SELFTEST ? null : nativeHelperPath()
  pendingSourceId = opts.sourceId
  let resolveCameraDone = (): void => undefined
  const cameraDone = opts.cameraDeviceId
    ? new Promise<void>((r) => (resolveCameraDone = r))
    : Promise.resolve()
  const a: Active = {
    session: sess,
    tracker,
    display,
    opts,
    phase: 'countdown',
    ticker: null,
    native: helper ? new NativeScreenCapture(helper) : null,
    bubble: null,
    prompter: null,
    starts: {},
    cameraDone,
    resolveCameraDone: () => resolveCameraDone()
  }
  active = a

  if (opts.cameraDeviceId && !SELFTEST) {
    a.bubble = new CameraBubble(
      display,
      {
        deviceId: opts.cameraDeviceId,
        shape: opts.cameraShape,
        mirror: true,
        background: opts.cameraBackground ?? 'original',
        presetId: opts.cameraPreset ?? 'studio',
        styleId: opts.styleId
      },
      () => a.tracker.now(),
      layoutPath(sess.dir),
      (w) => loadRoute(w, 'bubble'),
      webPreferences()
    )
    a.bubble.show()
  }

  if (opts.prompterText?.trim() && !SELFTEST) {
    a.prompter = new Prompter(display, (w) => loadRoute(w, 'prompter'), webPreferences())
    a.prompter.show()
    globalShortcut.register(SHORTCUT_PROMPTER, () => a.prompter?.send('prompter:toggle'))
  }

  if (!SELFTEST) {
    const ctl = getControlWindow(display, a.prompter ? Prompter.SPACE : 0)
    ctl.showInactive()
    mainWin?.hide()
  }
  let left = COUNTDOWN_SECONDS
  sendControl({ phase: 'countdown', seconds: left })
  const cd = setInterval(() => {
    left -= 1
    if (active !== a || a.phase !== 'countdown') {
      clearInterval(cd)
      return
    }
    if (left > 0) {
      sendControl({ phase: 'countdown', seconds: left })
    } else {
      clearInterval(cd)
      void goLive(a)
    }
  }, 1000)
  return { sessionId: sess.meta.id, display, nativeScreen: !!a.native }
}

/** Countdown finished: start the screen first, then the mic and camera recorders. */
/**
 * macOS only shows the camera/microphone prompt when the app asks for it. Without this, a camera
 * with "not determined" access opens but delivers no frames (black bubble, nothing recorded).
 */
async function ensureMediaAccess(opts: RecordingOptions): Promise<void> {
  if (process.platform !== 'darwin' || SELFTEST) return
  const ask = async (kind: 'camera' | 'microphone', label: string): Promise<void> => {
    const status = systemPreferences.getMediaAccessStatus(kind)
    if (status === 'granted') return
    if (status === 'not-determined' && (await systemPreferences.askForMediaAccess(kind))) return
    throw new Error(
      `لم يُسمح لـ Recast باستخدام ${label}. افتح إعدادات النظام ← الخصوصية والأمان ← ${label}، فعّل Recast، ثم اضغط «إعادة تشغيل Recast».`
    )
  }
  if (opts.cameraDeviceId) await ask('camera', 'الكاميرا')
  if (opts.micDeviceId) await ask('microphone', 'الميكروفون')
}

async function goLive(a: Active): Promise<void> {
  if (a.native) {
    try {
      await a.native.start(
        {
          displayId: a.display.id,
          out: join(a.session.dir, 'screen.raw.mov'),
          fps: a.opts.fps,
          systemAudio: a.opts.systemAudio ? join(a.session.dir, 'system.raw.mov') : undefined
        },
        () => onScreenStarted(a)
      )
      if (active !== a) return
      sendRecorders('go', { screen: 'native' })
      return
    } catch (err) {
      console.warn('[recast] native capture failed, falling back to Chromium capture:', err)
      a.native.kill()
      a.native = null
    }
  }
  if (active === a) sendRecorders('go', { screen: 'renderer' })
}

function onScreenStarted(a: Active): void {
  if (a.starts.screen !== undefined) return
  a.starts.screen = performance.now()
  a.phase = 'recording'
  a.tracker.start()
  a.ticker = setInterval(() => {
    sendControl({ phase: 'recording', elapsed: a.tracker.now(), paused: a.tracker.paused })
  }, 250)
}

function onTrackStarted(track: 'mic' | 'camera' | 'system'): void {
  if (!active) return
  active.starts[track] = performance.now()
}

function setPaused(paused: boolean): void {
  if (!active || active.phase !== 'recording') return
  if (paused) {
    active.tracker.pause()
    active.native?.pause()
  } else {
    active.tracker.resume()
    active.native?.resume()
  }
  sendRecorders(paused ? 'pause' : 'resume')
  sendControl({ phase: 'recording', elapsed: active.tracker.now(), paused })
}

function requestStop(): void {
  if (!active) return
  if (active.phase === 'countdown') {
    sendRecorders('cancel')
    if (!active.native || active.starts.screen === undefined) void cancelRecording()
    return
  }
  if (active.phase === 'recording') sendRecorders('stop')
}

async function finishRecording(rendererDuration: number): Promise<Project> {
  if (!active) throw new Error('لا يوجد تسجيل نشط')
  const a = active
  a.phase = 'stopping'
  closePrompter(a)
  if (a.ticker) clearInterval(a.ticker)
  sendControl({ phase: 'processing', message: 'جارٍ حفظ التسجيل…' })
  try {
    let duration = rendererDuration
    if (a.native) {
      const r = await a.native.stop()
      if (r.duration > 0) duration = r.duration
    }
    await Promise.race([a.cameraDone, new Promise((r) => setTimeout(r, 15000))])
    await a.bubble?.close()
    const mouse = await a.tracker.stop(duration)
    await a.session.closeWriters()
    const base = a.starts.screen ?? 0
    const off = (k: 'mic' | 'camera' | 'system'): number =>
      a.starts[k] !== undefined && a.starts.screen !== undefined ? (a.starts[k]! - base) / 1000 : 0
    await a.session.update({ offsets: { mic: off('mic'), camera: off('camera'), system: off('system') } })
    return await finalizeSession(a.session.meta.id, mouse, (message) =>
      sendControl({ phase: 'processing', message })
    )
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
  closePrompter(a)
  a.native?.kill()
  a.resolveCameraDone()
  await a.bubble?.close().catch(() => undefined)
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
    shortcuts: { record: SHORTCUT_RECORD, pause: SHORTCUT_PAUSE, prompter: SHORTCUT_PROMPTER }
  }))
  ipcMain.handle('sources:list', () => listSources())
  ipcMain.handle('displays:list', () => screen.getAllDisplays().map(toDisplayInfo))
  ipcMain.handle('perm:get', () => getPermissions())
  ipcMain.handle('perm:request', (_e, kind) => requestPermission(kind))
  ipcMain.handle('asr:status', (_e, id: 'turbo' | 'small') => modelStatus(id))
  ipcMain.handle('asr:download', (e, id: 'turbo' | 'small') =>
    downloadModel(id, (got, total) => {
      if (!e.sender.isDestroyed()) e.sender.send('asr:progress', got, total)
    })
  )
  ipcMain.handle('asr:cancel', () => cancelModelDownload())
  ipcMain.handle('asr:delete', (_e, id: 'turbo' | 'small') => deleteModel(id))
  ipcMain.handle('update:get', () => updateState())
  ipcMain.handle('update:check', () => checkForUpdate())
  ipcMain.handle('update:download', () => downloadUpdate())
  ipcMain.handle('update:install', async () => {
    // never in the middle of a recording
    if (active) throw new Error('أنهِ التسجيل أولاً')
    await installUpdate()
  })
  ipcMain.handle('app:relaunch', () => {
    app.relaunch()
    app.exit(0)
  })

  ipcMain.handle('rec:begin', (_e, opts: RecordingOptions) => beginRecording(opts))
  ipcMain.handle('rec:started', () => {
    if (active && !active.native) onScreenStarted(active)
  })
  ipcMain.handle('rec:track-started', (_e, track: 'mic' | 'camera' | 'system') => onTrackStarted(track))
  ipcMain.handle('rec:camera-finished', () => active?.resolveCameraDone())
  ipcMain.handle('rec:chunk', async (_e, track: TrackName, data: Uint8Array) => {
    if (!active) return
    if (track !== 'screen' && track !== 'mic' && track !== 'camera' && track !== 'system') throw new Error('bad track')
    await active.session.appendChunk(track, data)
  })
  ipcMain.handle('prompter:text', () => active?.opts.prompterText ?? '')
  ipcMain.handle('bubble:resize', (_e, height: number) => active?.bubble?.resize(height))
  ipcMain.handle('bubble:move', (_e, x: number, y: number) => active?.bubble?.moveTo(x, y))
  ipcMain.handle('bubble:shape', (_e, shape: CameraShape) => active?.bubble?.setShape(shape))
  ipcMain.handle('sessions:asset', async (_e, id: string, name: string, data: Uint8Array) => {
    const safe = name.replace(/[^\w.\-]+/g, '_').slice(-80)
    const { writeFile } = await import('node:fs/promises')
    await writeFile(join(sessionDir(id), safe), data)
    return safe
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
  ipcMain.handle('sessions:rename', (_e, id: string, name: string) => renameSession(id, String(name)))
  // Moves the folder to the Trash (recoverable from there), never deletes outright.
  ipcMain.handle('sessions:trash', async (_e, id: string) => {
    if (active?.session.meta.id === id) throw new Error('لا يمكن حذف تسجيل قيد التشغيل')
    await shell.trashItem(sessionDir(id))
  })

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

  if (SEGTEST || SILTEST) {
    ipcMain.handle('siltest:cuts', () => process.env.RECAST_SILTEST_CUTS ?? '')
    ipcMain.handle('siltest:opts', () => ({
      range: process.env.RECAST_SILTEST_RANGE ?? '',
      captions: process.env.RECAST_SILTEST_CAPTIONS === '1'
    }))
    ipcMain.handle('segtest:out', () =>
      process.env.RECAST_SEGTEST_OUT ?? join(tmpdir(), SILTEST ? 'recast-siltest.mp4' : 'recast-segtest.png')
    )
    ipcMain.handle('selftest:done', (_e, result: { ok: boolean; log: string[] }) => {
      for (const line of result.log) console.log('[segtest]', line)
      app.exit(result.ok ? 0 : 1)
    })
  }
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
          // Windows can hand over the computer's sound with the screen; on macOS the native helper records it
          if (src) callback(process.platform === 'win32' && active?.opts.systemAudio ? { video: src, audio: 'loopback' } : { video: src })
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
    onUpdateState((s) => mainWin?.webContents.send('update:state', s))
    // a quiet look for a newer version shortly after start, then twice a day
    if ((app.isPackaged || process.env.RECAST_UPDATE_TEST) && !SELFTEST) {
      setTimeout(() => void checkForUpdate(), 6000)
      setInterval(() => void checkForUpdate(), 12 * 3600 * 1000)
    }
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
