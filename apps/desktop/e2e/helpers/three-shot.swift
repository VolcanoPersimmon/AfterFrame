// Remux the committed HEVC stream at two rates, with no hardware encoder.
// The third shot in the spec uses the original 30 fps video and its audio.
import AVFoundation

let args = CommandLine.arguments
let source = AVURLAsset(url: URL(fileURLWithPath: args[1]))
let track = try await source.loadTracks(withMediaType: .video).first!
let format = try await track.load(.formatDescriptions).first!
for (index, step) in [CMTime(value: 1, timescale: 25), CMTime(value: 1001, timescale: 30000)].enumerated() {
    let writer = try AVAssetWriter(outputURL: URL(fileURLWithPath: args[index + 2]), fileType: .mov)
    let input = AVAssetWriterInput(mediaType: .video, outputSettings: nil, sourceFormatHint: format)
    input.mediaTimeScale = step.timescale
    writer.add(input)
    guard writer.startWriting() else { throw writer.error! }
    writer.startSession(atSourceTime: .zero)
    var frame: Int32 = 0
    for _ in 0..<3 {
        let reader = try AVAssetReader(asset: source)
        let output = AVAssetReaderTrackOutput(track: track, outputSettings: nil)
        reader.add(output)
        guard reader.startReading() else { throw reader.error! }
        while let sample = output.copyNextSampleBuffer() {
            while !input.isReadyForMoreMediaData {
                if let error = writer.error { throw error }
                try await Task.sleep(nanoseconds: 1_000_000)
            }
            let pts = CMTimeMultiply(step, multiplier: frame)
            var timing = CMSampleTimingInfo(duration: step, presentationTimeStamp: pts, decodeTimeStamp: pts)
            var copy: CMSampleBuffer?
            CMSampleBufferCreateCopyWithNewTiming(allocator: nil, sampleBuffer: sample, sampleTimingEntryCount: 1,
                                                  sampleTimingArray: &timing, sampleBufferOut: &copy)
            guard input.append(copy!) else { throw writer.error! }
            frame += 1
        }
    }
    input.markAsFinished()
    await writer.finishWriting()
    if let error = writer.error { throw error }
}
