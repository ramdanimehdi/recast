import { ImageSegmenter } from '@mediapipe/tasks-vision'

/**
 * On-device person isolation (MediaPipe, bundled with the app: no video ever leaves the machine).
 *
 * Quality pipeline per camera frame:
 *  1. Only the part of the camera picture that can be shown (see maskRegion) goes to the model, as
 *     a square: the 256 px model then sees the coach undistorted and about twice as large as when
 *     it was given the whole 16:9 frame.
 *  2. Multi-class selfie model (background / hair / skin / clothes) — far better on hair than the
 *     single-class model.
 *  3. Motion-aware temporal smoothing: still areas are blended with the previous frame (no
 *     flicker), moving areas follow the current frame (no ghost trail).
 *  4. Clean-up: small islands away from the coach (a lamp, a picture on the wall) are dropped and
 *     pinholes inside the body are closed.
 *  5. Guided filter with the camera image itself as the guide: the coarse mask edges snap to the
 *     real edges of the person (hair, shoulders). The coefficients are computed at model
 *     resolution and applied at the display resolution, so edges are smooth, not stair-stepped.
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
/** Dev timing of each stage, in ms summed over calls (read by the SegTest tool). */
export const segProfile = { seg: 0, read0: 0, read1: 0, draw: 0, model: 0, clean: 0, coeff: 0, guide: 0, apply: 0, put: 0, n: 0 }
const REFINE_W = 512

export interface Region {
  x: number
  y: number
  w: number
  h: number
}

/** A person mask (white where the person is) and the part of the camera frame it covers. */
export interface MaskFrame {
  canvas: OffscreenCanvas
  /** In camera-frame pixels. */
  region: Region
}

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
 * Guided filter coefficients (He et al.) for a grey guide I and an input mask p, both w×h in 0..1.
 * Fills a and b (already averaged), so that the filtered mask is a·I + b at any resolution.
 */
export function guidedCoefficients(
  I: Float32Array,
  p: Float32Array,
  w: number,
  h: number,
  r: number,
  eps: number,
  a: Float32Array,
  b: Float32Array
): void {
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
  for (let i = 0; i < n; i++) {
    const varI = corrII[i] - meanI[i] * meanI[i]
    const covIP = corrIP[i] - meanI[i] * meanP[i]
    II[i] = covIP / (varI + eps)
    IP[i] = meanP[i] - II[i] * meanI[i]
  }
  boxMean(II, w, h, r, tmp, a)
  boxMean(IP, w, h, r, tmp, b)
}

/** Guided filter at one resolution: an edge-aware version of p that follows the edges of I. */
export function guidedFilter(I: Float32Array, p: Float32Array, w: number, h: number, r: number, eps: number): Float32Array {
  const a = new Float32Array(w * h)
  const b = new Float32Array(w * h)
  guidedCoefficients(I, p, w, h, r, eps, a, b)
  for (let i = 0; i < a.length; i++) a[i] = a[i] * I[i] + b[i]
  return a
}

/**
 * Removes what is not the coach from a w×h confidence map, in place:
 *  - islands much smaller than the main body (things in the room the model took for a person),
 *  - pinholes fully inside the body.
 * A detached hand or forearm is far bigger than the island limit and is kept.
 */
