Pod::Spec.new do |s|
  s.name           = 'KittyMoment'
  s.version        = '0.1.0'
  s.summary        = "One light haptic for Kitty's Plans moments."
  s.description    = s.summary
  s.license        = { :type => 'UNLICENSED' }
  s.author         = 'Kitty'
  s.homepage       = 'https://github.com/'
  s.platforms      = { :ios => '15.1' }
  s.source         = { :path => '.' }
  s.static_framework = true

  s.dependency 'ExpoModulesCore'
  s.frameworks = 'UIKit'

  s.pod_target_xcconfig = {
    'DEFINES_MODULE' => 'YES',
  }

  s.source_files = "**/*.{h,m,swift}"
end
