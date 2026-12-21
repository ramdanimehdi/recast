import type { AsrModelId, Caption, Project } from '@shared/types'
import { captionTemplate } from '@shared/captions'
import { ALL_FORMATS, AudioBufferSink, Input, UrlSource } from 'mediabunny'
import { mediaUrl } from '@/lib/media'

/**
 * Captions from the coach's own voice, with OpenAI's open Whisper model running on this computer
 * (transformers.js + ONNX runtime, WebGPU when the graphics card allows it). No account, no fee,
 * nothing leaves the computer; the model is downloaded once by the main process.
 */

const RATE = 16000

export interface AsrPlan {
  model: AsrModelId
  device: 'webgpu' | 'wasm'
  dtype: 'q4f16' | 'q8'
  /** Approximate one-time download, for the user. */
  downloadMb: number
}

/** The best model this computer can run well. */
export async function asrPlan(): Promise<AsrPlan> {
  try {
    const gpu = (navigator as Navigator & { gpu?: { requestAdapter(): Promise<{ features: Set<string> } | null> } }).gpu
    const adapter = gpu ? await gpu.requestAdapter() : null
    if (adapter?.features.has('shader-f16')) return { model: 'turbo', device: 'webgpu', dtype: 'q4f16', downloadMb: 570 }
  } catch {
    // no WebGPU
  }
  return { model: 'small', device: 'wasm', dtype: 'q8', downloadMb: 255 }
}

export interface AsrProgress {
  phase: 'audio' | 'model' | 'speech'
  /** 0…1 */
  progress: number
}

/** The microphone track as 16 kHz mono (what Whisper listens to). */
async function micAt16k(url: string, signal: AbortSignal): Promise<Float32Array> {
  const input = new Input({ formats: ALL_FORMATS, source: new UrlSource(url) })
  try {
    const track = await input.getPrimaryAudioTrack()
    if (!track) throw new Error('لا يوجد صوت ميكروفون في هذا التسجيل')
    const duration = await track.computeDuration()
    const out = new Float32Array(Math.ceil((duration + 1) * RATE))
    let n = 0
    for await (const { buffer, timestamp } of new AudioBufferSink(track).buffers()) {
      if (signal.aborted) throw new DOMException('cancelled', 'AbortError')
      const sr = buffer.sampleRate
      const chans: Float32Array[] = []
      for (let c = 0; c < buffer.numberOfChannels; c++) chans.push(buffer.getChannelData(c))
      const len = buffer.length
      // average channels, then a box filter over one output period (a light low-pass) while resampling
      const ratio = sr / RATE
      let o = Math.round(timestamp * RATE)
      for (let pos = 0; pos < len && o < out.length; pos += ratio, o++) {
        const a = Math.floor(pos)
        const b = Math.min(len, Math.max(a + 1, Math.floor(pos + ratio)))
        let s = 0
        for (let i = a; i < b; i++) for (const ch of chans) s += ch[i]
        if (o >= 0) out[o] = s / ((b - a) * chans.length)
      }
      n = Math.max(n, o)
    }
    return out.subarray(0, n)
  } finally {
    input.dispose()
  }
}

/** Pieces of at most ~28 s, cut at the quietest moment, so no word is split and each fits one pass. */
export function splitSpeech(x: Float32Array, rate = RATE): { start: number; end: number; loud: boolean }[] {
  const win = Math.round(rate * 0.02)
  const n = Math.floor(x.length / win)
  const rms = new Float32Array(n)
  for (let w = 0; w < n; w++) {
    let s = 0
    for (let i = w * win; i < (w + 1) * win; i++) s += x[i] * x[i]
    rms[w] = Math.sqrt(s / win)
  }
  const sorted = Float32Array.from(rms).sort()
  const floor = sorted[Math.floor(n * 0.1)] ?? 0
  const voice = sorted[Math.floor(n * 0.9)] ?? 0
  const loudLevel = Math.max(0.004, floor + (voice - floor) * 0.25)
  const pieces: { start: number; end: number; loud: boolean }[] = []
  const minW = Math.round(14 / 0.02)
  const maxW = Math.round(28 / 0.02)
  let a = 0
  while (a < n) {
    let b = n
    if (n - a > maxW) {
      // the quietest 0.3 s between 14 s and 28 s
      let best = a + maxW
      let bestV = Infinity
      for (let w = a + minW; w < a + maxW - 15; w++) {
        let v = 0
        for (let k = 0; k < 15; k++) v += rms[w + k]
        if (v < bestV) {
          bestV = v
          best = w + 7
        }
      }
      b = best
    }
    let loudCount = 0
    for (let w = a; w < b; w++) if (rms[w] > loudLevel) loudCount++
    pieces.push({ start: (a * win) / rate, end: (b * win) / rate, loud: loudCount >= 10 })
    a = b
  }
  return pieces
}

/** Lines Whisper is known to invent over silence or music in Arabic. */
const HALLUCINATIONS = [/ترجمة\s+نانسي/, /اشتركوا?\s+في\s+القناة/, /شكرا\s+للمشاهدة/, /^\s*\.+\s*$/, /^\s*موسيقى\s*$/]

