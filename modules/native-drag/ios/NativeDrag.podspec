Pod::Spec.new do |s|
  s.name           = 'NativeDrag'
  s.version        = '1.0.0'
  s.summary        = 'Rows to drag between levels and collections, and a field for several entries in a row'
  s.license        = 'MIT'
  s.author         = 'Forgor contributors'
  s.homepage       = 'https://github.com/holy-slop/forgor'
  s.platforms      = { :ios => '26.0' }
  s.swift_version  = '5.9'
  s.source         = { git: '' }
  s.static_framework = true

  s.dependency 'ExpoModulesCore'
  s.dependency 'ExpoUI'

  s.pod_target_xcconfig = { 'DEFINES_MODULE' => 'YES' }
  s.source_files = '**/*.swift'
end
