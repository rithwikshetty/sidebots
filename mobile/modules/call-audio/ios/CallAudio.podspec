Pod::Spec.new do |s|
  s.name           = 'CallAudio'
  s.version        = '0.1.0'
  s.summary        = 'Sets up the audio session a voice call runs on.'
  s.description    = s.summary
  s.license        = 'MIT'
  s.author         = 'Sidebots'
  s.homepage       = 'https://github.com/rithwikshetty/sidebots'
  s.platforms      = { :ios => '18.0' }
  s.source         = { git: '' }
  s.dependency 'ExpoModulesCore'
  # The WebRTC framework react-native-webrtc builds on, for its audio session configuration.
  s.dependency 'JitsiWebRTC'
  s.static_framework = true
  s.source_files = "**/*.swift"
end