/** Breaks a timed sentence into caption-sized parts (≤ 7 words, time shared by length). */
export function captionParts(text: string, start: number, end: number, maxWords = 7): { text: string; start: number; end: number }[] {
  const words = text.trim().split(/\s+/).filter(Boolean)
  if (!words.length) return []
  const groups: string[][] = []
  const count = Math.ceil(words.length / maxWords)
  const per = Math.ceil(words.length / count)
  for (let i = 0; i < words.length; i += per) groups.push(words.slice(i, i + per))
  const weight = (g: string[]): number => g.join(' ').length + 2
  const total = groups.reduce((s, g) => s + weight(g), 0)
  let t = start
  return groups.map((g) => {
    const d = ((end - start) * weight(g)) / total
    const part = { text: g.join(' '), start: t, end: t + d }
    t += d
    return part
  })
}

type Transcriber = (
  audio: Float32Array,
  opts: Record<string, unknown>
) => Promise<{ text: string; chunks?: { timestamp: [number, number | null]; text: string }[] }>

let loaded: { key: string; asr: Transcriber } | null = null

async function loadTranscriber(plan: AsrPlan): Promise<Transcriber> {
  const key = `${plan.model}/${plan.device}/${plan.dtype}`
  if (loaded?.key === key) return loaded.asr
  const status = await window.recast.asr.status(plan.model)
  const { env, pipeline } = await import('@huggingface/transformers')
  const base = location.protocol === 'file:' ? 'recast://app/ort/' : `${location.origin}/ort/`
  // everything from this computer: the model from Recast's folder, the runtime from the app
  env.allowRemoteModels = false
  env.allowLocalModels = true
  env.localModelPath = 'recast://models/'
  env.useBrowserCache = false
  env.useWasmCache = false
  const onnx = env.backends.onnx as { wasm?: { wasmPaths?: unknown } }
  if (onnx.wasm) onnx.wasm.wasmPaths = { mjs: `${base}ort-wasm-simd-threaded.asyncify.mjs`, wasm: `${base}ort-wasm-simd-threaded.asyncify.wasm` }
  const asr = (await pipeline('automatic-speech-recognition', status.repo, {
    device: plan.device,
    dtype: plan.dtype
  })) as unknown as Transcriber
  loaded = { key, asr }
  return asr
}

/**
 * Writes captions for the whole recording from its microphone. Times are recording times, like
 * every caption. `onPart` receives each sentence as soon as it is heard.
 */
export async function transcribeProject(
  project: Project,
  templateId: string,
  plan: AsrPlan,
  onProgress: (p: AsrProgress) => void,
  signal: AbortSignal
): Promise<Caption[]> {
  if (!project.media.mic) throw new Error('هذا التسجيل بلا ميكروفون')
  onProgress({ phase: 'audio', progress: 0 })
  const audio = await micAt16k(mediaUrl(project.id, project.media.mic), signal)
  onProgress({ phase: 'model', progress: 0 })
  const asr = await loadTranscriber(plan)
  const offset = project.media.micOffset ?? 0
  const tpl = captionTemplate(templateId)
  const pieces = splitSpeech(audio)
  const totalSec = pieces.reduce((s, p) => s + (p.loud ? p.end - p.start : 0), 0) || 1
  let doneSec = 0
  const captions: Caption[] = []
  const stamp = Date.now().toString(36)
  onProgress({ phase: 'speech', progress: 0 })
  for (const piece of pieces) {
    if (signal.aborted) throw new DOMException('cancelled', 'AbortError')
    if (!piece.loud) continue
    const slice = audio.subarray(Math.round(piece.start * RATE), Math.round(piece.end * RATE))
    const r = await asr(slice, { language: 'arabic', task: 'transcribe', return_timestamps: true })
    const chunks = r.chunks?.length ? r.chunks : [{ timestamp: [0, piece.end - piece.start] as [number, number], text: r.text }]
    for (const c of chunks) {
      const text = c.text.trim()
      if (!text || HALLUCINATIONS.some((h) => h.test(text))) continue
      const a = piece.start + c.timestamp[0]
      const b = piece.start + Math.min(c.timestamp[1] ?? piece.end - piece.start, piece.end - piece.start)
      if (b - a < 0.2) continue
      for (const part of captionParts(text, a, b)) {
        const start = Math.max(0, Math.min(project.duration, part.start + offset))
        const end = Math.max(start + 0.3, Math.min(project.duration, part.end + offset))
        captions.push({
          id: `auto-${stamp}-${captions.length}`,
          start: Math.round(start * 1000) / 1000,
          end: Math.round(end * 1000) / 1000,
          text: part.text,
          x: tpl.x,
          y: tpl.y,
          width: tpl.width,
          templateId: tpl.id,
          style: structuredClone(tpl.style)
        })
      }
    }
    doneSec += piece.end - piece.start
    onProgress({ phase: 'speech', progress: doneSec / totalSec })
  }
  return captions
}
