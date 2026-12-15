Pod::Spec.new do |s|
  s.name           = 'UiExtras'
  s.version        = '0.1.0'
  s.summary        = 'Spike: the few SwiftUI pieces Expo UI does not expose'
  s.description    = s.summary
  s.license        = 'MIT'
  s.author         = 'spike'
  s.homepage       = 'https://docs.expo.dev/versions/latest/sdk/ui/swift-ui/extending/'
  s.platforms      = { :ios => '26.0' }
  s.swift_version  = '5.9'
  s.source         = { git: '' }
  s.static_framework = true

  s.dependency 'ExpoModulesCore'
  s.dependency 'ExpoUI'

  s.pod_target_xcconfig = { 'DEFINES_MODULE' => 'YES' }
  s.source_files = '**/*.{h,m,swift}'
end
