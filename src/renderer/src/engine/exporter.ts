import {
  ALL_FORMATS,
  AudioBufferSink,
  AudioBufferSource,
  CanvasSource,
  canEncodeVideo,
  getFirstEncodableAudioCodec,
  Input,
  Mp4OutputFormat,
  Output,
  Quality,
  StreamTarget,
  UrlSource,
  VideoSampleSink,
  type StreamTargetChunk,
  type VideoSample
} from 'mediabunny'
import type { MouseTrack, Project } from '@shared/types'
import { buildFocusTrack, viewportAt } from './camera'
import { computeLayout, drawComposite, frameAspectFor, outputSize } from './compositor'
import { mediaUrl } from '@/lib/media'

export interface ExportProgress {
  frame: number
  totalFrames: number
  /** 0..1 */
  progress: number
  fps: number
}

export interface ExportResult {
  path: string
  width: number
  height: number
  videoCodec: string
  audioCodec: string | null
  seconds: number
  warnings: string[]
}

/**
 * High bitrate on purpose: screen text needs it to stay sharp after platforms re-encode.
 * ~0.25 bit/pixel/frame at 30 fps, capped for 4K60.
 */
export function targetBitrate(width: number, height: number, fps: number): number {
  const bpp = fps > 30 ? 0.18 : 0.25
  return Math.round(Math.min(90e6, Math.max(8e6, width * height * fps * bpp)))
}

export class ExportCancelled extends Error {
  constructor() {
    super('cancelled')
  }
}

/**
 * Renders the project to an MP4 (H.264 + AAC) using WebCodecs (hardware encoder when available:
 * VideoToolbox on Mac, Media Foundation → NVENC / QuickSync / AMF on Windows).
 * Every output frame is composited with the same code as the editor preview.
 */