export function cleanMask(data: Float32Array, w: number, h: number, labels: Int32Array, stack: Int32Array): void {
  const n = w * h
  labels.fill(0)
  const areas: number[] = [0]
  const touches: boolean[] = [false]
  // label 4-connected components of both kinds: person (> 0.5) gets a positive id, the rest a negative one
  let nextId = 1
  for (let start = 0; start < n; start++) {
    if (labels[start] !== 0) continue
    const person = data[start] > 0.5
    const id = nextId++
    const tag = person ? id : -id
    let area = 0
    let border = false
    let top = 0
    stack[top++] = start
    labels[start] = tag
    while (top > 0) {
      const i = stack[--top]
      area++
      const x = i % w
      const y = (i - x) / w
      if (x === 0 || y === 0 || x === w - 1 || y === h - 1) border = true
      if (x > 0 && labels[i - 1] === 0 && data[i - 1] > 0.5 === person) {
        labels[i - 1] = tag
        stack[top++] = i - 1
      }
      if (x < w - 1 && labels[i + 1] === 0 && data[i + 1] > 0.5 === person) {
        labels[i + 1] = tag
        stack[top++] = i + 1
      }
      if (y > 0 && labels[i - w] === 0 && data[i - w] > 0.5 === person) {
        labels[i - w] = tag
        stack[top++] = i - w
      }
      if (y < h - 1 && labels[i + w] === 0 && data[i + w] > 0.5 === person) {
        labels[i + w] = tag
        stack[top++] = i + w
      }
    }
    areas[id] = area
    touches[id] = border
  }
  let largest = 0
  for (let i = 0; i < n; i++) if (labels[i] > 0 && areas[labels[i]] > largest) largest = areas[labels[i]]
  if (largest === 0) return
  const islandLimit = Math.max(12, largest * ISLAND_FRACTION)
  const holeLimit = n * HOLE_FRACTION
  // a hole is closed only when the body around it is kept
  const owner: number[] = []
  for (let i = 0; i < n; i++) {
    const l = labels[i]
    if (l >= 0 || owner[-l] !== undefined) continue
    const x = i % w
    if (x > 0 && labels[i - 1] > 0) owner[-l] = labels[i - 1]
    else if (x < w - 1 && labels[i + 1] > 0) owner[-l] = labels[i + 1]
    else if (i >= w && labels[i - w] > 0) owner[-l] = labels[i - w]
    else if (i + w < n && labels[i + w] > 0) owner[-l] = labels[i + w]
  }
  for (let i = 0; i < n; i++) {
    const l = labels[i]
    if (l > 0 && areas[l] < islandLimit) {
      // drop the island and its soft rim
      const x = i % w
      const y = (i - x) / w
      for (let dy = -2; dy <= 2; dy++) {
        const yy = y + dy
        if (yy < 0 || yy >= h) continue
        for (let dx = -2; dx <= 2; dx++) {
          const xx = x + dx
          if (xx < 0 || xx >= w) continue
          const j = yy * w + xx
          if (j === i || labels[j] < 0) data[j] = 0
        }
      }
    } else if (l < 0 && !touches[-l] && areas[-l] < holeLimit && areas[owner[-l]] >= islandLimit) data[i] = 1
  }
}

