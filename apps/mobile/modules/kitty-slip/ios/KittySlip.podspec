Pod::Spec.new do |s|
  s.name           = 'KittySlip'
  s.version        = '0.1.0'
  s.summary        = "Reads the total on a grocery slip on the phone, with Vision."
  s.description    = s.summary
  s.license        = { :type => 'UNLICENSED' }
  s.author         = 'Kitty'
  s.homepage       = 'https://github.com/'
  s.platforms      = { :ios => '15.1' }
  s.source         = { :path => '.' }
  s.static_framework = true

  s.dependency 'ExpoModulesCore'
  s.frameworks = 'Vision', 'ImageIO'

  s.pod_target_xcconfig = {
    'DEFINES_MODULE' => 'YES',
  }

  s.source_files = "**/*.{h,m,swift}"
end
