import { existsSync } from 'node:fs'
import { mkdir, open, readdir, readFile, rm, writeFile, type FileHandle } from 'node:fs/promises'
import { join, resolve, sep } from 'node:path'
import { app } from 'electron'
import { defaultKeyframe } from '@shared/camera'
import { getStyle } from '@shared/styles'
import type {
  CameraKeyframe,
  CameraSettings,
  DisplayInfo,
  MouseTrack,
  Project,
  RecordingOptions,
  SessionStatus,
  SessionSummary
} from '@shared/types'
import { trackFromNdjson } from './input-tracker'
import { remux } from './remux'

/**
 * A session is one recording, stored as a folder (local-first, nothing leaves the machine):
 *
 *   session.json      status + capture options
 *   screen.raw.webm   screen video as it is being recorded (appended every 2 s)
 *   mic.raw.webm      microphone audio, separate track (appended every 2 s)
 *   camera.raw.webm   camera video, separate track (appended every 2 s)
 *   system.raw.webm   the computer's own sound, when asked for (Windows; on macOS the native
 *                     helper writes system.raw.mov on the screen's time line)
 *   camera-layout.json  where the camera bubble was over time (autosaved)
 *   mouse.ndjson      mouse/keyboard events (appended every 2 s)
 *   (on macOS the screen is written by the native helper as screen.raw.mov, fragmented every 2 s)
 *   ── after finishing ──
 *   screen.mp4        indexed copy of the screen video (no re-encode)
 *   mic.webm          indexed copy of the microphone
 *   mouse.json        the full mouse track
 *   project.json      editor state (zooms, style, aspect, export settings)
 */

export type TrackName = 'screen' | 'mic' | 'camera' | 'system'

interface SessionMeta {
  id: string
  name: string
  createdAt: string
  status: SessionStatus
  options: RecordingOptions
  display: DisplayInfo
  duration?: number
  error?: string
  /** Seconds each track started after the screen. */
  offsets?: { mic: number; camera: number; system?: number }
}

export function recordingsRoot(): string {
  return join(app.getPath('videos'), 'Recast')
}

export function sessionDir(id: string): string {
  const root = resolve(recordingsRoot())
  const dir = resolve(root, id)
  if (!dir.startsWith(root + sep)) throw new Error('invalid session id')
  return dir
}

