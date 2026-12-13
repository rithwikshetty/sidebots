import AVFoundation
import ExpoModulesCore
import WebRTC

public final class CallAudioModule: Module {
  public func definition() -> ModuleDefinition {
    Name("CallAudio")

    Function("prepare") {
      let configuration = RTCAudioSessionConfiguration.webRTC()
      configuration.category = AVAudioSession.Category.playAndRecord.rawValue
      configuration.mode = AVAudioSession.Mode.voiceChat.rawValue
      configuration.categoryOptions = [.defaultToSpeaker, .allowBluetoothHFP, .allowBluetoothA2DP]
      RTCAudioSessionConfiguration.setWebRTC(configuration)
    }
  }
}
