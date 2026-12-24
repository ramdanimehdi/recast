import { appendFile } from 'node:fs/promises'
import { performance } from 'node:perf_hooks'
import { screen, systemPreferences } from 'electron'
import type {
  ClickEvent,
  DisplayInfo,
  KeyEvent,
  MouseTrack,
  MoveSample,
  ScrollEvent
} from '@shared/types'

type TrackEvent =
  | { type: 'move'; v: MoveSample }
  | { type: 'click'; v: ClickEvent }
  | { type: 'scroll'; v: ScrollEvent }
  | { type: 'key'; v: KeyEvent }

const POLL_MS = 8 // ~120 Hz cursor sampling
const FLUSH_MS = 2000 // autosave cadence

/**
 * Records the mouse/keyboard track for one recording.
 *
 * Cursor position is polled through Electron's `screen` API (DIP coordinates, no special
 * permission, identical on Windows and Mac). Clicks, wheel and keys come from a global hook
 * (uiohook-napi), which on macOS needs the Accessibility permission. Positions of clicks are
 * read from the same `screen` API so every event shares one coordinate space.
 *
 * Every 2 seconds the new events are appended to an NDJSON file so an interrupted recording
 * can be recovered.
 */
export class InputTracker {
  private t0 = 0
  private pausedAt: number | null = null
  private pausedTotal = 0
  private timer: NodeJS.Timeout | null = null
  private flushTimer: NodeJS.Timeout | null = null
  private last: { x: number; y: number } | null = null
  private pendingFlush: TrackEvent[] = []
  private flushing: Promise<void> = Promise.resolve()
  private hook: typeof import('uiohook-napi') | null = null
  private running = false

  readonly moves: MoveSample[] = []
  readonly clicks: ClickEvent[] = []
  readonly scrolls: ScrollEvent[] = []
  readonly keys: KeyEvent[] = []
  hooksAvailable = false

  constructor(
    private display: DisplayInfo,
    private ndjsonPath: string,
    /** True over Recast's own floating windows: using them is not part of the demo. */
    private ignore: (p: { x: number; y: number }) => boolean = () => false
  ) {}

  /** Seconds since recording start, excluding paused time. */
  now(): number {
    if (!this.running && this.t0 === 0) return 0
    const ref = this.pausedAt ?? performance.now()
    return Math.max(0, (ref - this.t0 - this.pausedTotal) / 1000)
  }

  private norm(p: { x: number; y: number }): { x: number; y: number } {
    const b = this.display.bounds
    return {
      x: round4((p.x - b.x) / b.width),
      y: round4((p.y - b.y) / b.height)
    }
  }

  private push(e: TrackEvent): void {
    switch (e.type) {
      case 'move':
        this.moves.push(e.v)
        break
      case 'click':
        this.clicks.push(e.v)
        break
      case 'scroll':
        this.scrolls.push(e.v)
        break
      case 'key':
        this.keys.push(e.v)
        break
    }
    this.pendingFlush.push(e)
  }

  start(): void {
    this.t0 = performance.now()
    this.running = true
    this.sample(true)
    this.timer = setInterval(() => this.sample(false), POLL_MS)
    this.flushTimer = setInterval(() => void this.flush(), FLUSH_MS)
    this.startHooks()
  }

  private sample(force: boolean): void {
    if (this.pausedAt !== null) return
    const p = screen.getCursorScreenPoint()
    if (!force && this.last && this.last.x === p.x && this.last.y === p.y) return
    this.last = p
    const n = this.norm(p)
    this.push({ type: 'move', v: [round4(this.now()), n.x, n.y] })
  }

