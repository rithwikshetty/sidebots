import AVFoundation
import Foundation
import Speech

@main
struct Dictation {
  static func report(_ line: String) {
    FileHandle.standardOutput.write(Data((line + "\n").utf8))
  }

  static func main() async {
    do {
      guard SpeechTranscriber.isAvailable,
            let locale = await SpeechTranscriber.supportedLocale(equivalentTo: .current) else {
        report("Apple Speech isn't available for this Mac's language.")
        exit(1)
      }
      let transcriber = SpeechTranscriber(locale: locale, preset: .transcription)
      if await AssetInventory.status(forModules: [transcriber]) != .installed,
         let request = try await AssetInventory.assetInstallationRequest(supporting: [transcriber]) {
        report("downloading")
        try await request.downloadAndInstall()
      }
      guard await AssetInventory.status(forModules: [transcriber]) == .installed,
            let format = await SpeechAnalyzer.bestAvailableAudioFormat(compatibleWith: [transcriber]) else {
        report("Couldn't prepare the Apple speech model for this language.")
        exit(1)
      }
      guard AVCaptureDevice.authorizationStatus(for: .audio) == .authorized else {
        report("Allow Sidebots to use the microphone in System Settings under Privacy & Security.")
        exit(1)
      }
      let engine = AVAudioEngine()
      let input = engine.inputNode
      let source = input.outputFormat(forBus: 0)
      guard source.sampleRate > 0, source.channelCount > 0,
            let converter = AVAudioConverter(from: source, to: format) else {
        report("Connect a microphone and try dictating again.")
        exit(1)
      }
      // Given a path, what is heard is kept there too, as a voice note.
      let note = try CommandLine.arguments.dropFirst().first.map {
        try AVAudioFile(
          forWriting: URL(fileURLWithPath: $0),
          settings: [AVFormatIDKey: kAudioFormatMPEG4AAC, AVSampleRateKey: format.sampleRate, AVNumberOfChannelsKey: format.channelCount],
          commonFormat: format.commonFormat,
          interleaved: format.isInterleaved)
      }
      let analyzer = SpeechAnalyzer(modules: [transcriber])
      try await analyzer.prepareToAnalyze(in: format)
      let (stream, audio) = AsyncThrowingStream.makeStream(of: AnalyzerInput.self)
      let result = Task {
        var parts: [String] = []
        for try await segment in transcriber.results where segment.isFinal {
          let text = String(segment.text.characters).trimmingCharacters(in: .whitespacesAndNewlines)
          if !text.isEmpty { parts.append(text) }
        }
        return parts.joined(separator: " ")
      }
      input.installTap(onBus: 0, bufferSize: 4096, format: source) { buffer, _ in
        let capacity = ceil(Double(buffer.frameLength) * format.sampleRate / source.sampleRate)
        guard let output = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: AVAudioFrameCount(capacity)) else { return }
        var supplied = false
        var error: NSError?
        let status = converter.convert(to: output, error: &error) { _, state in
          state.pointee = supplied ? .noDataNow : .haveData
          if supplied { return nil }
          supplied = true
          return buffer
        }
        if status == .error { audio.finish(throwing: error ?? CocoaError(.fileReadCorruptFile)) }
        else if output.frameLength > 0 {
          do { try note?.write(from: output) } catch { return audio.finish(throwing: error) }
          audio.yield(AnalyzerInput(buffer: output))
        }
      }
      let changed = NotificationCenter.default.addObserver(forName: .AVAudioEngineConfigurationChange, object: engine, queue: nil) { _ in
        audio.finish(throwing: AVError(.deviceWasDisconnected))
      }
      defer { NotificationCenter.default.removeObserver(changed) }
      try engine.start()
      report("listening")
      DispatchQueue.global().async {
        guard readLine() == "stop" else { exit(0) }
        engine.stop()
        input.removeTap(onBus: 0)
        note?.close()
        audio.finish()
      }
      if let end = try await analyzer.analyzeSequence(stream) {
        try await analyzer.finalizeAndFinish(through: end)
      } else {
        await analyzer.cancelAndFinishNow()
      }
      let text = try await result.value
      guard !text.isEmpty else {
        report("Didn't hear any speech. Check your microphone and try again.")
        exit(1)
      }
      report(text)
    } catch {
      report(error.localizedDescription)
      exit(1)
    }
  }
}
