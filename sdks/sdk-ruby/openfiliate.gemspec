Gem::Specification.new do |spec|
  spec.name          = "openfiliate"
  spec.version       = "1.1.1"
  spec.authors       = ["OpenFiliate"]
  spec.summary       = "Official Ruby 3.0+ Server SDK for OpenFiliate attribution, promo codes & webhooks"
  spec.description   = "Record sales and refunds, read tracking cookies and verify webhooks from OpenFiliate, the open-source affiliate and referral platform."
  spec.homepage      = "https://docs.openfiliate.com/sdk-ruby"
  spec.metadata      = {
    "source_code_uri" => "https://github.com/openfiliate/openfiliate/tree/main/sdks/sdk-ruby",
    "bug_tracker_uri" => "https://github.com/openfiliate/openfiliate/issues",
    "rubygems_mfa_required" => "true"
  }
  spec.license       = "MIT"
  spec.required_ruby_version = ">= 3.0.0"
  spec.files         = Dir["lib/**/*.rb"] + ["LICENSE", "README.md"]
  spec.require_paths = ["lib"]
end
