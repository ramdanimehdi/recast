import { rm } from 'node:fs/promises'
import {
  ALL_FORMATS,
  Conversion,
  FilePathSource,
  FilePathTarget,
  Input,
  Mp4OutputFormat,
  Output,
  WebMOutputFormat
} from 'mediabunny'

export interface RemuxResult {
  file: string
  duration: number
  width: number | null
  height: number | null
  videoCodec: string | null
}

/**
 * MediaRecorder writes streamable WebM without duration or cues, which makes seeking
 * unreliable. This re-wraps the recorded packets (no re-encoding, so no quality loss and
 * it runs at disk speed) into a properly indexed file: MP4 for H.264, WebM otherwise.
 */
export async function remux(srcPath: string, dstBase: string): Promise<RemuxResult> {
  const input = new Input({ formats: ALL_FORMATS, source: new FilePathSource(srcPath) })
  try {
    const video = await input.getPrimaryVideoTrack()
    const videoCodec = video ? await video.getCodec() : null
    const audio = video ? null : await input.getPrimaryAudioTrack()
    const audioCodec = audio ? await audio.getCodec() : null
    // MP4 for H.264 / HEVC video and for AAC sound (the Mac's computer-sound track); WebM otherwise
    const useMp4 = videoCodec === 'avc' || videoCodec === 'hevc' || audioCodec === 'aac'
    const dst = `${dstBase}.${useMp4 ? 'mp4' : 'webm'}`
    await rm(dst, { force: true })

    const output = new Output({
      format: useMp4 ? new Mp4OutputFormat() : new WebMOutputFormat(),
      target: new FilePathTarget(dst)
    })
    const conversion = await Conversion.init({ input, output, showWarnings: false })
    if (!conversion.isValid) {
      const reasons = conversion.discardedTracks.map((d) => d.reason).join(', ')
      throw new Error(`remux not possible: ${reasons}`)
    }
    await conversion.execute()

    // Read back the clean file for exact metadata.
    const check = new Input({ formats: ALL_FORMATS, source: new FilePathSource(dst) })
    try {
      const v = await check.getPrimaryVideoTrack()
      return {
        file: dst,
        duration: await check.computeDuration(),
        width: v ? await v.getDisplayWidth() : null,
        height: v ? await v.getDisplayHeight() : null,
        videoCodec
      }
    } finally {
      check.dispose()
    }
  } finally {
    input.dispose()
  }
}
