import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import { app } from 'electron'

/**
 * macOS screen capture through our own ScreenCaptureKit helper (native/mac/RecastCapture.swift).
 * It excludes every Recast window (control bar, camera bubble) from the recording, which
 * Chromium's capture can no longer do on macOS 15.4+.
 */
export function nativeHelperPath(): string | null {
  if (process.platform !== 'darwin') return null
  const p = app.isPackaged
    ? join(process.resourcesPath, 'recast-capture')
    : join(app.getAppPath(), 'native', 'bin', 'recast-capture')
  return existsSync(p) ? p : null
}

type HelperEvent = { event: string; [k: string]: unknown }

export class NativeScreenCapture {
  private proc: ChildProcessWithoutNullStreams | null = null
  private stopped: Promise<{ duration: number }> | null = null
  private listeners: ((e: HelperEvent) => void)[] = []
  private stderr = ''

  constructor(private helper: string) {}

  private on(fn: (e: HelperEvent) => void): () => void {
    this.listeners.push(fn)
    return () => {
      this.listeners = this.listeners.filter((l) => l !== fn)
    }
  }

  private waitFor(event: string, timeoutMs: number): Promise<HelperEvent> {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        off()
        reject(new Error(`native capture: no "${event}" after ${timeoutMs} ms ${this.stderr}`))
      }, timeoutMs)
      const off = this.on((e) => {
        if (e.event === event) {
          clearTimeout(timer)
          off()
          resolve(e)
        } else if (e.event === 'error') {
          clearTimeout(timer)
          off()
          reject(new Error(String(e.message)))
        }
      })
    })
  }

  /** Starts capturing; resolves once the first frame is written (the recording's time zero). */
  async start(opts: { displayId: string; out: string; fps: number; systemAudio?: string }, onStarted: () => void): Promise<void> {
    const args = ['--display', opts.displayId, '--out', opts.out, '--exclude-pid', String(process.pid), '--fps', String(opts.fps)]
    if (opts.systemAudio) args.push('--system-audio', opts.systemAudio)
    this.proc = spawn(this.helper, args, { stdio: ['pipe', 'pipe', 'pipe'] })
    this.proc.stderr.on('data', (d) => (this.stderr = (this.stderr + String(d)).slice(-2000)))
    createInterface({ input: this.proc.stdout }).on('line', (line) => {
      try {
        const e = JSON.parse(line) as HelperEvent
        if (e.event === 'started') onStarted()
        this.listeners.forEach((l) => l(e))
      } catch {
        // ignore non-JSON output
      }
    })
    const exited = new Promise<{ duration: number }>((resolve, reject) => {
      let duration = 0
      this.on((e) => {
        if (e.event === 'stopped') duration = Number(e.duration) || 0
      })
      this.proc!.on('exit', (code) => {
        if (code === 0) resolve({ duration })
        else reject(new Error(`native capture exited with ${code} ${this.stderr}`))
      })
    })
    exited.catch(() => undefined)
    this.stopped = exited
    await this.waitFor('started', 15000)
  }

  pause(): void {
    this.proc?.stdin.write('pause\n')
  }

  resume(): void {
    this.proc?.stdin.write('resume\n')
  }

  async stop(): Promise<{ duration: number }> {
    if (!this.proc || !this.stopped) return { duration: 0 }
    this.proc.stdin.write('stop\n')
    const timeout = new Promise<never>((_, reject) =>
      setTimeout(() => reject(new Error('native capture did not finish in time')), 20000)
    )
    try {
      return await Promise.race([this.stopped, timeout])
    } finally {
      if (this.proc.exitCode === null) this.proc.kill('SIGKILL')
    }
  }

  kill(): void {
    if (this.proc && this.proc.exitCode === null) {
      this.proc.stdin.end()
      setTimeout(() => this.proc?.exitCode === null && this.proc.kill('SIGKILL'), 3000)
    }
  }
}
