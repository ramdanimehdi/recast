// Shared data model between main, preload and renderer.
// Coordinates in the mouse track are normalized (0..1) relative to the recorded display,
// so they stay valid whatever the capture resolution or output aspect ratio.

export interface DisplayInfo {
  id: string
  /** Bounds in DIP (logical points). */
  bounds: { x: number; y: number; width: number; height: number }
  scaleFactor: number
  /** Physical pixel size (bounds * scaleFactor) — the size we capture at. */
  pixelWidth: number
  pixelHeight: number
}

export interface CaptureSource {
  id: string
  name: string
  kind: 'screen' | 'window'
  displayId: string
  thumbnail: string // data URL
}

/** [t (s), x (0..1), y (0..1)] — compact for long recordings. */
export type MoveSample = [number, number, number]

export interface ClickEvent {
  t: number
  x: number
  y: number
  button: 'left' | 'right' | 'middle'
}

export interface ScrollEvent {
  t: number
  x: number
  y: number
  rotation: number
  direction: 'vertical' | 'horizontal'
}

/**
 * Keyboard activity. For privacy, plain typing is stored without the key itself;
 * only shortcuts (with a modifier) keep the key code, for the future "show shortcuts" feature.
 */
export interface KeyEvent {
  t: number
  kind: 'type' | 'shortcut'
  keycode?: number
  modifiers?: string[]
}

export interface MouseTrack {
  version: 1
  display: DisplayInfo
  /** Whether click/scroll/key hooks were available (mac needs Accessibility permission). */
  hooksAvailable: boolean
  duration: number
  moves: MoveSample[]
  clicks: ClickEvent[]
  scrolls: ScrollEvent[]
  keys: KeyEvent[]
}

export type AspectRatio = '16:9' | '9:16' | '1:1' | '4:5'

export interface Background {
  kind: 'gradient' | 'color'
  colors: string[] // 1 color for 'color', 2+ for gradient
  angle: number // degrees, gradients only
}

/** Brand template ("قالب الهوية"). */
export interface BrandStyle {
  id: string
  name: string
  background: Background
  /** Padding as a fraction of the shorter output side. */
  padding: number
  /** Corner radius as a fraction of the shorter output side. */
  radius: number
  /** Shadow strength 0..1. */
  shadow: number
  clickRingColor: string
  showClickRings: boolean
}

export interface ZoomSegment {
  id: string
  start: number // seconds, includes the ease-in
  end: number // seconds, includes the ease-out
  scale: number // 1.2 .. 3
  /** 'auto' segments follow the cursor; 'manual' may pin a fixed center. */
  source: 'auto' | 'manual'
  /** Optional fixed focus point (normalized). When absent, the camera follows the cursor. */
  center?: { x: number; y: number }
}

export type CameraShape = 'circle' | 'square' | 'portrait' | 'cutout'

/**
 * Where the camera is at time t. x/y = centre as a fraction of the frame (the display while
 * recording, the output canvas in the editor), size = height as a fraction of the frame's
 * shorter side. Recorded live while the coach drags/resizes the bubble.
 */
export interface CameraKeyframe {
  t: number
  x: number
  y: number
  size: number
  shape: CameraShape
}

export type CameraBackground = 'original' | 'blur' | 'brand' | 'preset' | 'image'

export interface CameraSettings {
  file: string
  /** Seconds the camera started after the screen (negative = before). */
  offset: number
  enabled: boolean
  mirror: boolean
  background: CameraBackground
  /** Virtual background from the built-in library (when background = 'preset'). */
  presetId?: string
  imageFile: string | null
  /** Person-mask threshold 0..1 (higher = stricter). */
  sensitivity: number
  /** Edge feathering 0..1. */
  softness: number
  keyframes: CameraKeyframe[]
}

/** A part of the recording left out of the export (a long pause). Times in recording seconds. */
export interface CutSegment {
  id: string
  start: number
  end: number
  source: 'silence'
}

/** A part the coach removed by hand (a mistake, a long wait). Always applied. Recording seconds. */
export interface TrimSegment {
  id: string
  start: number
  end: number
}

/** A rectangle of the screen hidden in the video (a phone number, an email, a balance). */
export interface BlurRegion {
  id: string
  start: number // recording seconds
  end: number
  /** Top-left corner and size as fractions of the recorded screen, so it follows the zoom. */
  x: number
  y: number
  w: number
  h: number
  /** 'solid' covers the area completely, 'blur' averages it into large soft cells. */
  kind: 'blur' | 'solid'
  /** 0..1, for 'blur'. */
  strength: number
}

export interface SilenceSettings {
  /** Cuts are applied to the preview and the export only when on. */
  enabled: boolean
  /** 0..1: where between the noise floor and the voice level a window counts as silence. */
  threshold: number
  /** Pauses shorter than this (seconds) are kept. */
  minSilence: number
  /** Seconds of pause kept on each side of a cut so speech is never clipped. */
  padding: number
  /** Never cut while the coach clicks, types or scrolls (a silent demo on screen). */
  keepActivity: boolean
}

export type CaptionAnimation = 'none' | 'fade' | 'pop' | 'slide' | 'typewriter' | 'words'
export type CaptionBox = 'none' | 'line' | 'block' | 'word'
export type CaptionShadow = 'none' | 'soft' | 'hard' | 'glow'