/** Islands smaller than this share of the main body are not the coach. */
const ISLAND_FRACTION = 0.015
/** Holes smaller than this share of the picture, fully inside the body, are closed. */
const HOLE_FRACTION = 0.0025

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
  private out: OffscreenCanvas | null = null
  private outCtx: OffscreenCanvasRenderingContext2D | null = null
  private img: ImageData | null = null
  private prev: Float32Array | null = null
  private conf: Float32Array | null = null
  private clean: Float32Array | null = null
  private labels: Int32Array | null = null
  private stack: Int32Array | null = null
  private lowI: Float32Array | null = null
  private a: Float32Array | null = null
  private b: Float32Array | null = null
  private hasPrev = false
  private prevRegion = ''
  private lastCoverage = 0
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
    this.hasPrev = false
  }

  /** Person confidence (0..1) from the model for what is drawn on the input canvas. */
  private confidence(): { data: Float32Array; w: number; h: number } {
    const Ta = performance.now()
    const result = this.seg.segment(this.input!)
    const Tb = performance.now()
    try {
      const masks = result.confidenceMasks ?? []
      const m0 = masks[0]
      const n = m0.width * m0.height
      if (!this.conf || this.conf.length !== n) this.conf = new Float32Array(n)
      const data = this.conf
      if (masks.length === 1) {
        data.set(m0.getAsFloat32Array())
        return { data, w: m0.width, h: m0.height }
      }
      // Multi-class: 0 background, 1 hair, 2 body skin, 3 face skin, 4 clothes, 5 others
      // (accessories / objects). The person is hair + skin + clothes; "others" often catches
      // things in the room, so it is left out. The classes sum to 1, so the person is what is
      // neither background nor "others": two masks to read back from the GPU instead of four.
      const bg = m0.getAsFloat32Array()
      const Tc = performance.now()
      const others = masks.length > 5 ? masks[5].getAsFloat32Array() : null
      for (let i = 0; i < n; i++) {
        const v = 1 - bg[i] - (others ? others[i] : 0)
        data[i] = v < 0 ? 0 : v > 1 ? 1 : v
      }
      segProfile.seg += Tb - Ta
      segProfile.read0 += Tc - Tb
      segProfile.read1 += performance.now() - Tc
      return { data, w: m0.width, h: m0.height }
    } finally {
      result.close()
    }
  }

  /**
   * @param sensitivity 0..1, higher keeps only what the model is surer is the person
   * @param softness 0..1, width of the soft edge
   * @param temporal blend with the previous frame to reduce flicker
   * @param region the part of the frame to isolate (default: all of it); the mask covers only it
   */
  update(
    source: CanvasImageSource,
    srcW: number,
    srcH: number,
    sensitivity: number,
    softness: number,
    temporal: boolean,
    region: Region = { x: 0, y: 0, w: srcW, h: srcH }
  ): MaskFrame {
    // model input: the region as a square, so the coach is as large and as undistorted as possible
    if (!this.input) {
      this.input = new OffscreenCanvas(MODEL_INPUT, MODEL_INPUT)
      this.inputCtx = this.input.getContext('2d', { willReadFrequently: true })
    }
    const key = `${region.x},${region.y},${region.w},${region.h}`
    if (key !== this.prevRegion) {
      this.prevRegion = key
      this.hasPrev = false
    }
    const T0 = performance.now()
    const ictx = this.inputCtx!
    ictx.imageSmoothingQuality = 'high'
    ictx.drawImage(source, region.x, region.y, region.w, region.h, 0, 0, MODEL_INPUT, MODEL_INPUT)
    const T1 = performance.now()
    const c = this.confidence()
    const T2 = performance.now()
    const cw = c.w
    const ch = c.h
    const cn = cw * ch
    const data = c.data

    // motion-aware temporal smoothing at model resolution
    if (!this.prev || this.prev.length !== cn) {
      this.prev = new Float32Array(cn)
      this.hasPrev = false
    }
    const prev = this.prev
    if (temporal && this.hasPrev) {
      for (let i = 0; i < cn; i++) {
        const d = Math.abs(data[i] - prev[i])
        const keep = 0.6 * Math.max(0, 1 - d * 5) // still → blend, moving → follow
        data[i] = data[i] + (prev[i] - data[i]) * keep
      }
    }
    prev.set(data)
    this.hasPrev = true

    if (!this.clean || this.clean.length !== cn) {
      this.clean = new Float32Array(cn)
      this.labels = new Int32Array(cn)
      this.stack = new Int32Array(cn)
      this.lowI = new Float32Array(cn)
      this.a = new Float32Array(cn)
      this.b = new Float32Array(cn)
    }
    const p = this.clean
    p.set(data)
    cleanMask(p, cw, ch, this.labels!, this.stack!)
    const T3 = performance.now()
    let cover = 0
    for (let i = 0; i < cn; i++) cover += p[i]
    this.lastCoverage = cover / cn

    // output size: the region at the refine width (or the model's own size without refinement)
    const w = this.refine ? this.refineW : cw
    const h = this.refine ? Math.max(16, Math.round((this.refineW * region.h) / region.w)) : ch
    if (!this.out || this.out.width !== w || this.out.height !== h) {
      this.out = new OffscreenCanvas(w, h)
      this.outCtx = this.out.getContext('2d')
      this.img = new ImageData(w, h)
    }
    // a narrow transition band: crisp edges, softness widens it a little
    const edge = 0.1 + 0.3 * softness
    const lo = Math.max(0.01, sensitivity - edge / 2)
    const hi = Math.min(0.99, sensitivity + edge / 2)
    const out = this.img!.data

    if (!this.refine) {
      for (let i = 0, j = 0; i < cn; i++, j += 4) {
        out[j] = out[j + 1] = out[j + 2] = 255
        out[j + 3] = Math.round(smoothstep(lo, hi, p[i]) * 255)
      }
      this.outCtx!.putImageData(this.img!, 0, 0)
      return { canvas: this.out, region }
    }

    // guided filter: coefficients from the model-resolution picture…
    const I = this.lowI!
    const a = this.a!
    const b = this.b!
    const small = ictx.getImageData(0, 0, cw, ch).data
    for (let i = 0, j = 0; i < cn; i++, j += 4) I[i] = (0.299 * small[j] + 0.587 * small[j + 1] + 0.114 * small[j + 2]) / 255
    guidedCoefficients(I, p, cw, ch, GUIDE_RADIUS, GUIDE_EPS, a, b)
    const T4 = performance.now()

    // …applied to the picture at display resolution, so the edge follows the real pixels
    if (!this.guide || this.guide.width !== w || this.guide.height !== h) {
      this.guide = new OffscreenCanvas(w, h)
      this.guideCtx = this.guide.getContext('2d', { willReadFrequently: true })
    }
    const g = this.guideCtx!
    g.imageSmoothingQuality = 'high'
    g.drawImage(source, region.x, region.y, region.w, region.h, 0, 0, w, h)
    const px = g.getImageData(0, 0, w, h).data
    const T5 = performance.now()
    const sx = cw / w
    const sy = ch / h
    for (let y = 0, j = 0; y < h; y++) {
      const fy = Math.min(ch - 1, Math.max(0, (y + 0.5) * sy - 0.5))
      const y0 = Math.floor(fy)
      const y1 = Math.min(ch - 1, y0 + 1)
      const wy = fy - y0
      const r0 = y0 * cw
      const r1 = y1 * cw
      for (let x = 0; x < w; x++, j += 4) {
        const fx = Math.min(cw - 1, Math.max(0, (x + 0.5) * sx - 0.5))
        const x0 = Math.floor(fx)
        const x1 = Math.min(cw - 1, x0 + 1)
        const wx = fx - x0
        const a0 = a[r0 + x0] + (a[r0 + x1] - a[r0 + x0]) * wx
        const a1 = a[r1 + x0] + (a[r1 + x1] - a[r1 + x0]) * wx
        const b0 = b[r0 + x0] + (b[r0 + x1] - b[r0 + x0]) * wx
        const b1 = b[r1 + x0] + (b[r1 + x1] - b[r1 + x0]) * wx
        const lum = (0.299 * px[j] + 0.587 * px[j + 1] + 0.114 * px[j + 2]) / 255
        const q = (a0 + (a1 - a0) * wy) * lum + b0 + (b1 - b0) * wy
        out[j] = out[j + 1] = out[j + 2] = 255
        out[j + 3] = Math.round(smoothstep(lo, hi, q) * 255)
      }
    }
    const T6 = performance.now()
    this.outCtx!.putImageData(this.img!, 0, 0)
    const T7 = performance.now()
    segProfile.draw += T1 - T0
    segProfile.model += T2 - T1
    segProfile.clean += T3 - T2
    segProfile.coeff += T4 - T3
    segProfile.guide += T5 - T4
    segProfile.apply += T6 - T5
    segProfile.put += T7 - T6
    segProfile.n++
    return { canvas: this.out, region }
  }

  /** Mean person coverage of the last mask (0..1) — used by the self-test. */
  coverage(): number {
    return this.lastCoverage
  }
}

/** Reach of the edge refinement, in model pixels. */
const GUIDE_RADIUS = 4
const GUIDE_EPS = 0.002
