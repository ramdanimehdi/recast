// recast-capture — native macOS screen recorder for Recast.
//
// Why native: since macOS 15.4, ScreenCaptureKit ignores NSWindow sharingType, so Electron's
// setContentProtection no longer keeps Recast's own windows (control bar, camera bubble) out of a
// Chromium screen capture. Here we build the SCContentFilter ourselves and exclude every window of
// the Recast app, record at the display's native pixel size and encode with VideoToolbox.
//
// Usage:
//   recast-capture --display <CGDirectDisplayID> --out <file.mov> --exclude-pid <pid>
//                  [--fps 60] [--bitrate 40000000] [--hide-cursor]
//   recast-capture --check            (prints permission/availability and exits)
//
// stdin commands (one per line): pause | resume | stop
// stdout: one JSON object per line: ready, started, paused, resumed, stopped, error.
//
// The movie is written with 2-second fragments, so a crash keeps everything up to the last 2 s.

import AVFoundation
import CoreMedia
import Foundation
import ScreenCaptureKit

setvbuf(stdout, nil, _IOLBF, 0)

func emit(_ obj: [String: Any]) {
  if let data = try? JSONSerialization.data(withJSONObject: obj),
     let line = String(data: data, encoding: .utf8) {
    print(line)
    fflush(stdout)
  }
}

func fail(_ message: String) -> Never {
  emit(["event": "error", "message": message])
  exit(1)
}

struct Options {
  var displayID: CGDirectDisplayID = CGMainDisplayID()
  var out: String = ""
  var excludePID: pid_t = 0
  var fps: Int = 60
  var bitrate: Int = 0
  var hideCursor = false
  var check = false
}

func parseOptions() -> Options {
  var o = Options()
  var args = CommandLine.arguments.dropFirst().makeIterator()
  while let a = args.next() {
    switch a {
    case "--display": o.displayID = CGDirectDisplayID(args.next().flatMap { UInt32($0) } ?? CGMainDisplayID())
    case "--out": o.out = args.next() ?? ""
    case "--exclude-pid": o.excludePID = pid_t(args.next().flatMap { Int32($0) } ?? 0)
    case "--fps": o.fps = args.next().flatMap { Int($0) } ?? 60
    case "--bitrate": o.bitrate = args.next().flatMap { Int($0) } ?? 0
    case "--hide-cursor": o.hideCursor = true
    case "--check": o.check = true
    default: break
    }
  }
  return o
}

final class Recorder: NSObject, SCStreamOutput, SCStreamDelegate, @unchecked Sendable {
  let opts: Options
  let queue = DispatchQueue(label: "recast.capture.frames")
  var stream: SCStream?
  var writer: AVAssetWriter?
  var input: AVAssetWriterInput?
  var width = 0
  var height = 0

  // timing (all on `queue`)
  var firstPTS: CMTime?
  var lastPTS: CMTime = .zero
  var paused = false
  var pauseStarted: CMTime?
  var pausedTotal: CMTime = .zero
  var stopping = false
  var frames = 0

  init(opts: Options) { self.opts = opts }

  func start() async {
    let content: SCShareableContent
    do {
      content = try await SCShareableContent.excludingDesktopWindows(false, onScreenWindowsOnly: false)
    } catch {
      fail("screen-permission: \(error.localizedDescription)")
    }
    guard let display = content.displays.first(where: { $0.displayID == opts.displayID }) ?? content.displays.first else {
      fail("display-not-found")
    }
    let excluded = content.applications.filter { $0.processID == opts.excludePID }
    let filter = SCContentFilter(display: display, excludingApplications: excluded, exceptingWindows: [])

    // Native pixel size (Retina), not the point size.
    if let mode = CGDisplayCopyDisplayMode(display.displayID) {
      width = mode.pixelWidth
      height = mode.pixelHeight
    } else {
      width = display.width * 2
      height = display.height * 2
    }
    width -= width % 2
    height -= height % 2

    let cfg = SCStreamConfiguration()
    cfg.width = width
    cfg.height = height
    cfg.minimumFrameInterval = CMTime(value: 1, timescale: CMTimeScale(opts.fps))
    cfg.showsCursor = !opts.hideCursor
    cfg.pixelFormat = kCVPixelFormatType_420YpCbCr8BiPlanarVideoRange
    cfg.queueDepth = 8
    cfg.colorSpaceName = CGColorSpace.sRGB

    do {
      try setupWriter()
    } catch {
      fail("writer: \(error.localizedDescription)")
    }

    let s = SCStream(filter: filter, configuration: cfg, delegate: self)
    do {
      try s.addStreamOutput(self, type: .screen, sampleHandlerQueue: queue)
      try await s.startCapture()
    } catch {
      fail("capture: \(error.localizedDescription)")
    }
    stream = s
    emit(["event": "ready", "width": width, "height": height, "excludedApps": excluded.count])
  }

