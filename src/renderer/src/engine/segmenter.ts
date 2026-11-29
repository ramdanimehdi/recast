import { ImageSegmenter } from '@mediapipe/tasks-vision'

/**
 * On-device person isolation (MediaPipe, bundled with the app: no video ever leaves the machine).
 *
 * Quality pipeline per camera frame:
 *  1. Multi-class selfie model (background / hair / skin / clothes) at 256 px — far better on hair
 *     than the single-class model.
 *  2. Guided filter at ~512 px, using the camera image itself as the guide: the coarse mask edges
 *     snap to the real edges of the person (hair, shoulders) instead of a soft halo.
 *  3. Motion-aware temporal smoothing: still areas are blended with the previous frame (no
 *     flicker), moving areas follow the current frame (no ghost trail).
 */

export type SegModel = 'multiclass' | 'fast'

const MODEL_FILES: Record<SegModel, string> = {
  multiclass: 'selfie_multiclass_256x256.tflite',
  fast: 'selfie_segmenter.tflite'
}

function assetBase(): string {
  // Packaged app: renderer is loaded from file://, so assets are served by our protocol.
  return location.protocol === 'file:' ? 'recast://app/mediapipe' : `${location.origin}/mediapipe`
}

const segmenters = new Map<SegModel, Promise<ImageSegmenter>>()

export function loadSegmenter(model: SegModel = 'multiclass'): Promise<ImageSegmenter> {
  let p = segmenters.get(model)
  if (!p) {
    p = (async () => {
      const base = assetBase()
      const fileset = {
        wasmLoaderPath: `${base}/vision_wasm_internal.js`,
        wasmBinaryPath: `${base}/vision_wasm_internal.wasm`
      }
      const bytes = new Uint8Array(await (await fetch(`${base}/${MODEL_FILES[model]}`)).arrayBuffer())
      const make = (delegate: 'GPU' | 'CPU'): Promise<ImageSegmenter> =>
        ImageSegmenter.createFromOptions(fileset, {
          baseOptions: { modelAssetBuffer: bytes, delegate },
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
    p.catch(() => segmenters.delete(model))
    segmenters.set(model, p)
  }
  return p
}

const MODEL_INPUT = 256
const REFINE_W = 512

const smoothstep = (a: number, b: number, x: number): number => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)))
  return t * t * (3 - 2 * t)
}

/** O(n) box mean with radius r over a w×h float image (separable running sums, clamped edges). */
function boxMean(src: Float32Array, w: number, h: number, r: number, tmp: Float32Array, out: Float32Array): void {
  // horizontal
  for (let y = 0; y < h; y++) {
    const row = y * w
    let sum = 0
    for (let x = -r; x <= r; x++) sum += src[row + Math.min(w - 1, Math.max(0, x))]
    for (let x = 0; x < w; x++) {
      tmp[row + x] = sum
      const add = Math.min(w - 1, x + r + 1)
      const sub = Math.max(0, x - r)
      sum += src[row + add] - src[row + sub]
    }
  }
  // vertical
  const norm = 1 / ((2 * r + 1) * (2 * r + 1))
  for (let x = 0; x < w; x++) {
    let sum = 0
    for (let y = -r; y <= r; y++) sum += tmp[Math.min(h - 1, Math.max(0, y)) * w + x]
    for (let y = 0; y < h; y++) {
      out[y * w + x] = sum * norm
      const add = Math.min(h - 1, y + r + 1)
      const sub = Math.max(0, y - r)
      sum += tmp[add * w + x] - tmp[sub * w + x]
    }
  }
}

/**
 * Guided filter (He et al.) with a grey guide image I and an input mask p, both w×h in 0..1.
 * Returns q, an edge-aware version of p that follows the edges of I.
 */
