# Releasing the SDKs

A published version can't be replaced on any of these registries. Raise the version first, in the manifest and in the
SDK's `User-Agent` string, then run the tests.

| SDK | Registry | Release, from the SDK's folder | Needs |
| --- | --- | --- | --- |
| `sdk-web`, `sdk-server`, `sdk-mobile` | npm | `npm publish` (it builds first) | `npm login`, member of the `openfiliate` org |
| `sdk-python` | PyPI | `rm -rf dist && uv build && uv publish` | PyPI API token |
| `sdk-ruby` | RubyGems | `gem build openfiliate.gemspec && gem push openfiliate-VERSION.gem` | RubyGems account with MFA |
| `sdk-rust` | crates.io | `cargo publish` | `cargo login` |
| `sdk-dotnet` | NuGet | `dotnet pack -c Release -o out && dotnet nuget push out/*.nupkg -s https://api.nuget.org/v3/index.json -k KEY` | NuGet API key |
| `sdk-flutter` | pub.dev | `dart pub publish` | Google sign-in |
| `sdk-java`, `sdk-kotlin` | Maven Central | `gradle publishToMavenCentral`, then release it in the portal | `com.openfiliate` namespace, portal token, GPG key |
| `sdk-go`, `sdk-swift`, `sdk-php` | Git tag | `../scripts/mirror.sh go VERSION` (or `swift`, `php`) | Push access to `openfiliate/openfiliate-go`, `-swift`, `-php` |

Packagist reads PHP versions from the tags of `openfiliate/openfiliate-php`.

The tracking script is not released as a package: every OpenFiliate instance serves its own matching `/of.js`.