function newId(): string {
  const d = new Date()
  const p = (n: number): string => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}_${p(d.getHours())}-${p(d.getMinutes())}-${p(d.getSeconds())}`
}

async function writeMeta(meta: SessionMeta): Promise<void> {
  await writeFile(join(sessionDir(meta.id), 'session.json'), JSON.stringify(meta, null, 2))
}

async function readMeta(id: string): Promise<SessionMeta> {
  return JSON.parse(await readFile(join(sessionDir(id), 'session.json'), 'utf8')) as SessionMeta
}

export class ActiveSession {
  private writers = new Map<TrackName, { fh: FileHandle; queue: Promise<void> }>()

  private constructor(public meta: SessionMeta) {}

  get dir(): string {
    return sessionDir(this.meta.id)
  }

  static async create(options: RecordingOptions, display: DisplayInfo): Promise<ActiveSession> {
    let id = newId()
    while (existsSync(join(recordingsRoot(), id))) id += '-1'
    await mkdir(join(recordingsRoot(), id), { recursive: true })
    const meta: SessionMeta = {
      id,
      name: `تسجيل ${new Date().toLocaleString('ar', { dateStyle: 'medium', timeStyle: 'short' })}`,
      createdAt: new Date().toISOString(),
      status: 'recording',
      options,
      display
    }
    await writeMeta(meta)
    return new ActiveSession(meta)
  }

  /** Appends a recorder chunk. Writes to one track are strictly sequential. */
  async appendChunk(track: TrackName, data: Uint8Array): Promise<void> {
    let w = this.writers.get(track)
    if (!w) {
      const fh = await open(join(this.dir, `${track}.raw.webm`), 'a')
      w = { fh, queue: Promise.resolve() }
      this.writers.set(track, w)
    }
    const writer = w
    writer.queue = writer.queue.then(async () => {
      await writer.fh.write(data)
      await writer.fh.datasync().catch(() => undefined)
    })
    return writer.queue
  }

  async update(patch: Partial<SessionMeta>): Promise<void> {
    Object.assign(this.meta, patch)
    await writeMeta(this.meta)
  }

  async closeWriters(): Promise<void> {
    for (const w of this.writers.values()) {
      await w.queue.catch(() => undefined)
      await w.fh.close()
    }
    this.writers.clear()
  }

  async discard(): Promise<void> {
    await this.closeWriters()
    await rm(this.dir, { recursive: true, force: true })
  }
}

/** Turns raw recorded files into an editable project. Also used to recover interrupted recordings. */
export async function finalizeSession(
  id: string,
  mouse: MouseTrack | null,
  onProgress?: (msg: string) => void
): Promise<Project> {
  const dir = sessionDir(id)
  const meta = await readMeta(id)
  meta.status = 'processing'
  await writeMeta(meta)

  try {
    onProgress?.('تجهيز فيديو الشاشة…')
    const rawScreen = ['screen.raw.mov', 'screen.raw.webm'].map((f) => join(dir, f)).find((f) => existsSync(f))
    if (!rawScreen) throw new Error('لا يوجد فيديو شاشة في هذا التسجيل')
    const screen = await remux(rawScreen, join(dir, 'screen'))
    if (!screen.width || !screen.height) throw new Error('فيديو الشاشة لا يحتوي على صورة')

    let micFile: string | null = null
    const rawMic = join(dir, 'mic.raw.webm')
    if (existsSync(rawMic)) {
      onProgress?.('تجهيز الصوت…')
      try {
        const mic = await remux(rawMic, join(dir, 'mic'))
        micFile = mic.file
      } catch (err) {
        console.warn('[recast] mic remux failed, continuing without audio', err)
      }
    }

    let systemFile: string | null = null
    let systemOffset = 0
    const rawSystem = ['system.raw.mov', 'system.raw.webm'].map((f) => join(dir, f)).find((f) => existsSync(f))
    if (rawSystem) {
      onProgress?.('تجهيز صوت الجهاز…')
      try {
        const sys = await remux(rawSystem, join(dir, 'system'))
        if (sys.duration > 0) {
          systemFile = sys.file
          // the Mac helper writes it on the screen's own time line; a recorder track has an offset
          systemOffset = rawSystem.endsWith('.mov') ? 0 : (meta.offsets?.system ?? 0)
        }
      } catch (err) {
        console.warn('[recast] system audio remux failed, continuing without it', err)
      }
    }

    let cameraFile: string | null = null
    const rawCamera = join(dir, 'camera.raw.webm')
    if (existsSync(rawCamera)) {
      onProgress?.('تجهيز الكاميرا…')
      try {
        const cam = await remux(rawCamera, join(dir, 'camera'))
        if (cam.width) cameraFile = cam.file
      } catch (err) {
        console.warn('[recast] camera remux failed, continuing without camera', err)
      }
    }

    if (!mouse) {
      const nd = join(dir, 'mouse.ndjson')
      const text = existsSync(nd) ? await readFile(nd, 'utf8') : ''
      mouse = trackFromNdjson(meta.display, text, screen.duration)
    }
    mouse.duration = screen.duration
    await writeFile(join(dir, 'mouse.json'), JSON.stringify(mouse))

    const style = getStyle(meta.options.styleId)
    const project: Project = {
      version: 1,
      id,
      name: meta.name,
      createdAt: meta.createdAt,
      duration: screen.duration,
      media: {
        screen: screen.file.slice(dir.length + 1),
        mic: micFile ? micFile.slice(dir.length + 1) : null,
        micOffset: meta.offsets?.mic ?? 0,
        system: systemFile ? systemFile.slice(dir.length + 1) : null,
        systemOffset
      },
      camera: cameraFile ? await cameraSettings(dir, cameraFile.slice(dir.length + 1), meta) : null,
      videoSize: { width: screen.width, height: screen.height },
      aspect: '16:9',
      style,
      zooms: [],
      autoZoomGenerated: false,
      export: { resolution: 1080, fps: meta.options.fps }
    }
    await writeFile(join(dir, 'project.json'), JSON.stringify(project, null, 2))

    // Raw files are only an intermediate safety net; the indexed copies replace them.
    await rm(rawScreen, { force: true })
    if (micFile) await rm(rawMic, { force: true })
    if (cameraFile) await rm(rawCamera, { force: true })
    if (systemFile && rawSystem) await rm(rawSystem, { force: true })

    meta.status = 'ready'
    meta.duration = screen.duration
    await writeMeta(meta)
    return project
  } catch (err) {
    meta.status = 'failed'
    meta.error = String(err)
    await writeMeta(meta)
    throw err
  }
}

export async function listSessions(activeId: string | null): Promise<SessionSummary[]> {
  const root = recordingsRoot()
  if (!existsSync(root)) return []
  const out: SessionSummary[] = []
  for (const entry of await readdir(root, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue
    try {
      const meta = await readMeta(entry.name)
      let status = meta.status
      // A session still marked as recording/processing that is not the live one was interrupted.
      if ((status === 'recording' || status === 'processing') && meta.id !== activeId) {
        status = 'interrupted'
      }
      out.push({
        id: meta.id,
        name: meta.name,
        createdAt: meta.createdAt,
        status,
        duration: meta.duration ?? 0,
        dir: sessionDir(meta.id)
      })
    } catch {
      // not a Recast session folder
    }
  }
  return out.sort((a, b) => b.createdAt.localeCompare(a.createdAt))
}

/** Renames a recording (the list and, when it was finished, the editor's project). */
export async function renameSession(id: string, name: string): Promise<void> {
  const clean = name.replace(/\s+/g, ' ').trim().slice(0, 120)
  if (!clean) throw new Error('الاسم فارغ')
  const meta = await readMeta(id)
  meta.name = clean
  await writeMeta(meta)
  const pj = join(sessionDir(id), 'project.json')
  if (existsSync(pj)) {
    const project = JSON.parse(await readFile(pj, 'utf8')) as Project
    project.name = clean
    await saveProject(project)
  }
}

export async function loadProject(id: string): Promise<{ project: Project; mouse: MouseTrack }> {
  const dir = sessionDir(id)
  const project = JSON.parse(await readFile(join(dir, 'project.json'), 'utf8')) as Project
  const mouse = JSON.parse(await readFile(join(dir, 'mouse.json'), 'utf8')) as MouseTrack
  return { project, mouse }
}

export async function saveProject(project: Project): Promise<void> {
  const dir = sessionDir(project.id)
  const tmp = join(dir, 'project.json.tmp')
  await writeFile(tmp, JSON.stringify(project, null, 2))
  const { rename } = await import('node:fs/promises')
  await rename(tmp, join(dir, 'project.json'))
}

async function cameraSettings(dir: string, file: string, meta: SessionMeta): Promise<CameraSettings> {
  let keyframes: CameraKeyframe[] = []
  try {
    keyframes = JSON.parse(await readFile(join(dir, 'camera-layout.json'), 'utf8')) as CameraKeyframe[]
  } catch {
    // no bubble layout (e.g. recovered or self-test): use the default corner
  }
  if (keyframes.length === 0) keyframes = [defaultKeyframe(meta.options.cameraShape ?? 'circle')]
  keyframes.sort((a, b) => a.t - b.t)
  keyframes[0] = { ...keyframes[0], t: 0 }
  return {
    file,
    offset: meta.offsets?.camera ?? 0,
    enabled: true,
    mirror: true,
    background: meta.options.cameraBackground ?? 'original',
    presetId: meta.options.cameraPreset ?? 'studio',
    imageFile: null,
    sensitivity: 0.5,
    softness: 0.2,
    keyframes
  }
}
