import { ImageSegmenter } from '@mediapipe/tasks-vision'

/**
 * On-device person segmentation (MediaPipe selfie segmenter, bundled with the app: no video
 * ever leaves the machine). Produces a soft alpha mask of the coach for each camera frame.
 */

function assetBase(): string {
  // Packaged app: renderer is loaded from file://, so assets are served by our protocol.
  return location.protocol === 'file:' ? 'recast://app/mediapipe' : `${location.origin}/mediapipe`
}

let segmenterPromise: Promise<ImageSegmenter> | null = null

export function loadSegmenter(): Promise<ImageSegmenter> {
  if (!segmenterPromise) {
    segmenterPromise = (async () => {
      const base = assetBase()
      const fileset = {
        wasmLoaderPath: `${base}/vision_wasm_internal.js`,
        wasmBinaryPath: `${base}/vision_wasm_internal.wasm`
      }
      const model = new Uint8Array(await (await fetch(`${base}/selfie_segmenter.tflite`)).arrayBuffer())
      const make = (delegate: 'GPU' | 'CPU'): Promise<ImageSegmenter> =>
        ImageSegmenter.createFromOptions(fileset, {
          baseOptions: { modelAssetBuffer: model, delegate },
          runningMode: 'IMAGE',
          outputConfidenceMasks: true,
          outputCategoryMask: false
        })
      try {
        return await make('GPU')
      } catch (err) {
        console.warn('[recast] GPU segmentation unavailable, using CPU', err)
        return make('CPU')
      }
    })()
    segmenterPromise.catch(() => (segmenterPromise = null))
  }
  return segmenterPromise
}

const INPUT_W = 256

const smoothstep = (a: number, b: number, x: number): number => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)))
  return t * t * (3 - 2 * t)
}

/** Turns camera frames into a soft mask canvas (white where the person is). */
export class PersonMask {
  private input: OffscreenCanvas | null = null
  private inputCtx: OffscreenCanvasRenderingContext2D | null = null
  private out: OffscreenCanvas | null = null
  private outCtx: OffscreenCanvasRenderingContext2D | null = null
  private prev: Float32Array | null = null
  private img: ImageData | null = null

  constructor(private seg: ImageSegmenter) {}

  /** Forget the previous frame (after a seek), so smoothing does not blend unrelated frames. */
  reset(): void {
    this.prev = null
  }

  /**
   * @param sensitivity 0..1, higher keeps only what the model is surer is the person
   * @param softness 0..1, width of the soft edge
   * @param temporal blend with the previous frame to reduce flicker
   */
  update(
    source: CanvasImageSource,
    srcW: number,
    srcH: number,
    sensitivity: number,
    softness: number,
    temporal: boolean
  ): OffscreenCanvas {
    const w = INPUT_W
    const h = Math.max(16, Math.round((INPUT_W * srcH) / srcW))
    if (!this.input || this.input.width !== w || this.input.height !== h) {
      this.input = new OffscreenCanvas(w, h)
      this.inputCtx = this.input.getContext('2d', { willReadFrequently: false })
      this.prev = null
    }
    this.inputCtx!.drawImage(source, 0, 0, w, h)

    const result = this.seg.segment(this.input)
    let data: Float32Array
    let mw = w
    let mh = h
    try {
      const masks = result.confidenceMasks ?? []
      const m = masks[masks.length === 1 ? 0 : masks.length - 1]
      mw = m.width
      mh = m.height
      data = new Float32Array(m.getAsFloat32Array())
      // Multi-class models put "background" first; the selfie model has one "person" mask.
      if (masks.length > 1) {
        const bg = masks[0].getAsFloat32Array()
        for (let i = 0; i < data.length; i++) data[i] = 1 - bg[i]
      }
    } finally {
      result.close()
    }

    if (temporal && this.prev && this.prev.length === data.length) {
      for (let i = 0; i < data.length; i++) data[i] = this.prev[i] * 0.45 + data[i] * 0.55
    }
    this.prev = data

    if (!this.out || this.out.width !== mw || this.out.height !== mh) {
      this.out = new OffscreenCanvas(mw, mh)
      this.outCtx = this.out.getContext('2d')
      this.img = new ImageData(mw, mh)
    }
    const edge = 0.06 + 0.34 * softness
    const lo = Math.max(0.01, sensitivity - edge / 2)
    const hi = Math.min(0.99, sensitivity + edge / 2)
    const px = this.img!.data
    for (let i = 0, j = 0; i < data.length; i++, j += 4) {
      px[j] = 255
      px[j + 1] = 255
      px[j + 2] = 255
      px[j + 3] = Math.round(smoothstep(lo, hi, data[i]) * 255)
    }
    this.outCtx!.putImageData(this.img!, 0, 0)
    return this.out
  }

  /** Mean person coverage of the last mask (0..1) — used by the self-test. */
  coverage(): number {
    if (!this.prev) return 0
    let s = 0
    for (let i = 0; i < this.prev.length; i++) s += this.prev[i]
    return s / this.prev.length
  }
}
