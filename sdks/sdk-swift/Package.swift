// swift-tools-version: 5.9
import PackageDescription

let package = Package(
    name: "OpenFiliateKit",
    platforms: [.iOS(.v15), .macOS(.v13)],
    products: [
        .library(name: "OpenFiliateKit", targets: ["OpenFiliateKit"]),
    ],
    targets: [
        .target(name: "OpenFiliateKit", path: "Sources/OpenFiliateKit"),
    ]
)