  func setupWriter() throws {
    let url = URL(fileURLWithPath: opts.out)
    try? FileManager.default.removeItem(at: url)
    let w = try AVAssetWriter(outputURL: url, fileType: .mov)
    w.movieFragmentInterval = CMTime(seconds: 2, preferredTimescale: 600)
    // H.264 hardware encoders top out around 4096 px wide; use HEVC for 5K/6K displays.
    let useHEVC = width > 4096 || height > 4096
    let pixels = Double(width * height)
    let autoBitrate = Int(min(120e6, max(12e6, pixels * Double(opts.fps) * 0.12)))
    var compression: [String: Any] = [
      AVVideoAverageBitRateKey: opts.bitrate > 0 ? opts.bitrate : autoBitrate,
      AVVideoExpectedSourceFrameRateKey: opts.fps,
      AVVideoMaxKeyFrameIntervalKey: opts.fps * 2,
      AVVideoAllowFrameReorderingKey: false
    ]
    if !useHEVC { compression[AVVideoProfileLevelKey] = AVVideoProfileLevelH264HighAutoLevel }
    let settings: [String: Any] = [
      AVVideoCodecKey: useHEVC ? AVVideoCodecType.hevc : AVVideoCodecType.h264,
      AVVideoWidthKey: width,
      AVVideoHeightKey: height,
      AVVideoCompressionPropertiesKey: compression
    ]
    let i = AVAssetWriterInput(mediaType: .video, outputSettings: settings)
    i.expectsMediaDataInRealTime = true
    guard w.canAdd(i) else { throw NSError(domain: "recast", code: 1, userInfo: [NSLocalizedDescriptionKey: "cannot add video input"]) }
    w.add(i)
    writer = w
    input = i
  }

  // MARK: SCStreamOutput

  func stream(_ stream: SCStream, didOutputSampleBuffer sb: CMSampleBuffer, of type: SCStreamOutputType) {
    guard type == .screen, !stopping, sb.isValid else { return }
    // Skip idle/blank frames: ScreenCaptureKit only sends .complete frames when pixels changed.
    if let attachments = CMSampleBufferGetSampleAttachmentsArray(sb, createIfNecessary: false) as? [[SCStreamFrameInfo: Any]],
       let raw = attachments.first?[.status] as? Int,
       let status = SCFrameStatus(rawValue: raw), status != .complete {
      return
    }
    guard let writer, let input else { return }
    let pts = CMSampleBufferGetPresentationTimeStamp(sb)

    if paused {
      if pauseStarted == nil { pauseStarted = pts }
      return
    }
    if let ps = pauseStarted {
      pausedTotal = CMTimeAdd(pausedTotal, CMTimeSubtract(pts, ps))
      pauseStarted = nil
    }

    if firstPTS == nil {
      firstPTS = pts
      writer.startWriting()
      writer.startSession(atSourceTime: .zero)
      emit(["event": "started", "width": width, "height": height])
    }
    guard writer.status == .writing, input.isReadyForMoreMediaData else { return }

    let t = CMTimeSubtract(CMTimeSubtract(pts, firstPTS!), pausedTotal)
    if CMTimeCompare(t, lastPTS) <= 0 && frames > 0 { return }
    var timing = CMSampleTimingInfo(duration: .invalid, presentationTimeStamp: t, decodeTimeStamp: .invalid)
    var retimed: CMSampleBuffer?
    CMSampleBufferCreateCopyWithNewTiming(allocator: kCFAllocatorDefault, sampleBuffer: sb, sampleTimingEntryCount: 1, sampleTimingArray: &timing, sampleBufferOut: &retimed)
    if let r = retimed, input.append(r) {
      lastPTS = t
      frames += 1
    }
  }

  func stream(_ stream: SCStream, didStopWithError error: Error) {
    emit(["event": "error", "message": "stream-stopped: \(error.localizedDescription)"])
    stop()
  }

  // MARK: commands

  func setPaused(_ p: Bool) {
    queue.async {
      self.paused = p
      emit(["event": p ? "paused" : "resumed"])
    }
  }

  func stop() {
    queue.async {
      if self.stopping { return }
      self.stopping = true
      Task {
        try? await self.stream?.stopCapture()
        self.queue.async {
          guard let writer = self.writer, let input = self.input, writer.status == .writing else {
            emit(["event": "stopped", "duration": 0, "frames": 0])
            exit(0)
          }
          // Hold the last frame until "now": a still screen sends no frames, but the recording
          // must last as long as the coach talked.
          var end = self.lastPTS
          if let first = self.firstPTS {
            let now = CMClockGetTime(CMClockGetHostTimeClock())
            var paused = self.pausedTotal
            if let ps = self.pauseStarted { paused = CMTimeAdd(paused, CMTimeSubtract(now, ps)) }
            let wall = CMTimeSubtract(CMTimeSubtract(now, first), paused)
            if CMTimeCompare(wall, end) > 0 { end = wall }
          }
          input.markAsFinished()
          writer.endSession(atSourceTime: end)
          writer.finishWriting {
            if writer.status == .failed {
              emit(["event": "error", "message": "finish: \(writer.error?.localizedDescription ?? "unknown")"])
              exit(1)
            }
            emit(["event": "stopped", "duration": CMTimeGetSeconds(end), "frames": self.frames])
            exit(0)
          }
        }
      }
    }
  }
}

let opts = parseOptions()

if opts.check {
  Task {
    do {
      let c = try await SCShareableContent.excludingDesktopWindows(false, onScreenWindowsOnly: true)
      emit(["event": "check", "ok": true, "displays": c.displays.map { Int($0.displayID) }])
      exit(0)
    } catch {
      emit(["event": "check", "ok": false, "message": error.localizedDescription])
      exit(2)
    }
  }
  dispatchMain()
}

guard !opts.out.isEmpty else { fail("missing --out") }
let recorder = Recorder(opts: opts)

// stdin command loop
Thread.detachNewThread {
  while let line = readLine() {
    switch line.trimmingCharacters(in: .whitespacesAndNewlines) {
    case "pause": recorder.setPaused(true)
    case "resume": recorder.setPaused(false)
    case "stop": recorder.stop()
    default: break
    }
  }
  // Parent closed stdin (app quit/crash): finish the file cleanly.
  recorder.stop()
}

signal(SIGTERM, SIG_IGN)
let term = DispatchSource.makeSignalSource(signal: SIGTERM, queue: .main)
term.setEventHandler { recorder.stop() }
term.resume()

Task { await recorder.start() }
dispatchMain()
