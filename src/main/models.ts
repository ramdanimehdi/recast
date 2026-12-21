import { createWriteStream } from 'node:fs'
import { mkdir, rename, rm, stat } from 'node:fs/promises'
import { dirname, join, normalize, sep } from 'node:path'
import { app, net } from 'electron'
import type { AsrModelId, AsrModelStatus } from '@shared/types'

/**
 * Speech-to-text models (OpenAI Whisper, open weights, converted for the web by Hugging Face's
 * onnx-community). Downloaded once into Recast's own folder; the editor then runs them on the
 * computer itself: free, private, and offline after the first time.
 */
const MODELS: Record<AsrModelId, { repo: string; files: string[] }> = {
  // best Arabic of the open models that run on a laptop; needs a GPU with 16-bit floats (WebGPU)
  turbo: {
    repo: 'onnx-community/whisper-large-v3-turbo',
    files: [
      'config.json',
      'generation_config.json',
      'preprocessor_config.json',
      'tokenizer.json',
      'tokenizer_config.json',
      'onnx/encoder_model_q4f16.onnx',
      'onnx/decoder_model_merged_q4f16.onnx'
    ]
  },
  // smaller and slower to run, for computers without such a GPU
  small: {
    repo: 'onnx-community/whisper-small',
    files: [
      'config.json',
      'generation_config.json',
      'preprocessor_config.json',
      'tokenizer.json',
      'tokenizer_config.json',
      'onnx/encoder_model_quantized.onnx',
      'onnx/decoder_model_merged_quantized.onnx'
    ]
  }
}

export function modelsRoot(): string {
  return join(app.getPath('userData'), 'models')
}

/** A file under the models folder, or null for anything that tries to leave it. */
export function modelFile(rel: string): string | null {
  const root = modelsRoot()
  const p = normalize(join(root, rel))
  return p.startsWith(root + sep) ? p : null
}

const doneMarker = (id: AsrModelId): string => join(modelsRoot(), MODELS[id].repo, '.complete')

export async function modelStatus(id: AsrModelId): Promise<AsrModelStatus> {
  const ready = await stat(doneMarker(id)).then(
    () => true,
    () => false
  )
  return { id, repo: MODELS[id].repo, ready }
}

let controller: AbortController | null = null

/** Sizes of the files to fetch, from the Hugging Face listing (for an honest progress bar). */
async function sizes(repo: string): Promise<Map<string, number>> {
  const out = new Map<string, number>()
  for (const dir of ['', 'onnx']) {
    const res = await net.fetch(`https://huggingface.co/api/models/${repo}/tree/main${dir ? '/' + dir : ''}`)
    if (!res.ok) throw new Error(`Hugging Face ${res.status}`)
    for (const f of (await res.json()) as { path: string; size?: number }[]) out.set(f.path, f.size ?? 0)
  }
  return out
}

/** Downloads what is missing; resumes a file that was cut off. */
export async function downloadModel(id: AsrModelId, onProgress: (got: number, total: number) => void): Promise<void> {
  if ((await modelStatus(id)).ready) return
  controller?.abort()
  const ctrl = new AbortController()
  controller = ctrl
  const { repo, files } = MODELS[id]
  const size = await sizes(repo)
  const total = files.reduce((s, f) => s + (size.get(f) ?? 0), 0)
  let done = 0
  try {
    for (const f of files) {
      const dest = join(modelsRoot(), repo, f)
      const want = size.get(f) ?? 0
      const have = await stat(dest).then(
        (s) => s.size,
        () => -1
      )
      if (have >= 0 && (want === 0 || have === want)) {
        done += want
        onProgress(done, total)
        continue
      }
      await mkdir(dirname(dest), { recursive: true })
      const part = `${dest}.part`
      let from = await stat(part).then(
        (s) => s.size,
        () => 0
      )
      if (want && from >= want) from = 0
      const res = await net.fetch(`https://huggingface.co/${repo}/resolve/main/${f}`, {
        headers: from ? { Range: `bytes=${from}-` } : {},
        signal: ctrl.signal
      })
      if (!res.ok || !res.body) throw new Error(`تعذر تحميل ${f} (${res.status})`)
      if (res.status !== 206) from = 0
      const out = createWriteStream(part, { flags: from ? 'a' : 'w' })
      let got = from
      const reader = res.body.getReader()
      try {
        for (;;) {
          const { done: end, value } = await reader.read()
          if (end) break
          got += value.byteLength
          if (!out.write(value)) await new Promise<void>((r) => out.once('drain', () => r()))
          onProgress(done + got, total)
        }
      } finally {
        await new Promise<void>((r) => out.end(() => r()))
      }
      if (want && got !== want) throw new Error('انقطع التحميل، أعد المحاولة وسيكمل من حيث توقف')
      await rename(part, dest)
      done += want || got
      onProgress(done, total)
    }
    await mkdir(dirname(doneMarker(id)), { recursive: true })
    const { writeFile } = await import('node:fs/promises')
    await writeFile(doneMarker(id), new Date().toISOString())
  } finally {
    if (controller === ctrl) controller = null
  }
}

export function cancelModelDownload(): void {
  controller?.abort()
}

export async function deleteModel(id: AsrModelId): Promise<void> {
  await rm(join(modelsRoot(), MODELS[id].repo), { recursive: true, force: true })
}
