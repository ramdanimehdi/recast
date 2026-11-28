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

/** Captures the chosen screen at its native pixel size (Retina included). */
export async function getScreenStream(display: DisplayInfo, fps: number): Promise<MediaStream> {
  const stream = await navigator.mediaDevices.getDisplayMedia({
    audio: false,
    video: {
      width: { ideal: display.pixelWidth, max: display.pixelWidth },
      height: { ideal: display.pixelHeight, max: display.pixelHeight },
      frameRate: { ideal: fps, max: fps }
    }
  })
  return stream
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

type Track = 'screen' | 'mic'

/**
 * Records the screen and the microphone as two separate files. Every 2 seconds the
 * recorded chunk is handed to the main process and appended to disk, so a crash loses
 * at most ~2 s.
 */
export class Recorder {
  private recorders: { track: Track; rec: MediaRecorder; stream: MediaStream }[] = []
  private writes: Record<Track, Promise<void>> = { screen: Promise.resolve(), mic: Promise.resolve() }
  private writeError: unknown = null
  private startTime = 0
  private pausedAt = 0
  private pausedTotal = 0
  readonly videoMime = pickVideoMime()

  constructor(
    private screen: MediaStream,
    private mic: MediaStream | null,
    private fps: number
  ) {}

  get screenSettings(): MediaTrackSettings {
    return this.screen.getVideoTracks()[0]?.getSettings() ?? {}
  }

  start(onStarted: () => void): void {
    const s = this.screenSettings
    const w = s.width ?? 1920
    const h = s.height ?? 1080
    const screenRec = new MediaRecorder(this.screen, {
      mimeType: this.videoMime,
      videoBitsPerSecond: recordingBitrate(w, h, this.fps)
    })
    this.recorders.push({ track: 'screen', rec: screenRec, stream: this.screen })
    if (this.mic) {
      const micRec = new MediaRecorder(this.mic, { mimeType: 'audio/webm;codecs=opus', audioBitsPerSecond: 160_000 })
      this.recorders.push({ track: 'mic', rec: micRec, stream: this.mic })
    }
    for (const { track, rec } of this.recorders) {
      rec.ondataavailable = (e) => {
        if (e.data.size === 0) return
        const blob = e.data
        this.writes[track] = this.writes[track].then(async () => {
          try {
            const buf = new Uint8Array(await blob.arrayBuffer())
            await window.recast.rec.chunk(track, buf)
          } catch (err) {
            this.writeError = err
          }
        })
      }
    }
    screenRec.onstart = () => {
      this.startTime = performance.now()
      onStarted()
    }
    // Start the mic first so it is never later than the screen.
    for (const { rec } of [...this.recorders].reverse()) rec.start(2000)
  }

  pause(): void {
    if (this.pausedAt) return
    this.pausedAt = performance.now()
    for (const { rec } of this.recorders) if (rec.state === 'recording') rec.pause()
  }

  resume(): void {
    if (!this.pausedAt) return
    this.pausedTotal += performance.now() - this.pausedAt
    this.pausedAt = 0
    for (const { rec } of this.recorders) if (rec.state === 'paused') rec.resume()
  }

  /** Recorded duration in seconds, pauses excluded. */
  elapsed(): number {
    const ref = this.pausedAt || performance.now()
    return Math.max(0, (ref - this.startTime - this.pausedTotal) / 1000)
  }

  /** Stops both recorders and waits until every chunk is on disk. Returns the duration. */
  async stop(): Promise<number> {
    const duration = this.elapsed()
    await Promise.all(
      this.recorders.map(
        ({ rec }) =>
          new Promise<void>((resolve) => {
            if (rec.state === 'inactive') return resolve()
            rec.addEventListener('stop', () => resolve(), { once: true })
            rec.stop()
          })
      )
    )
    // ondataavailable for the final chunk fires before 'stop'; let the queued writes finish.
    await Promise.all([this.writes.screen, this.writes.mic])
    this.release()
    if (this.writeError) throw this.writeError
    return duration
  }

  release(): void {
    for (const { stream } of this.recorders) stream.getTracks().forEach((t) => t.stop())
    this.screen.getTracks().forEach((t) => t.stop())
    this.mic?.getTracks().forEach((t) => t.stop())
  }
}
