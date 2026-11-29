import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { BrowserWindow } from 'electron'
import { CAMERA_SHAPES, DEFAULT_CAMERA_SIZE } from '@shared/camera'
import type { BubbleState, CameraKeyframe, CameraShape, DisplayInfo } from '@shared/types'

const MIN_H = 110

/**
 * The live camera bubble shown on screen while recording. The coach drags it with the mouse,
 * resizes it (corner grip or scroll wheel) and switches its shape; every change is logged as a
 * keyframe so the editor reproduces the same moves. The bubble window itself is excluded from
 * the screen capture, and the camera is recorded separately in full quality.
 */
export class CameraBubble {
  readonly win: BrowserWindow
  readonly keyframes: CameraKeyframe[] = []
  private shape: CameraShape
  private lastLog = 0
  private saveTimer: NodeJS.Timeout | null = null

  constructor(
    private display: DisplayInfo,
    private state: BubbleState,
    private now: () => number,
    private layoutFile: string,
    load: (win: BrowserWindow) => void,
    webPreferences: Electron.WebPreferences
  ) {
    this.shape = state.shape
    const { w, h } = this.sizeFor(this.shape, DEFAULT_CAMERA_SIZE[this.shape] * this.minSide)
    const b = display.bounds
    const margin = Math.round(Math.min(b.width, b.height) * 0.04)
    this.win = new BrowserWindow({
      x: b.x + margin,
      y: b.y + b.height - h - margin,
      width: w,
      height: h,
      frame: false,
      transparent: true,
      resizable: false,
      movable: true,
      alwaysOnTop: true,
      skipTaskbar: true,
      fullscreenable: false,
      hasShadow: false,
      show: false,
      webPreferences
    })
    this.win.setAlwaysOnTop(true, 'screen-saver')
    this.win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true })
    this.win.setContentProtection(true)
    this.win.on('move', () => this.log(false))
    this.win.on('moved', () => this.log(true))
    this.win.on('resize', () => this.log(false))
    this.win.webContents.on('did-finish-load', () => this.push())
    load(this.win)
    this.log(true)
  }

  private get minSide(): number {
    return Math.min(this.display.bounds.width, this.display.bounds.height)
  }

  private sizeFor(shape: CameraShape, height: number): { w: number; h: number } {
    const h = Math.round(Math.max(MIN_H, Math.min(this.display.bounds.height * 0.8, height)))
    return { w: Math.round(h * CAMERA_SHAPES[shape].aspect), h }
  }

  show(): void {
    this.win.showInactive()
  }

  private push(): void {
    this.win.webContents.send('bubble:state', { ...this.state, shape: this.shape })
  }

  /** Resize keeping the bubble's centre in place. */
  resize(height: number): void {
    const [x, y] = this.win.getPosition()
    const [w0, h0] = this.win.getSize()
    const { w, h } = this.sizeFor(this.shape, height)
    const b = this.display.bounds
    const nx = Math.round(Math.max(b.x, Math.min(b.x + b.width - w, x + w0 / 2 - w / 2)))
    const ny = Math.round(Math.max(b.y, Math.min(b.y + b.height - h, y + h0 / 2 - h / 2)))
    this.win.setBounds({ x: nx, y: ny, width: w, height: h })
    this.log(true)
  }

  /** Move the bubble (top-left corner, screen points), kept fully on the recorded display. */
  moveTo(x: number, y: number): void {
    const [w, h] = this.win.getSize()
    const b = this.display.bounds
    const nx = Math.round(Math.max(b.x, Math.min(b.x + b.width - w, x)))
    const ny = Math.round(Math.max(b.y, Math.min(b.y + b.height - h, y)))
    this.win.setPosition(nx, ny)
  }

  setShape(shape: CameraShape): void {
    this.shape = shape
    const [, h] = this.win.getSize()
    this.resize(shape === 'cutout' || shape === 'portrait' ? Math.max(h, h * 1.2) : h)
    this.push()
    this.log(true)
  }

  /** Records where the bubble is now (throttled while dragging). */
  private log(force: boolean): void {
    const t = Math.round(this.now() * 1000) / 1000
    if (!force && t - this.lastLog < 0.08) return
    this.lastLog = t
    const [x, y] = this.win.getPosition()
    const [w, h] = this.win.getSize()
    const b = this.display.bounds
    const kf: CameraKeyframe = {
      t,
      x: round4((x - b.x + w / 2) / b.width),
      y: round4((y - b.y + h / 2) / b.height),
      size: round4(h / this.minSide),
      shape: this.shape
    }
    const last = this.keyframes[this.keyframes.length - 1]
    if (last && last.t === kf.t) this.keyframes[this.keyframes.length - 1] = kf
    else this.keyframes.push(kf)
    this.scheduleSave()
  }

  /** Autosave the layout so an interrupted recording keeps the camera moves. */
  private scheduleSave(): void {
    if (this.saveTimer) return
    this.saveTimer = setTimeout(() => {
      this.saveTimer = null
      void writeFile(this.layoutFile, JSON.stringify(this.keyframes)).catch(() => undefined)
    }, 1000)
  }

  async close(): Promise<CameraKeyframe[]> {
    if (this.saveTimer) clearTimeout(this.saveTimer)
    await writeFile(this.layoutFile, JSON.stringify(this.keyframes)).catch(() => undefined)
    if (!this.win.isDestroyed()) this.win.destroy()
    return this.keyframes
  }
}

export function layoutPath(dir: string): string {
  return join(dir, 'camera-layout.json')
}

function round4(n: number): number {
  return Math.round(n * 10000) / 10000
}