/** How a caption looks. Sizes are fractions so they scale with the export resolution. */
export interface CaptionStyle {
  /** Font id from CAPTION_FONTS (bundled, so the export looks the same on every machine). */
  font: string
  bold: boolean
  /** Text height as a fraction of the output's shorter side. */
  size: number
  color: string
  /** Colour of words written between *stars*, and of the current word in "words" animation. */
  accent: string
  /** Outline width as a fraction of the font size (0 = none). */
  stroke: number
  strokeColor: string
  shadow: CaptionShadow
  shadowColor: string
  /** Background: none, one pill per line, one block, or a pill behind highlighted words. */
  box: CaptionBox
  boxColor: string
  boxOpacity: number
  animation: CaptionAnimation
  align: 'center' | 'start' | 'end'
}

/** Text written on the video. Times in recording seconds (like zooms), so removed pauses apply. */
export interface Caption {
  id: string
  start: number
  end: number
  text: string
  /** Centre of the text block, as a fraction of the output frame. */
  x: number
  y: number
  /** Lines wrap at this fraction of the output width. */
  width: number
  templateId: string
  style: CaptionStyle
}

export interface ExportSettings {
  resolution: 720 | 1080 | 2160
  fps: 30 | 60
}

export interface MusicSettings {
  /** File name inside the session folder. */
  file: string
  /** Name shown to the coach (the original file name). */
  name: string
  /** 0..1 */
  volume: number
  /** Lower the music while the coach speaks. */
  duck: boolean
  /** Start again when the track ends before the video. */
  loop: boolean
}

export interface TitleCard {
  enabled: boolean
  title: string
  subtitle: string
  /** Seconds. */
  duration: number
}

export interface TitleCards {
  intro: TitleCard
  outro: TitleCard
  /** The coach's logo as a PNG data URL, shown on both cards. */
  logo: string | null
}

export interface Project {
  version: 1
  id: string
  name: string
  createdAt: string
  duration: number
  media: {
    screen: string // file name inside the session folder
    mic: string | null
    /** Seconds the mic started after the screen (negative = before). */
    micOffset?: number
    /** Sound of the computer itself (videos, calls), recorded on its own track. */
    system?: string | null
    systemOffset?: number
  }
  /** Loudness of each recorded track in the export (1 = as recorded). */
  mix?: { mic: number; system: number }
  /** Background music under the voice. */
  music?: MusicSettings | null
  /** Title cards played before and after the recording. */
  cards?: TitleCards
  camera?: CameraSettings | null
  videoSize: { width: number; height: number }
  aspect: AspectRatio
  style: BrandStyle
  zooms: ZoomSegment[]
  autoZoomGenerated: boolean
  /** Pauses removed from the export (only applied when silence.enabled). */
  cuts?: CutSegment[]
  silence?: SilenceSettings
  /** Parts removed by hand. */
  trims?: TrimSegment[]
  /** Areas of the screen hidden in the video. */
  blurs?: BlurRegion[]
  captions?: Caption[]
  /** Part of the recording chosen for export (recording seconds). null = the whole recording. */
  range?: { start: number; end: number } | null
  export: ExportSettings
}

export type SessionStatus = 'recording' | 'processing' | 'ready' | 'interrupted' | 'failed'

export interface SessionSummary {
  id: string
  name: string
  createdAt: string
  status: SessionStatus
  duration: number
  dir: string
}

export interface RecordingOptions {
  sourceId: string
  displayId: string
  micDeviceId: string | null
  cameraDeviceId: string | null
  cameraShape: CameraShape
  cameraBackground: CameraBackground
  cameraPreset: string
  fps: 30 | 60
  styleId: string
  /** Also record the computer's own sound (videos, calls). */
  systemAudio?: boolean
  /** Script shown to the coach while recording (never part of the video). Empty = no teleprompter. */
  prompterText?: string
}

export interface PermissionState {
  platform: NodeJS.Platform | string
  screen: 'granted' | 'denied' | 'not-determined' | 'restricted' | 'unknown'
  microphone: 'granted' | 'denied' | 'not-determined' | 'restricted' | 'unknown'
  camera: 'granted' | 'denied' | 'not-determined' | 'restricted' | 'unknown'
  accessibility: boolean
}

export type ControlState =
  | { phase: 'idle' }
  | { phase: 'countdown'; seconds: number }
  | { phase: 'recording'; elapsed: number; paused: boolean }
  | { phase: 'processing'; message: string }

/** State pushed to the floating camera bubble window. */
export interface BubbleState {
  deviceId: string
  shape: CameraShape
  mirror: boolean
  background: CameraBackground
  presetId: string
  styleId: string
}

/** In-app update, as the home screen shows it. */
export type UpdateState =
  | { status: 'idle' }
  | { status: 'none'; current: string }
  | { status: 'available'; version: string; size: number; notes: string }
  | { status: 'downloading'; version: string; progress: number }
  | { status: 'ready'; version: string }
  | { status: 'error'; version?: string; message: string }

/** Free on-device speech-to-text (Whisper). */
export type AsrModelId = 'turbo' | 'small'
export interface AsrModelStatus {
  id: AsrModelId
  repo: string
  ready: boolean
}