  private startHooks(): void {
    if (process.platform === 'darwin' && !systemPreferences.isTrustedAccessibilityClient(false)) {
      this.hooksAvailable = false
      return
    }
    try {
      // Loaded lazily: the native module must never take the app down if it fails.
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      const mod = require('uiohook-napi') as typeof import('uiohook-napi')
      const { uIOhook } = mod
      uIOhook.on('mousedown', (e) => {
        if (!this.running || this.pausedAt !== null) return
        const p = screen.getCursorScreenPoint()
        if (this.ignore(p)) return
        const n = this.norm(p)
        const button = e.button === 2 ? 'right' : e.button === 3 ? 'middle' : 'left'
        this.push({ type: 'click', v: { t: round4(this.now()), x: n.x, y: n.y, button } })
      })
      uIOhook.on('wheel', (e) => {
        if (!this.running || this.pausedAt !== null) return
        const p = screen.getCursorScreenPoint()
        if (this.ignore(p)) return
        const n = this.norm(p)
        this.push({
          type: 'scroll',
          v: {
            t: round4(this.now()),
            x: n.x,
            y: n.y,
            rotation: e.rotation,
            direction: e.direction === 4 ? 'horizontal' : 'vertical'
          }
        })
      })
      uIOhook.on('keydown', (e) => {
        if (!this.running || this.pausedAt !== null) return
        const modifiers: string[] = []
        if (e.ctrlKey) modifiers.push('ctrl')
        if (e.metaKey) modifiers.push('meta')
        if (e.altKey) modifiers.push('alt')
        const isShortcut = modifiers.length > 0
        if (isShortcut && e.shiftKey) modifiers.push('shift')
        // Privacy: plain typing keeps only its timing, never the key.
        const v: KeyEvent = isShortcut
          ? { t: round4(this.now()), kind: 'shortcut', keycode: e.keycode, modifiers }
          : { t: round4(this.now()), kind: 'type' }
        this.push({ type: 'key', v })
      })
      uIOhook.start()
      this.hook = mod
      this.hooksAvailable = true
    } catch (err) {
      console.warn('[recast] global input hook unavailable:', err)
      this.hooksAvailable = false
    }
  }

  pause(): void {
    if (this.pausedAt === null) this.pausedAt = performance.now()
  }

  resume(): void {
    if (this.pausedAt !== null) {
      this.pausedTotal += performance.now() - this.pausedAt
      this.pausedAt = null
    }
  }

  get paused(): boolean {
    return this.pausedAt !== null
  }

  /** Test hook: inject an event at the current time (used by the self-test only). */
  inject(e: { kind: 'click' | 'type'; x?: number; y?: number }): void {
    const t = round4(this.now())
    if (e.kind === 'click') {
      this.push({ type: 'click', v: { t, x: e.x ?? 0.5, y: e.y ?? 0.5, button: 'left' } })
    } else {
      this.push({ type: 'key', v: { t, kind: 'type' } })
    }
  }

  private flush(): Promise<void> {
    if (this.pendingFlush.length === 0) return this.flushing
    const batch = this.pendingFlush
    this.pendingFlush = []
    const text = batch.map((e) => JSON.stringify(e)).join('\n') + '\n'
    this.flushing = this.flushing.then(() => appendFile(this.ndjsonPath, text)).catch((err) => {
      console.error('[recast] mouse autosave failed', err)
    })
    return this.flushing
  }

  async stop(duration?: number): Promise<MouseTrack> {
    this.resume()
    this.sample(true)
    const end = duration ?? this.now()
    this.running = false
    if (this.timer) clearInterval(this.timer)
    if (this.flushTimer) clearInterval(this.flushTimer)
    if (this.hook) {
      try {
        this.hook.uIOhook.removeAllListeners()
        this.hook.uIOhook.stop()
      } catch (err) {
        console.warn('[recast] failed to stop input hook', err)
      }
      this.hook = null
    }
    await this.flush()
    return buildTrack(this.display, this.hooksAvailable, end, this.moves, this.clicks, this.scrolls, this.keys)
  }
}

export function buildTrack(
  display: DisplayInfo,
  hooksAvailable: boolean,
  duration: number,
  moves: MoveSample[],
  clicks: ClickEvent[],
  scrolls: ScrollEvent[],
  keys: KeyEvent[]
): MouseTrack {
  return { version: 1, display, hooksAvailable, duration, moves, clicks, scrolls, keys }
}

/** Rebuilds a track from the NDJSON autosave of an interrupted recording. */
export function trackFromNdjson(
  display: DisplayInfo,
  text: string,
  duration: number
): MouseTrack {
  const moves: MoveSample[] = []
  const clicks: ClickEvent[] = []
  const scrolls: ScrollEvent[] = []
  const keys: KeyEvent[] = []
  for (const line of text.split('\n')) {
    if (!line.trim()) continue
    try {
      const e = JSON.parse(line) as TrackEvent
      if (e.type === 'move') moves.push(e.v)
      else if (e.type === 'click') clicks.push(e.v)
      else if (e.type === 'scroll') scrolls.push(e.v)
      else if (e.type === 'key') keys.push(e.v)
    } catch {
      // A torn last line after a crash is expected; skip it.
    }
  }
  return buildTrack(display, clicks.length > 0 || keys.length > 0, duration, moves, clicks, scrolls, keys)
}

function round4(n: number): number {
  return Math.round(n * 10000) / 10000
}