export async function exportProject(
  project: Project,
  mouse: MouseTrack,
  outPath: string,
  onProgress: (p: ExportProgress) => void,
  signal?: AbortSignal
): Promise<ExportResult> {
  const startedAt = performance.now()
  const warnings: string[] = []
  const { fps, resolution } = project.export
  const { width: W, height: H } = outputSize(project.aspect, resolution)
  const srcW = project.videoSize.width
  const srcH = project.videoSize.height

  // ── source video ──
  const input = new Input({ formats: ALL_FORMATS, source: new UrlSource(mediaUrl(project.id, project.media.screen)) })
  const videoTrack = await input.getPrimaryVideoTrack()
  if (!videoTrack) throw new Error('لا يوجد مسار فيديو في التسجيل')
  const sink = new VideoSampleSink(videoTrack)
  const duration = project.duration

  // ── audio (separate mic file) ──
  let micInput: Input | null = null
  let audioSink: AudioBufferSink | null = null
  let audioCodec: string | null = null
  if (project.media.mic) {
    micInput = new Input({ formats: ALL_FORMATS, source: new UrlSource(mediaUrl(project.id, project.media.mic)) })
    const at = await micInput.getPrimaryAudioTrack()
    if (at) {
      const channels = await at.getNumberOfChannels()
      const sampleRate = await at.getSampleRate()
      audioCodec = await getFirstEncodableAudioCodec(['aac', 'opus'], { numberOfChannels: channels, sampleRate })
      if (audioCodec) {
        audioSink = new AudioBufferSink(at)
        if (audioCodec !== 'aac') warnings.push('ترميز AAC غير متاح، تم استخدام Opus للصوت')
      } else {
        warnings.push('لا يمكن ترميز الصوت على هذا الجهاز — تم التصدير بلا صوت')
      }
    }
  }

  // ── output ──
  if (!(await canEncodeVideo('avc', { width: W, height: H }))) {
    throw new Error(`هذا الجهاز لا يدعم ترميز H.264 بدقة ${W}×${H}`)
  }
  const canvas = new OffscreenCanvas(W, H)
  const ctx = canvas.getContext('2d', { alpha: false })
  if (!ctx) throw new Error('تعذر إنشاء لوحة الرسم')

  const fileId = await window.recast.exporter.open(outPath)
  let writeError: unknown = null
  const writable = new WritableStream<StreamTargetChunk>({
    async write(chunk) {
      try {
        await window.recast.exporter.write(fileId, chunk.position, chunk.data)
      } catch (err) {
        writeError = err
        throw err
      }
    }
  })
  const output = new Output({
    format: new Mp4OutputFormat({ fastStart: false }),
    target: new StreamTarget(writable, { chunked: true, chunkSize: 8 * 1024 * 1024 })
  })
  const bitrate = targetBitrate(W, H, fps)
  const videoSource = new CanvasSource(canvas, {
    codec: 'avc',
    quality: new Quality({ bitrate }),
    keyFrameInterval: 2,
    hardwareAcceleration: 'prefer-hardware',
    latencyMode: 'quality'
  })
  output.addVideoTrack(videoSource, { frameRate: fps })
  let audioSource: AudioBufferSource | null = null
  if (audioSink && audioCodec) {
    audioSource = new AudioBufferSource({ codec: audioCodec as 'aac' | 'opus', quality: new Quality(192_000) })
    output.addAudioTrack(audioSource)
  }
  await output.start()

  // ── camera ──
  const frameAspect = frameAspectFor(project)
  const focus = buildFocusTrack(mouse, project.zooms, duration, srcW, srcH, frameAspect)
  const layout = computeLayout(W, H, project.aspect, project.style, srcW, srcH)

  const totalFrames = Math.max(1, Math.round(duration * fps))
  const samples = sink.samples(0, Infinity)
  let current: VideoSample | null = null
  let next: VideoSample | null = (await samples.next()).value ?? null
  const audioIter = audioSink ? audioSink.buffers(0, Infinity) : null
  let audioDone = !audioIter
  let audioPending: { buffer: AudioBuffer; timestamp: number } | null = null

  const pumpAudio = async (until: number): Promise<void> => {
    if (!audioIter || !audioSource) return
    while (!audioDone) {
      if (!audioPending) {
        const r = await audioIter.next()
        if (r.done) {
          audioDone = true
          break
        }
        audioPending = r.value
      }
      if (audioPending.timestamp >= until) break
      if (audioPending.timestamp < duration) await audioSource.add(audioPending.buffer)
      audioPending = null
    }
  }

  let lastReport = 0
  try {
    for (let i = 0; i < totalFrames; i++) {
      if (signal?.aborted) throw new ExportCancelled()
      if (writeError) throw writeError
      const t = i / fps
      // advance to the latest source frame at or before t
      while (next && next.timestamp <= t + 1e-4) {
        current?.close()
        current = next
        next = (await samples.next()).value ?? null
      }
      const src = current ?? next
      const viewport = viewportAt(focus, project.zooms, t, srcW, srcH, frameAspect)
      drawComposite(ctx, layout, project.style, {
        source: src ? src.toCanvasImageSource() : null,
        srcW,
        srcH,
        viewport,
        clicks: mouse.clicks,
        t
      })
      await videoSource.add(t, 1 / fps)
      await pumpAudio(t + 1)

      const now = performance.now()
      if (now - lastReport > 150 || i === totalFrames - 1) {
        lastReport = now
        const elapsed = (now - startedAt) / 1000
        onProgress({ frame: i + 1, totalFrames, progress: (i + 1) / totalFrames, fps: (i + 1) / Math.max(elapsed, 0.001) })
      }
    }
    await pumpAudio(Infinity)
    current?.close()
    next?.close()
    await samples.return?.(undefined)
    await audioIter?.return?.(undefined)
    await output.finalize()
  } catch (err) {
    current?.close()
    next?.close()
    await output.cancel().catch(() => undefined)
    throw err
  } finally {
    await window.recast.exporter.close(fileId)
    input.dispose()
    micInput?.dispose()
  }

  return {
    path: outPath,
    width: W,
    height: H,
    videoCodec: 'H.264',
    audioCodec: audioSource ? (audioCodec === 'aac' ? 'AAC' : 'Opus') : null,
    seconds: (performance.now() - startedAt) / 1000,
    warnings
  }
}
