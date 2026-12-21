import type { DisplayInfo } from '@shared/types'

const VIDEO_MIME_CANDIDATES = [
  'video/webm;codecs=h264', // hardware encoder on most machines → light on the CPU
  'video/webm;codecs=avc1',
  'video/webm;codecs=vp9',
  'video/webm;codecs=vp8',
  'video/webm'
]

export function pickVideoMime(): string {
  return VIDEO_MIME_CANDIDATES.find((m) => MediaRecorder.isTypeSupported(m)) ?? 'video/webm'
}

/** Generous bitrate so small text survives: ~0.1 bit per pixel per frame, 8–80 Mbps. */
export function recordingBitrate(width: number, height: number, fps: number): number {
  return Math.round(Math.min(80e6, Math.max(8e6, width * height * fps * 0.1)))
}

/** Captures the chosen screen at its native pixel size (Retina included). Used on Windows and as the Mac fallback. */
export async function getScreenStream(display: DisplayInfo, fps: number, withSound = false): Promise<MediaStream> {
  return navigator.mediaDevices.getDisplayMedia({
    // the computer's own sound (Windows: loopback, granted by the main process)
    audio: withSound
      ? { echoCancellation: false, noiseSuppression: false, autoGainControl: false }
      : false,
    video: {
      width: { ideal: display.pixelWidth, max: display.pixelWidth },
      height: { ideal: display.pixelHeight, max: display.pixelHeight },
      frameRate: { ideal: fps, max: fps }
    }
  })
}

export async function getMicStream(deviceId: string): Promise<MediaStream> {
  return navigator.mediaDevices.getUserMedia({
    audio: {
      deviceId: { exact: deviceId },
      noiseSuppression: true, // basic noise reduction
      autoGainControl: true, // keeps the voice level even
      echoCancellation: false,
      channelCount: 1,
      sampleRate: 48000
    },
    video: false
  })
}

export async function getCameraStream(deviceId: string): Promise<MediaStream> {
  return navigator.mediaDevices.getUserMedia({
    audio: false,
    video: {
      deviceId: { exact: deviceId },
      // Full HD when the camera has it: the cut-out and portrait shapes show the coach large
      width: { ideal: 1920 },
      height: { ideal: 1080 },
      frameRate: { ideal: 30 }
    }
  })
}

export type TrackName = 'screen' | 'mic' | 'camera' | 'system'

/**
 * Records one stream to its own file. Every 2 seconds the recorded chunk is handed to the
 * main process and appended to disk, so a crash loses at most ~2 s.
 */
export class TrackRecorder {
  private rec!: MediaRecorder
  private writes: Promise<void> = Promise.resolve()
  private writeError: unknown = null
  private bytes = 0
  private candidate = 0
  private onStarted?: () => void
  private paused = false

  /**
   * @param mimeTypes formats to try in order. Some encoders (e.g. H.264 for a camera on some
   *   Macs) start without error but produce empty data; the next format is then used.
   */
  constructor(
    readonly track: TrackName,
    readonly stream: MediaStream,
    private mimeTypes: string[],
    private bitsPerSecond: { video?: number; audio?: number }
  ) {
    this.mimeTypes = mimeTypes.filter((m) => MediaRecorder.isTypeSupported(m))
    if (this.mimeTypes.length === 0) this.mimeTypes = ['']
    this.create()
  }

  get mimeType(): string {
    return this.mimeTypes[this.candidate]
  }

