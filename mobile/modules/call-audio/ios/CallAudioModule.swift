import AVFoundation
import ExpoModulesCore
import WebRTC

/// The audio session WebRTC sets up as a call starts. Its own plays through
/// the earpiece, as a phone call held to the ear does; a call with an agent
/// plays through the loudspeaker unless a headset or Bluetooth is connected.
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
