// swift-tools-version: 5.9
import PackageDescription

let package = Package(
  name: "FetchyDesktop",
  platforms: [.macOS(.v14)],
  dependencies: [
    .package(url: "https://github.com/kubai087/kubai-icons-swift", exact: "0.31.1")
  ],
  targets: [
    .executableTarget(
      name: "Fetchy",
      dependencies: [
        .product(name: "KubaiIcons", package: "kubai-icons-swift")
      ],
      path: ".",
      exclude: [
        "bridge.mjs",
      ],
      linkerSettings: [
        .linkedFramework("AppKit"),
        .linkedFramework("AVFoundation"),
        .linkedFramework("QuickLookUI"),
        .linkedFramework("SwiftUI"),
        .linkedFramework("UserNotifications"),
        .linkedFramework("WebKit"),
      ]
    )
  ]
)
