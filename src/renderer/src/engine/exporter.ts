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
import { CameraScratch, cameraStateAt, drawCameraLayer, needsMask } from './cameraLayer'
import { loadSegmenter, PersonMask } from './segmenter'
import { EditTimeline, exportCuts } from './silence'
import { drawCaptions, ensureCaptionFonts } from './captions'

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

export interface ExportOptions {
  /** Export only project.range instead of the whole recording. */
  onlyRange?: boolean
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
  signal?: AbortSignal,
  opts: ExportOptions = {}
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
  // removed pauses (and what lies outside the chosen range): output time → recording time
  const edit = new EditTimeline(exportCuts(project, !!opts.onlyRange), duration)
  // decoding starts where the export starts, not at the beginning of the recording
  const t0 = edit.kept[0].start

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

  const totalFrames = Math.max(1, Math.round(edit.outDuration * fps))
  const samples = sink.samples(t0, Infinity)
  let current: VideoSample | null = null
  let next: VideoSample | null = (await samples.next()).value ?? null
  const micOffset = project.media.micOffset ?? 0
  const audioIter = audioSink ? audioSink.buffers(Math.max(0, t0 - micOffset), Infinity) : null
  let audioDone = !audioIter

  // Audio is placed by output sample position: gaps (mic started late) become silence, overlaps
  // (mic started early) are trimmed, and only the kept parts of the recording are written, with a
  // few-ms fade at every cut so there is no click.
  const FADE = 0.008
  let written = 0 // output samples already written
  let ki = 0 // first kept range that may still receive audio
  const writeAudio = async (buf: AudioBuffer, srcStart: number): Promise<void> => {
    const sr = buf.sampleRate
    const srcEnd = srcStart + buf.length / sr
    while (ki < edit.kept.length && edit.kept[ki].end <= srcStart) ki++
    for (let k = ki; k < edit.kept.length && edit.kept[k].start < srcEnd; k++) {
      const r = edit.kept[k]
      const a = Math.max(r.start, srcStart)
      const b = Math.min(r.end, srcEnd)
      if (b <= a) continue
      const outPos = Math.round((edit.outStart[k] + (a - r.start)) * sr)
      if (outPos > written) {
        await audioSource!.add(silence(buf, (outPos - written) / sr))
        written = outPos
      }
      let i0 = Math.round((a - srcStart) * sr) + Math.max(0, written - outPos)
      const i1 = Math.min(buf.length, Math.round((b - srcStart) * sr))
      if (i1 <= i0) continue
      i0 = Math.max(0, i0)
      const piece = new AudioBuffer({ length: i1 - i0, numberOfChannels: buf.numberOfChannels, sampleRate: sr })
      const fadeIn = r.start > 0
      const fadeOut = r.end < duration
      for (let c = 0; c < buf.numberOfChannels; c++) {
        const data = buf.getChannelData(c).slice(i0, i1)
        if (edit.hasCuts && (fadeIn || fadeOut)) {
          for (let i = 0; i < data.length; i++) {
            const ts = srcStart + (i0 + i) / sr
            let g = 1
            if (fadeIn && ts - r.start < FADE) g = Math.min(g, (ts - r.start) / FADE)
            if (fadeOut && r.end - ts < FADE) g = Math.min(g, (r.end - ts) / FADE)
            if (g < 1) data[i] *= Math.max(0, g)
          }
        }
        piece.copyToChannel(data, c)
      }
      await audioSource!.add(piece)
      written += i1 - i0
    }
  }
  /** Writes the mic audio up to recording time `until`. */
  const pumpAudio = async (until: number): Promise<void> => {
    if (!audioIter || !audioSource) return
    while (!audioDone) {
      const r = await audioIter.next()
      if (r.done) {
        audioDone = true
        break
      }
      const srcStart = r.value.timestamp + micOffset
      await writeAudio(r.value.buffer, srcStart)
      if (srcStart >= until) break
    }
  }

  // ── camera ──
  const cam = project.camera && project.camera.enabled ? project.camera : null
  let camInput: Input | null = null
  let camIter: AsyncGenerator<VideoSample, void, unknown> | null = null
  let camCur: VideoSample | null = null
  let camNext: VideoSample | null = null
  let personMask: PersonMask | null = null
  let camBg: ImageBitmap | null = null
  const scratch = new CameraScratch()
  if (cam) {
    camInput = new Input({ formats: ALL_FORMATS, source: new UrlSource(mediaUrl(project.id, cam.file)) })
    const ct = await camInput.getPrimaryVideoTrack()
    if (ct) {
      camIter = new VideoSampleSink(ct).samples(Math.max(0, t0 - cam.offset), Infinity)
      camNext = (await camIter.next()).value ?? null
    }
    const masked = cam.background !== 'original' || cam.keyframes.some((k) => k.shape === 'cutout')
    if (masked) {
      try {
        personMask = new PersonMask(await loadSegmenter())
      } catch (err) {
        warnings.push('تعذر تشغيل عزل الخلفية، صُدّرت الكاميرا كما هي')
        console.error(err)
      }
    }
    if (cam.background === 'image' && cam.imageFile) {
      try {
        camBg = await createImageBitmap(await (await fetch(mediaUrl(project.id, cam.imageFile))).blob())
      } catch {
        warnings.push('تعذر تحميل صورة خلفية الكاميرا')
      }
    }
  }

  await ensureCaptionFonts(project.captions)

  let lastReport = 0
  let prevT = 0
  try {
    for (let i = 0; i < totalFrames; i++) {
      if (signal?.aborted) throw new ExportCancelled()
      if (writeError) throw writeError
      const tOut = i / fps
      const t = edit.toSource(tOut)
      // a cut: the camera mask must not blend frames from both sides of it
      if (t - prevT > 1.5 / fps) personMask?.reset()
      prevT = t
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
      if (cam && camIter) {
        const tc = t - cam.offset
        while (camNext && camNext.timestamp <= tc + 1e-4) {
          camCur?.close()
          camCur = camNext
          camNext = (await camIter.next()).value ?? null
        }
        const frame = camCur ?? camNext
        if (frame) {
          const st = cameraStateAt(cam.keyframes, t)
          const srcImg = frame.toCanvasImageSource()
          const mask =
            personMask && needsMask(cam, st)
              ? personMask.update(srcImg, frame.displayWidth, frame.displayHeight, cam.sensitivity, cam.softness, true)
              : null
          drawCameraLayer(
            ctx,
            W,
            H,
            project.style,
            cam,
            st,
            { source: srcImg, width: frame.displayWidth, height: frame.displayHeight },
            mask,
            camBg,
            scratch
          )
        }
      }
      drawCaptions(ctx, project.captions, W, H, t)
      await videoSource.add(tOut, 1 / fps)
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
    camCur?.close()
    camNext?.close()
    await camIter?.return?.(undefined)
    await samples.return?.(undefined)
    await audioIter?.return?.(undefined)
    await output.finalize()
  } catch (err) {
    current?.close()
    next?.close()
    camCur?.close()
    camNext?.close()
    await output.cancel().catch(() => undefined)
    throw err
  } finally {
    await window.recast.exporter.close(fileId)
    input.dispose()
    micInput?.dispose()
    camInput?.dispose()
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

function silence(like: AudioBuffer, seconds: number): AudioBuffer {
  return new AudioBuffer({
    length: Math.max(1, Math.round(seconds * like.sampleRate)),
    numberOfChannels: like.numberOfChannels,
    sampleRate: like.sampleRate
  })
}