export function guidedFilter(I: Float32Array, p: Float32Array, w: number, h: number, r: number, eps: number): Float32Array {
  const n = w * h
  const tmp = new Float32Array(n)
  const meanI = new Float32Array(n)
  const meanP = new Float32Array(n)
  const corrII = new Float32Array(n)
  const corrIP = new Float32Array(n)
  const II = new Float32Array(n)
  const IP = new Float32Array(n)
  for (let i = 0; i < n; i++) {
    II[i] = I[i] * I[i]
    IP[i] = I[i] * p[i]
  }
  boxMean(I, w, h, r, tmp, meanI)
  boxMean(p, w, h, r, tmp, meanP)
  boxMean(II, w, h, r, tmp, corrII)
  boxMean(IP, w, h, r, tmp, corrIP)
  const a = II // reuse buffers
  const b = IP
  for (let i = 0; i < n; i++) {
    const varI = corrII[i] - meanI[i] * meanI[i]
    const covIP = corrIP[i] - meanI[i] * meanP[i]
    a[i] = covIP / (varI + eps)
    b[i] = meanP[i] - a[i] * meanI[i]
  }
  boxMean(a, w, h, r, tmp, corrII) // mean a
  boxMean(b, w, h, r, tmp, corrIP) // mean b
  const q = meanP
  for (let i = 0; i < n; i++) q[i] = corrII[i] * I[i] + corrIP[i]
  return q
}

export interface PersonMaskOptions {
  /** Edge refinement guided by the camera image (default on). */
  refine?: boolean
  /** Width of the refined mask; lower is faster (the live bubble uses less). */
  refineWidth?: number
}

/** Turns camera frames into a mask canvas (white where the person is). */
export class PersonMask {
  private input: OffscreenCanvas | null = null
  private inputCtx: OffscreenCanvasRenderingContext2D | null = null
  private guide: OffscreenCanvas | null = null
  private guideCtx: OffscreenCanvasRenderingContext2D | null = null
  private coarse: OffscreenCanvas | null = null
  private coarseCtx: OffscreenCanvasRenderingContext2D | null = null
  private out: OffscreenCanvas | null = null
  private outCtx: OffscreenCanvasRenderingContext2D | null = null
  private img: ImageData | null = null
  private prev: Float32Array | null = null
  private last: Float32Array | null = null
  private readonly refine: boolean
  private readonly refineW: number

  constructor(
    private seg: ImageSegmenter,
    opts: PersonMaskOptions = {}
  ) {
    this.refine = opts.refine ?? true
    this.refineW = opts.refineWidth ?? REFINE_W
  }

  /** Forget the previous frame (after a seek), so smoothing does not blend unrelated frames. */
  reset(): void {
    this.prev = null
  }

