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
import { CameraScratch, cameraStateAt, drawCameraLayer, maskRegion, needsMask } from './cameraLayer'
import { loadSegmenter, PersonMask } from './segmenter'
import { AudioMixer, MIX_RATE, softLimit, toStereo, TrackReader, type MixMusic, type MixVoice, type PcmSource } from './audioMix'
import { drawTitleCard, ensureCardFonts } from './cards'
import { Program } from './program'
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
  // intro card, kept parts of the recording (pauses and what lies outside the chosen part
  // removed), outro card: output time → what plays
  const program = new Program(project, !!opts.onlyRange)
  const edit = program.edit
  // decoding starts where the export starts, not at the beginning of the recording
  const t0 = edit.kept[0].start

  // ── sound: microphone, computer sound, music ──
  const opened: { close(): Promise<void> }[] = []
  const voices: MixVoice[] = []
  const addVoice = async (file: string | null | undefined, offset: number, gain: number, sidechain: boolean, label: string): Promise<void> => {
    if (!file || gain <= 0) return
    try {
      const src = await trackPcm(mediaUrl(project.id, file), Math.max(0, t0 - offset))
      if (!src) return
      const reader = new TrackReader(src)
      opened.push(reader)
      voices.push({ reader, offset, gain, sidechain })
    } catch (err) {
      console.error(err)
      warnings.push(`تعذر قراءة ${label}، صُدّر الفيديو بدونه`)
    }
  }
  await addVoice(project.media.mic, project.media.micOffset ?? 0, project.mix?.mic ?? 1, true, 'صوت الميكروفون')
  await addVoice(project.media.system, project.media.systemOffset ?? 0, project.mix?.system ?? 1, false, 'صوت الجهاز')
  let music: MixMusic | null = null
  if (project.music && project.music.volume > 0) {
    try {
      music = { ...(await decodeMusic(mediaUrl(project.id, project.music.file))), volume: project.music.volume, duck: project.music.duck, loop: project.music.loop }
    } catch (err) {
      console.error(err)
      warnings.push('تعذر قراءة ملف الموسيقى، صُدّر الفيديو بدونها')
    }
  }
  const mixer = new AudioMixer(program, voices, music)
  let audioCodec: string | null = null
  if (mixer.hasSound) {
    audioCodec = await getFirstEncodableAudioCodec(['aac', 'opus'], { numberOfChannels: 2, sampleRate: MIX_RATE })
    if (!audioCodec) warnings.push('لا يمكن ترميز الصوت على هذا الجهاز — تم التصدير بلا صوت')
    else if (audioCodec !== 'aac') warnings.push('ترميز AAC غير متاح، تم استخدام Opus للصوت')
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
  if (audioCodec) {
    audioSource = new AudioBufferSource({ codec: audioCodec as 'aac' | 'opus', quality: new Quality(192_000) })
    output.addAudioTrack(audioSource)
  }
  await output.start()

  // ── camera ──
  const frameAspect = frameAspectFor(project)
  const focus = buildFocusTrack(mouse, project.zooms, duration, srcW, srcH, frameAspect)
  const layout = computeLayout(W, H, project.aspect, project.style, srcW, srcH)

  const totalFrames = Math.max(1, Math.round(program.total * fps))
  const samples = sink.samples(t0, Infinity)
  let current: VideoSample | null = null
  let next: VideoSample | null = (await samples.next()).value ?? null

  /** Encodes the mixed sound up to output time `until` (seconds). */
  const pumpAudio = async (until: number): Promise<void> => {
    if (!audioSource) return
    const target = Math.min(mixer.totalFrames, Math.round(until * MIX_RATE))
    while (mixer.produced < target) {
      const block = await mixer.next(Math.min(8192, target - mixer.produced))
      if (!block) break
      const buf = new AudioBuffer({ length: block[0].length, numberOfChannels: 2, sampleRate: MIX_RATE })
      for (let c = 0; c < 2; c++) {
        softLimit(block[c])
        buf.copyToChannel(block[c] as Float32Array<ArrayBuffer>, c)
      }
      await audioSource.add(buf)
    }
  }

  // ── title cards ──
  const cards = project.cards
  let logo: ImageBitmap | null = null
  if ((program.intro > 0 || program.outro > 0) && cards?.logo) {
    try {
      // an <img> may read data: URLs (img-src); fetch may not (connect-src)
      const img = new Image()
      img.src = cards.logo
      await img.decode()
      logo = await createImageBitmap(img)
    } catch {
      warnings.push('تعذر قراءة الشعار')
    }
  }
  if (program.intro > 0 || program.outro > 0) await ensureCardFonts()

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
  const reportProgress = (i: number): void => {
    const now = performance.now()
    if (now - lastReport > 150 || i === totalFrames - 1) {
      lastReport = now
      const elapsed = (now - startedAt) / 1000
      onProgress({ frame: i + 1, totalFrames, progress: (i + 1) / totalFrames, fps: (i + 1) / Math.max(elapsed, 0.001) })
    }
  }
  let prevT = 0
  try {
    for (let i = 0; i < totalFrames; i++) {
      if (signal?.aborted) throw new ExportCancelled()
      if (writeError) throw writeError
      const tOut = i / fps
      const part = program.at(tOut)
      if (part.kind !== 'main') {
        const card = part.kind === 'intro' ? cards!.intro : cards!.outro
        drawTitleCard(ctx, card, project.style, logo, W, H, part.local, part.length)
        await videoSource.add(tOut, 1 / fps)
        await pumpAudio(tOut + 1)
        reportProgress(i)
        continue
      }
      const t = part.source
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
        blurs: project.blurs,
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
              ? personMask.update(srcImg, frame.displayWidth, frame.displayHeight, cam.sensitivity, cam.softness, true, maskRegion(frame.displayWidth, frame.displayHeight))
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
      await pumpAudio(tOut + 1)
      reportProgress(i)
    }
    await pumpAudio(Infinity)
    current?.close()
    next?.close()
    camCur?.close()
    camNext?.close()
    await camIter?.return?.(undefined)
    await samples.return?.(undefined)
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
    for (const o of opened) await o.close().catch(() => undefined)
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

/** A recorded track decoded from `startSec` on, as stereo at MIX_RATE. */
async function trackPcm(url: string, startSec: number): Promise<PcmSource | null> {
  const input = new Input({ formats: ALL_FORMATS, source: new UrlSource(url) })
  const at = await input.getPrimaryAudioTrack()
  if (!at) {
    input.dispose()
    return null
  }
  const it = new AudioBufferSink(at).buffers(startSec, Infinity)
  return {
    async next() {
      const r = await it.next()
      if (r.done) return null
      const b = r.value.buffer
      const chans: Float32Array[] = []
      for (let c = 0; c < Math.min(2, b.numberOfChannels); c++) chans.push(b.getChannelData(c))
      return { start: Math.round(r.value.timestamp * MIX_RATE), ch: toStereo(chans, b.sampleRate) }
    },
    async close() {
      await it.return?.(undefined)
      input.dispose()
    }
  }
}

/** The whole music file, resampled to MIX_RATE by the browser's own decoder (MP3, AAC, WAV…). */
async function decodeMusic(url: string): Promise<Pick<MixMusic, 'ch'>> {
  const bytes = await (await fetch(url)).arrayBuffer()
  const ctx = new OfflineAudioContext(2, 1, MIX_RATE)
  const buf = await ctx.decodeAudioData(bytes)
  const chans: Float32Array[] = []
  for (let c = 0; c < Math.min(2, buf.numberOfChannels); c++) chans.push(buf.getChannelData(c))
  return { ch: toStereo(chans, buf.sampleRate) }
}