  private create(): void {
    const mimeType = this.mimeTypes[this.candidate]
    this.rec = new MediaRecorder(this.stream, {
      ...(mimeType ? { mimeType } : {}),
      videoBitsPerSecond: this.bitsPerSecond.video,
      audioBitsPerSecond: this.bitsPerSecond.audio
    })
    const rec = this.rec
    rec.ondataavailable = (e) => {
      if (rec !== this.rec) return
      if (e.data.size === 0) {
        // Nothing written yet and this format gives nothing: switch format and start again.
        if (this.bytes === 0 && rec.state === 'recording' && this.candidate < this.mimeTypes.length - 1) {
          console.warn(`[recast] ${this.track}: ${this.mimeType} produced no data, trying the next format`)
          this.candidate++
          rec.ondataavailable = null
          rec.onstart = null
          rec.stop()
          this.create()
          this.start(this.onStarted)
        }
        return
      }
      this.bytes += e.data.size
      const blob = e.data
      this.writes = this.writes.then(async () => {
        try {
          await window.recast.rec.chunk(this.track, new Uint8Array(await blob.arrayBuffer()))
        } catch (err) {
          this.writeError = err
        }
      })
    }
  }

  start(onStarted?: () => void): void {
    this.onStarted = onStarted
    this.rec.onstart = () => onStarted?.()
    this.rec.start(2000)
    if (this.paused) this.rec.pause()
  }

  pause(): void {
    this.paused = true
    if (this.rec.state === 'recording') this.rec.pause()
  }

  resume(): void {
    this.paused = false
    if (this.rec.state === 'paused') this.rec.resume()
  }

  /** Stops and waits until every chunk is on disk. */
  async stop(): Promise<void> {
    const rec = this.rec
    await new Promise<void>((resolve) => {
      if (rec.state === 'inactive') return resolve()
      rec.addEventListener('stop', () => resolve(), { once: true })
      rec.stop()
    })
    // ondataavailable for the final chunk fires before 'stop'; let the queued writes finish.
    await this.writes
    this.release()
    if (this.writeError) throw this.writeError
    if (this.bytes === 0) console.warn(`[recast] ${this.track}: recorded no data`)
  }

  release(): void {
    this.stream.getTracks().forEach((t) => t.stop())
  }
}

export function screenRecorder(stream: MediaStream, fps: number): TrackRecorder {
  const s = stream.getVideoTracks()[0]?.getSettings() ?? {}
  return new TrackRecorder('screen', stream, VIDEO_MIME_CANDIDATES, {
    video: recordingBitrate(s.width ?? 1920, s.height ?? 1080, fps)
  })
}

/** The computer's sound, kept apart from the screen video so the editor can set its level. */
export function systemRecorder(stream: MediaStream): TrackRecorder {
  return new TrackRecorder('system', stream, ['audio/webm;codecs=opus', 'audio/webm'], { audio: 192_000 })
}

export function micRecorder(stream: MediaStream): TrackRecorder {
  return new TrackRecorder('mic', stream, ['audio/webm;codecs=opus', 'audio/webm'], { audio: 160_000 })
}

/** Camera: VP8 first — H.264 recording of a webcam can silently produce empty files on some Macs. */
export function cameraRecorder(stream: MediaStream): TrackRecorder {
  const s = stream.getVideoTracks()[0]?.getSettings() ?? {}
  const pixels = (s.width ?? 1280) * (s.height ?? 720)
  return new TrackRecorder('camera', stream, ['video/webm;codecs=vp8', 'video/webm;codecs=vp9', 'video/webm'], {
    // ~6 Mbps at 720p, ~12 Mbps at 1080p
    video: Math.round(Math.min(14e6, Math.max(6e6, pixels * 30 * 0.2)))
  })
}

/** Wall-clock duration with pauses removed (used when the screen is recorded in the renderer). */
export class PausableClock {
  private start = 0
  private pausedAt = 0
  private pausedTotal = 0
  begin(): void {
    this.start = performance.now()
  }
  pause(): void {
    if (!this.pausedAt) this.pausedAt = performance.now()
  }
  resume(): void {
    if (!this.pausedAt) return
    this.pausedTotal += performance.now() - this.pausedAt
    this.pausedAt = 0
  }
  elapsed(): number {
    if (!this.start) return 0
    const ref = this.pausedAt || performance.now()
    return Math.max(0, (ref - this.start - this.pausedTotal) / 1000)
  }
}