  /** Person confidence (0..1) from the model, at the model's resolution. */
  private confidence(source: CanvasImageSource, srcW: number, srcH: number): { data: Float32Array; w: number; h: number } {
    const w = MODEL_INPUT
    const h = Math.max(16, Math.round((MODEL_INPUT * srcH) / srcW))
    if (!this.input || this.input.width !== w || this.input.height !== h) {
      this.input = new OffscreenCanvas(w, h)
      this.inputCtx = this.input.getContext('2d')
      this.prev = null
    }
    this.inputCtx!.drawImage(source, 0, 0, w, h)
    const result = this.seg.segment(this.input)
    try {
      const masks = result.confidenceMasks ?? []
      const m0 = masks[0]
      if (masks.length === 1) return { data: new Float32Array(m0.getAsFloat32Array()), w: m0.width, h: m0.height }
      // Multi-class: 0 background, 1 hair, 2 body skin, 3 face skin, 4 clothes, 5 others
      // (accessories / objects). The person is hair + skin + clothes; "others" often catches
      // things in the room, so it is left out.
      const data = new Float32Array(m0.width * m0.height)
      for (let k = 1; k <= Math.min(4, masks.length - 1); k++) {
        const m = masks[k].getAsFloat32Array()
        for (let i = 0; i < data.length; i++) data[i] += m[i]
      }
      for (let i = 0; i < data.length; i++) data[i] = Math.min(1, data[i])
      return { data, w: m0.width, h: m0.height }
    } finally {
      result.close()
    }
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
    const c = this.confidence(source, srcW, srcH)
    let data = c.data

    // motion-aware temporal smoothing at model resolution
    if (temporal && this.prev && this.prev.length === data.length) {
      const prev = this.prev
      for (let i = 0; i < data.length; i++) {
        const d = Math.abs(data[i] - prev[i])
        const keep = 0.6 * Math.max(0, 1 - d * 5) // still → blend, moving → follow
        data[i] = data[i] + (prev[i] - data[i]) * keep
      }
    }
    this.prev = data

    let w = c.w
    let h = c.h
    if (this.refine) {
      // upsample the coarse mask and run a guided filter with the camera image as guide
      w = this.refineW
      h = Math.max(16, Math.round((this.refineW * srcH) / srcW))
      if (!this.guide || this.guide.width !== w || this.guide.height !== h) {
        this.guide = new OffscreenCanvas(w, h)
        this.guideCtx = this.guide.getContext('2d', { willReadFrequently: true })
        this.coarse = new OffscreenCanvas(c.w, c.h)
        this.coarseCtx = this.coarse.getContext('2d', { willReadFrequently: true })
      }
      if (this.coarse!.width !== c.w || this.coarse!.height !== c.h) {
        this.coarse!.width = c.w
        this.coarse!.height = c.h
      }
      // coarse confidence → grey image → bilinear upscale
      const cImg = new ImageData(c.w, c.h)
      for (let i = 0, j = 0; i < data.length; i++, j += 4) {
        const v = Math.round(data[i] * 255)
        cImg.data[j] = v
        cImg.data[j + 1] = v
        cImg.data[j + 2] = v
        cImg.data[j + 3] = 255
      }
      this.coarseCtx!.putImageData(cImg, 0, 0)
      const g = this.guideCtx!
      g.imageSmoothingQuality = 'high'
      g.drawImage(this.coarse!, 0, 0, w, h)
      const up = g.getImageData(0, 0, w, h).data
      g.drawImage(source, 0, 0, w, h)
      const px = g.getImageData(0, 0, w, h).data
      const n = w * h
      const I = new Float32Array(n)
      const P = new Float32Array(n)
      for (let i = 0, j = 0; i < n; i++, j += 4) {
        I[i] = (0.299 * px[j] + 0.587 * px[j + 1] + 0.114 * px[j + 2]) / 255
        P[i] = up[j] / 255
      }
      const r = Math.max(2, Math.round(w / 64))
      data = guidedFilter(I, P, w, h, r, 0.002)
    }
    this.last = data

    if (!this.out || this.out.width !== w || this.out.height !== h) {
      this.out = new OffscreenCanvas(w, h)
      this.outCtx = this.out.getContext('2d')
      this.img = new ImageData(w, h)
    }
    // a narrow transition band: crisp edges, softness widens it a little
    const edge = 0.04 + 0.22 * softness
    const lo = Math.max(0.01, sensitivity - edge / 2)
    const hi = Math.min(0.99, sensitivity + edge / 2)
    const out = this.img!.data
    for (let i = 0, j = 0; i < data.length; i++, j += 4) {
      out[j] = 255
      out[j + 1] = 255
      out[j + 2] = 255
      out[j + 3] = Math.round(smoothstep(lo, hi, data[i]) * 255)
    }
    this.outCtx!.putImageData(this.img!, 0, 0)
    return this.out
  }

  /** Mean person coverage of the last mask (0..1) — used by the self-test. */
  coverage(): number {
    const d = this.last ?? this.prev
    if (!d) return 0
    let s = 0
    for (let i = 0; i < d.length; i++) s += Math.min(1, Math.max(0, d[i]))
    return s / d.length
  }
}
