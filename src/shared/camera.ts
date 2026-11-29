import type { CameraKeyframe, CameraShape } from './types'

/** Geometry of each camera shape: width/height and corner radius as a fraction of the shorter side. */
export const CAMERA_SHAPES: Record<CameraShape, { aspect: number; radius: number; label: string }> = {
  circle: { aspect: 1, radius: 0.5, label: 'دائرة' },
  square: { aspect: 1, radius: 0.14, label: 'مربع' },
  portrait: { aspect: 3 / 4, radius: 0.1, label: 'طولي' },
  cutout: { aspect: 3 / 4, radius: 0, label: 'مقصوص' }
}

export const DEFAULT_CAMERA_SIZE: Record<CameraShape, number> = {
  circle: 0.26,
  square: 0.26,
  portrait: 0.38,
  cutout: 0.55
}

/** Default spot: bottom-left corner. In Arabic (RTL) interfaces the important content usually sits on the right. */
export function defaultKeyframe(shape: CameraShape, frameAspect = 16 / 9): CameraKeyframe {
  const size = DEFAULT_CAMERA_SIZE[shape]
  const h = size // in units of the frame's shorter side
  const w = h * CAMERA_SHAPES[shape].aspect
  // convert from short-side units to frame fractions
  const fw = frameAspect >= 1 ? w / frameAspect : w
  const fh = frameAspect >= 1 ? h : h * frameAspect
  const margin = 0.04
  return {
    t: 0,
    x: margin + fw / 2,
    y: shape === 'cutout' ? 1 - fh / 2 : 1 - margin - fh / 2,
    size,
    shape
  }
}
