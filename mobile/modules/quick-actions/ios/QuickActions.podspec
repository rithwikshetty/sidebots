Pod::Spec.new do |s|
  s.name           = 'QuickActions'
  s.version        = '0.1.0'
  s.summary        = 'Answers an ask from its notification, and hears Siri and the Action Button ask to dictate.'
  s.description    = s.summary
  s.license        = 'MIT'
  s.author         = 'Sidebots'
  s.homepage       = 'https://github.com/rithwikshetty/sidebots'
  s.platforms      = { :ios => '18.0' }
  s.source         = { git: '' }
  s.dependency 'ExpoModulesCore'
  # Its notification centre hands each answer to AskAnswers.
  s.dependency 'ExpoNotifications'
  s.static_framework = true
  s.source_files = "**/*.swift"
end
