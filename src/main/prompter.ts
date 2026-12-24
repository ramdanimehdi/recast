import { BrowserWindow } from 'electron'
import type { DisplayInfo } from '@shared/types'

const HEIGHT = 236

/**
 * The teleprompter: the coach's script at the top centre of the screen, right under the built-in
 * camera so the eyes stay on it. Like the other floating windows it is never part of the
 * recording. It takes no keyboard focus, so typing keeps going to the app being explained.
 */
export class Prompter {
  readonly win: BrowserWindow

  constructor(display: DisplayInfo, load: (win: BrowserWindow) => void, webPreferences: Electron.WebPreferences) {
    const b = display.bounds
    const width = Math.round(Math.min(720, b.width * 0.55))
    this.win = new BrowserWindow({
      x: Math.round(b.x + (b.width - width) / 2),
      y: b.y + 28,
      width,
      height: HEIGHT,
      frame: false,
      transparent: true,
      resizable: false,
      movable: true,
      focusable: false,
      acceptFirstMouse: true,
      alwaysOnTop: true,
      skipTaskbar: true,
      fullscreenable: false,
      hasShadow: false,
      show: false,
      // a panel can be clicked without bringing Recast in front of the recorded app
      ...(process.platform === 'darwin' ? { type: 'panel' } : {}),
      webPreferences
    })
    this.win.setAlwaysOnTop(true, 'screen-saver')
    this.win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true })
    this.win.setContentProtection(true)
    load(this.win)
  }

  /** Where the control bar goes so it does not cover the script. */
  static readonly SPACE = HEIGHT + 4

  show(): void {
    this.win.showInactive()
  }

  send(channel: string, ...args: unknown[]): void {
    if (!this.win.isDestroyed()) this.win.webContents.send(channel, ...args)
  }

  close(): void {
    if (!this.win.isDestroyed()) this.win.destroy()
  }
}
