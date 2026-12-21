import AppKit
import KubaiIcons
import SwiftUI
import UniformTypeIdentifiers
import UserNotifications

struct FetchyFailure: LocalizedError {
  let text: String
  let code: String?

  init(text: String, code: String? = nil) {
    self.text = text
    self.code = code
  }

  var errorDescription: String? { text }
}

private final class OutputBuffer: @unchecked Sendable {
  let lock = NSLock()
  private var data = Data()
  var overflow = false
  func append(_ value: Data) {
    lock.lock()
    defer { lock.unlock() }
    if data.count + value.count <= 8 * 1024 * 1024 { data.append(value) } else { overflow = true }
  }
  func contents() -> Data {
    lock.lock()
    defer { lock.unlock() }
    return data
  }
}

// MARK: - Smart Node.js Runtime Discovery (26 LTS recommended, >=22.13.0 compatible)

struct NodeRuntimeInfo: Sendable, Equatable {
  let path: String
  let version: String
  let isSupported: Bool
  let enrichedPath: String
}

final class NodeRuntimeResolver: @unchecked Sendable {
  static let shared = NodeRuntimeResolver()

  private let lock = NSLock()
  private var cached: NodeRuntimeInfo?
  private var hasAttempted = false
  private var highestUnsupported: (path: String, version: String)?

  func invalidate() {
    lock.lock()
    cached = nil
    hasAttempted = false
    highestUnsupported = nil
    lock.unlock()
  }

  func peekCached() -> NodeRuntimeInfo? {
    lock.lock()
    defer { lock.unlock() }
    if let cached { return cached }
    if let bad = highestUnsupported {
      return NodeRuntimeInfo(
        path: bad.path, version: bad.version, isSupported: false,
        enrichedPath: buildEnrichedPath(nodeDir: nil, resources: Bundle.main.resourceURL))
    }
    return nil
  }

  func resolve(resources: URL? = Bundle.main.resourceURL) throws -> NodeRuntimeInfo {
    lock.lock()
    if let cached {
      lock.unlock()
      return cached
    }
    if hasAttempted, let bad = highestUnsupported {
      lock.unlock()
      throw FetchyFailure(
        text: "检测到旧版 Node.js \(bad.version)，推荐 Node.js 26 LTS（兼容 22.13+）。请打开「设置 → 环境检查」一键自动安装。",
        code: "dependency_missing")
    }
    lock.unlock()

    let fm = FileManager.default
    let toolsConfig = RuntimePaths.readToolsConfig(resources: resources)

    var candidates: [String] = []
    func appendUnique(_ path: String?) {
      guard let path, !path.isEmpty else { return }
      if !candidates.contains(path) { candidates.append(path) }
    }

    // Strict 1 -> 2 -> 3 -> 4 search order from RuntimePaths, plus explicit tools.json node if present
    let orderedDirs = RuntimePaths.orderedSearchDirectories(resources: resources)
    for (idx, dir) in orderedDirs.enumerated() {
      appendUnique((dir as NSString).appendingPathComponent("node"))
      if idx == 1 {
        // After bundled & managed runtime dirs, check explicit tools.json node path (dev builds)
        appendUnique(toolsConfig["node"])
      }
    }
    appendUnique(toolsConfig["node"])

    var bestUnsupported: (path: String, version: String, semver: (Int, Int, Int))?

    for candidate in candidates where fm.isExecutableFile(atPath: candidate) {
      guard let version = probeNodeVersion(candidate),
        let semver = RuntimePaths.parseSemver(version)
      else { continue }
      if RuntimePaths.isSemverAtLeast(semver, (22, 13, 0)) {
        let nodeDir = (candidate as NSString).deletingLastPathComponent
        let info = NodeRuntimeInfo(
          path: candidate,
          version: version,
          isSupported: true,
          enrichedPath: buildEnrichedPath(nodeDir: nodeDir, resources: resources))
        lock.lock()
        cached = info
        hasAttempted = true
        highestUnsupported = nil
        lock.unlock()
        return info
      } else {
        if bestUnsupported == nil || RuntimePaths.isSemverGreater(semver, bestUnsupported!.semver) {
          bestUnsupported = (candidate, version, semver)
        }
      }
    }

    lock.lock()
    hasAttempted = true
    if let bad = bestUnsupported {
      highestUnsupported = (bad.path, bad.version)
    }
    lock.unlock()

    if let bad = bestUnsupported {
      throw FetchyFailure(
        text: "检测到旧版 Node.js \(bad.version)，推荐 Node.js 26 LTS（兼容 22.13+）。请打开「设置 → 环境检查」一键自动安装。",
        code: "dependency_missing")
    }
    throw FetchyFailure(
      text: "未检测到 Node.js 运行组件（推荐 Node.js 26 LTS，兼容 22.13+），请打开「设置 → 环境检查」一键自动安装。",
      code: "dependency_missing")
  }

  private func probeNodeVersion(_ executablePath: String) -> String? {
    let process = Process()
    process.executableURL = URL(fileURLWithPath: executablePath)
    process.arguments = ["--version"]
    let out = Pipe()
    process.standardOutput = out
    process.standardError = Pipe()
    do {
      try process.run()
    } catch {
      return nil
    }
    let watchdog = DispatchWorkItem { if process.isRunning { process.terminate() } }
    DispatchQueue.global().asyncAfter(deadline: .now() + 3.0, execute: watchdog)
    process.waitUntilExit()
    watchdog.cancel()
    guard process.terminationStatus == 0 else { return nil }
    let data = out.fileHandleForReading.readDataToEndOfFile()
    let raw = String(decoding: data, as: UTF8.self).trimmingCharacters(in: .whitespacesAndNewlines)
    return raw.isEmpty ? nil : raw
  }

  private func buildEnrichedPath(nodeDir: String?, resources: URL?) -> String {
    RuntimePaths.orderedSearchDirectories(resources: resources, preferredNodeDir: nodeDir)
      .joined(separator: ":")
  }
}

// MARK: - Socket-First LocalCommands

struct LocalCommands {
  let resources: URL? = Bundle.main.resourceURL

  init() {
    let res = self.resources
    NativeSocketClient.shared.configureBootstrap {
      try await LocalCommands.bootstrapDaemon(resources: res)
    }
  }

  /// Direct RPC call over `bridge.sock` (automatically bootstraps daemon if not running).
  func rpc(
    _ method: String, params: [String: Any] = [:], timeoutSeconds: TimeInterval = 30
  ) async throws -> Any {
    try await NativeSocketClient.shared.call(
      method: method, params: params, timeoutSeconds: timeoutSeconds)
  }

  /// Spawns the current bundle's `native/daemon.mjs` and waits until `bridge.sock` accepts connections.
  private static func bootstrapDaemon(resources: URL?) async throws {
    let runtime = try NodeRuntimeResolver.shared.resolve(resources: resources)
    _ = RuntimeManager.repairStaleRuntimeJsonIfNeeded(resources: resources)
    guard let res = resources else {
      throw FetchyFailure(text: "找不到应用资源目录，请重新安装 Fetchy。")
    }
    let daemonScript = res.appendingPathComponent("app/native/daemon.mjs")
    let bridgeScript = res.appendingPathComponent("app/desktop/bridge.mjs")

    if NativeSocketClient.canConnectSocket() { return }

    if FileManager.default.fileExists(atPath: daemonScript.path) {
      let dataDir = fetchyDataDirectory()
      let bundlePath = Bundle.main.bundleURL.path
      try await Task.detached(priority: .userInitiated) {
        let process = Process()
        process.executableURL = URL(fileURLWithPath: runtime.path)
        process.arguments = [daemonScript.path]
        var env = ProcessInfo.processInfo.environment
        env["PATH"] = runtime.enrichedPath
        env["FETCHY_DESKTOP_APP"] = bundlePath
        env["FETCHY_DATA_DIR"] = dataDir
        process.environment = env
        process.standardInput = FileHandle.nullDevice
        process.standardOutput = FileHandle.nullDevice
        process.standardError = FileHandle.nullDevice
        try process.run()
      }.value

      for _ in 0..<45 {
        if NativeSocketClient.canConnectSocket() { return }
        try? await Task.sleep(nanoseconds: 100_000_000)
      }
    }

    if FileManager.default.fileExists(atPath: bridgeScript.path) {
      _ = try await runSubprocess(
        runtime: runtime, script: bridgeScript, arguments: ["downloads"], payload: nil)
      return
    }
    throw FetchyFailure(text: "找不到本机下载服务脚本，请重新构建 Fetchy。")
  }

  /// Routes hot bridge commands directly over `NativeSocket` (<10ms) with clean subprocess fallback.
  func run(_ arguments: [String], bridge: Bool = false, payload: Data? = nil) async throws -> Any {
    if bridge, let mapped = mapBridgeCommandToRPC(arguments, payload: payload) {
      let isReadOnly = Self.readOnlyRPCMethods.contains(mapped.method)
      do {
        return try await NativeSocketClient.shared.call(
          method: mapped.method, params: mapped.params, timeoutSeconds: mapped.timeout)
      } catch let error as FetchyFailure {
        // Re-throw real application/validation errors from the daemon directly.
        if error.code != "invalid_request" { throw error }
      } catch let error as NativeSocketError {
        // Only fall back to bridge.mjs if the request was never sent, or if the RPC is strictly read-only.
        if !error.isConnectionError && !isReadOnly {
          throw FetchyFailure(text: error.message, code: error.code)
        }
      } catch {
        if !isReadOnly {
          throw FetchyFailure(text: "本机服务响应异常，请刷新确认当前状态后再试。", code: "socket_error")
        }
      }
    }

    let runtime = try NodeRuntimeResolver.shared.resolve(resources: resources)
    guard let res = resources else {
      throw FetchyFailure(text: "找不到应用资源目录，请重新构建 Fetchy 桌面应用。")
    }
    let script = res.appendingPathComponent(
      bridge ? "app/desktop/bridge.mjs" : "app/bin/fetchy.mjs")
    return try await Self.runSubprocess(
      runtime: runtime, script: script, arguments: arguments, payload: payload)
  }

  private static let readOnlyRPCMethods: Set<String> = [
    "libraryDownloads", "libraryStats", "librarySearch", "libraryFolders", "dependencies",
    "getSettings", "inspectOutputDir",
    "collectionsList", "collectionsQuery", "collectionsGet", "collectionsSyncStatus",
  ]

  private func mapBridgeCommandToRPC(
    _ arguments: [String], payload: Data?
  ) -> (method: String, params: [String: Any], timeout: TimeInterval)? {
    guard let cmd = arguments.first else { return nil }
    let args = Array(arguments.dropFirst())
    switch cmd {
    case "downloads":
      return ("libraryDownloads", [:], 20)
    case "stats":
      return ("libraryStats", [:], 20)
    case "folders":
      return ("libraryFolders", [:], 20)
    case "folder-create":
      guard let payload,
        let body = try? JSONSerialization.jsonObject(with: payload) as? [String: Any]
      else { return nil }
      return ("libraryFolderCreate", body, 20)
    case "folder-rename":
      guard let payload,
        let body = try? JSONSerialization.jsonObject(with: payload) as? [String: Any]
      else { return nil }
      return ("libraryFolderRename", body, 30)
    case "folder-delete":
      guard let payload,
        let body = try? JSONSerialization.jsonObject(with: payload) as? [String: Any]
      else { return nil }
      return ("libraryFolderDelete", body, 45)
    case "move-works":
      guard let payload,
        let body = try? JSONSerialization.jsonObject(with: payload) as? [String: Any]
      else { return nil }
      return ("libraryMoveWorks", body, 60)
    case "deps":
      return ("dependencies", [:], 15)
    case "settings":
      return ("getSettings", [:], 15)
    case "set-output-dir":
      guard let dir = args.first else { return nil }
      return ("saveSettings", ["outputDir": dir, "source": "desktop"], 15)
    case "inspect-output-dir":
      guard let dir = args.first else { return nil }
      return ("inspectOutputDir", ["outputDir": dir], 20)
    case "change-output-dir":
      guard let payload,
        let body = try? JSONSerialization.jsonObject(with: payload) as? [String: Any]
      else { return nil }
      var merged = body
      merged["source"] = "desktop"
      return ("changeOutputDir", merged, 300)
    case "download-url":
      guard let payload,
        let body = try? JSONSerialization.jsonObject(with: payload) as? [String: Any]
      else { return nil }
      return ("libraryDownloadUrl", body, 45)
    case "cancel-item":
      return (
        "libraryCancelItem",
        [
          "id": args.indices.contains(0) ? args[0] : "",
          "taskId": args.indices.contains(1) ? args[1] : "",
          "key": args.indices.contains(2) ? args[2] : "",
        ],
        20
      )
    case "dismiss-failed":
      let keys =
        (payload.flatMap { try? JSONSerialization.jsonObject(with: $0) as? [String] }) ?? []
      return ("libraryDismissFailed", ["keys": keys], 20)
    case "remove":
      guard let payload,
        let keys = try? JSONSerialization.jsonObject(with: payload) as? [String]
      else { return nil }
      return ("libraryRemove", ["keys": keys], 30)
    case "rename":
      guard let key = args.first else { return nil }
      let title = payload.map { String(decoding: $0, as: UTF8.self) } ?? ""
      return ("libraryRename", ["key": key, "title": title], 20)
    case "retry", "resume":
      guard let id = args.first else { return nil }
      var params: [String: Any] = ["id": id]
      if cmd == "retry" && args.count > 1 {
        params["selected"] = Array(args.dropFirst())
      }
      return (cmd == "retry" ? "libraryRetry" : "libraryResume", params, 30)
    case "page":
      guard let payload,
        let body = try? JSONSerialization.jsonObject(with: payload) as? [String: Any]
      else { return nil }
      return ("libraryPage", body, 30)
    case "feed-end":
      guard let id = args.first else { return nil }
      return ("libraryFeed", ["id": id, "active": false], 20)
    case "search":
      let query = args.indices.contains(0) ? args[0] : ""
      let platform = args.indices.contains(1) ? args[1] : ""
      let folder = args.indices.contains(2) ? args[2] : ""
      let topic = args.indices.contains(3) ? args[3] : ""
      let offset = args.indices.contains(4) ? (Int(args[4]) ?? 0) : 0
      let kind = args.indices.contains(5) ? args[5] : ""
      let limit = args.indices.contains(6) ? (Int(args[6]) ?? 60) : 60
      let sort = args.indices.contains(7) ? args[7] : ""
      let localFolder = args.indices.contains(8) ? args[8] : ""
      var filters: [String: Any] = [
        "query": query,
        "platform": platform,
        "folder": folder,
        "topic": topic,
        "kind": kind,
        "limit": limit,
      ]
      if !sort.isEmpty { filters["sort"] = sort }
      if !localFolder.isEmpty { filters["localFolder"] = localFolder }
      return ("librarySearch", ["filters": filters, "offset": offset, "limit": limit, "paginated": true], 25)
    case "collections-list":
      return ("collectionsList", [:], 20)
    case "collections-query":
      let body =
        (payload.flatMap { try? JSONSerialization.jsonObject(with: $0) as? [String: Any] }) ?? [:]
      return ("collectionsQuery", body, 25)
    case "collections-get":
      if let payload,
        let body = try? JSONSerialization.jsonObject(with: payload) as? [String: Any]
      {
        return ("collectionsGet", body, 20)
      }
      guard let key = args.first, !key.isEmpty else { return nil }
      return ("collectionsGet", ["key": key], 20)
    case "collections-notes":
      guard let payload,
        let body = try? JSONSerialization.jsonObject(with: payload) as? [String: Any]
      else { return nil }
      return ("collectionsUpdateNotes", body, 20)
    case "collections-sync-bilibili":
      let body =
        (payload.flatMap { try? JSONSerialization.jsonObject(with: $0) as? [String: Any] }) ?? [:]
      return ("collectionsSyncBilibili", body, 240)
    case "collections-ingest":
      guard let payload,
        let body = try? JSONSerialization.jsonObject(with: payload) as? [String: Any]
      else { return nil }
      return ("collectionsIngestPage", body, 30)
    case "collections-status":
      return ("collectionsSyncStatus", [:], 20)
    case "collections-fail":
      guard let payload,
        let body = try? JSONSerialization.jsonObject(with: payload) as? [String: Any]
      else { return nil }
      return ("collectionsRecordFailure", body, 20)
    case "collections-reset":
      if let payload,
        let body = try? JSONSerialization.jsonObject(with: payload) as? [String: Any]
      {
        return ("collectionsResetStatus", body, 20)
      }
      guard let platform = args.first, !platform.isEmpty else { return nil }
      return ("collectionsResetStatus", ["platform": platform], 20)
    case "collections-download":
      if let payload,
        let body = try? JSONSerialization.jsonObject(with: payload) as? [String: Any]
      {
        return ("collectionsDownloadItem", body, 45)
      }
      guard let key = args.first, !key.isEmpty else { return nil }
      return ("collectionsDownloadItem", ["key": key], 45)
    default:
      return nil
    }
  }

  private static func runSubprocess(
    runtime: NodeRuntimeInfo, script: URL, arguments: [String], payload: Data?
  ) async throws -> Any {
    let dataDir = await MainActor.run { dataDirectoryOverride }
    let bundlePath = Bundle.main.bundleURL.path
    let rawData: Data = try await withCheckedThrowingContinuation { continuation in
      DispatchQueue.global(qos: .userInitiated).async {
        do {
          let process = Process()
          process.executableURL = URL(fileURLWithPath: runtime.path)
          process.arguments = [script.path] + arguments
          var env = ProcessInfo.processInfo.environment
          env["PATH"] = runtime.enrichedPath
          env["FETCHY_DESKTOP_APP"] = bundlePath
          if let directory = dataDir { env["FETCHY_DATA_DIR"] = directory }
          process.environment = env
          let out = Pipe()
          let err = Pipe()
          let stdout = OutputBuffer()
          let stderr = OutputBuffer()
          process.standardOutput = out
          process.standardError = err
          let group = DispatchGroup()
          let input = Pipe()
          process.standardInput = input
          try process.run()
          DispatchQueue.global().async {
            if let payload { try? input.fileHandleForWriting.write(contentsOf: payload) }
            try? input.fileHandleForWriting.close()
          }
          for (pipe, buffer) in [(out, stdout), (err, stderr)] {
            group.enter()
            DispatchQueue.global().async {
              while let chunk = try? pipe.fileHandleForReading.read(upToCount: 64 * 1024),
                !chunk.isEmpty
              { buffer.append(chunk) }
              group.leave()
            }
          }
          let watchdog = DispatchWorkItem { if process.isRunning { process.terminate() } }
          DispatchQueue.global().asyncAfter(deadline: .now() + 31 * 60, execute: watchdog)
          process.waitUntilExit()
          watchdog.cancel()
          group.wait()
          if process.terminationStatus != 0 {
            if arguments.first == "get", !stdout.overflow,
              let result = try? JSONSerialization.jsonObject(with: stdout.contents()) as? [String: Any],
              result["status"] as? String == "partial", result["filepath"] is String
            {
              continuation.resume(returning: stdout.contents())
              return
            }
            let errorData = stderr.contents()
            if let obj = try? JSONSerialization.jsonObject(with: errorData) as? [String: Any],
              let error = obj["error"] as? [String: Any], let message = error["message"] as? String
            {
              throw FetchyFailure(
                text: String(message.prefix(800)), code: error["code"] as? String)
            }
            let lines = String(decoding: errorData, as: UTF8.self).split(separator: "\n")
              .reversed()
            for line in lines {
              if let obj = try? JSONSerialization.jsonObject(with: Data(line.utf8)) as? [String: Any],
                let e = obj["error"] as? [String: Any], let msg = e["message"] as? String
              {
                throw FetchyFailure(text: String(msg.prefix(800)), code: e["code"] as? String)
              }
            }
            throw FetchyFailure(text: "未能完成操作，请检查本机依赖后重试。")
          }
          guard !stdout.overflow else { throw FetchyFailure(text: "结果过多，请缩小检索范围。") }
          continuation.resume(returning: stdout.contents())
        } catch {
          continuation.resume(throwing: error)
        }
      }
    }
    return try JSONSerialization.jsonObject(with: rawData)
  }
}

// MARK: - Manifest Preview & Selection Sheet

struct ManifestItem: Identifiable {
  let id: String, title: String, platform: String
}
struct ManifestPreview: Identifiable {
  let id = UUID()
  let source: URL
  let items: [ManifestItem]
}
struct SelectionSheet: View {
  let preview: ManifestPreview
  let start: ([String]) -> Void
  @Environment(\.dismiss) private var dismiss
  @State private var selected: Set<String>
  init(_ preview: ManifestPreview, start: @escaping ([String]) -> Void) {
    self.preview = preview
    self.start = start
    _selected = State(initialValue: Set(preview.items.map(\.id)))
  }
  var body: some View {
    VStack(alignment: .leading, spacing: 12) {
      Text(preview.source.lastPathComponent).font(.title2.bold()).lineLimit(1)
      HStack {
        Text("已选 \(selected.count) / \(preview.items.count) 项")
        Spacer()
        Button("全选") { selected = Set(preview.items.map(\.id)) }
        Button("清空选择") { selected.removeAll() }
      }
      List(preview.items) { item in
        Toggle(
          isOn: Binding(
            get: { selected.contains(item.id) },
            set: { checked in
              if checked { selected.insert(item.id) } else { selected.remove(item.id) }
            })
        ) {
          VStack(alignment: .leading) {
            Text(item.title).lineLimit(2)
            Text(platformName(item.platform)).foregroundStyle(.secondary).font(.caption)
          }
        }.toggleStyle(.checkbox)
      }
      HStack {
        Spacer()
        Button("取消") { dismiss() }
        Button("开始下载") {
          start(Array(selected))
          dismiss()
        }.buttonStyle(.borderedProminent).disabled(selected.isEmpty)
      }
    }.padding(20).frame(width: 540, height: 440)
  }
}

// MARK: - Platforms & URL Helpers

enum Pane: Hashable {
  case downloads, collections, browser
}

/// Supported platform quick-jump shortcuts to each platform's favorites/bookmarks page.
struct PlatformShortcut: Identifiable, Hashable {
  let site: String
  let label: String
  let favoritesLabel: String
  let homeUrl: String
  let url: String
  let symbol: String
  let needsResolve: Bool
  var id: String { site }
}

let platformShortcuts: [PlatformShortcut] = [
  PlatformShortcut(
    site: "xiaohongshu", label: "小红书", favoritesLabel: "收藏笔记",
    homeUrl: "https://www.xiaohongshu.com/explore",
    url: "https://www.xiaohongshu.com/explore", symbol: "bookmark.fill", needsResolve: true),
  PlatformShortcut(
    site: "bilibili", label: "B站", favoritesLabel: "收藏夹",
    homeUrl: "https://www.bilibili.com/",
    url: "https://space.bilibili.com/", symbol: "star.fill", needsResolve: true),
  PlatformShortcut(
    site: "douyin", label: "抖音", favoritesLabel: "收藏",
    homeUrl: "https://www.douyin.com/",
    url: "https://www.douyin.com/user/self?showTab=favorite_collection",
    symbol: "music.note", needsResolve: false),
  PlatformShortcut(
    site: "x", label: "X", favoritesLabel: "书签",
    homeUrl: "https://x.com/",
    url: "https://x.com/i/bookmarks", symbol: "bookmark", needsResolve: false),
  PlatformShortcut(
    site: "youtube", label: "YouTube", favoritesLabel: "播放列表",
    homeUrl: "https://www.youtube.com/",
    url: "https://www.youtube.com/feed/playlists", symbol: "play.square.stack", needsResolve: false),
  PlatformShortcut(
    site: "zhihu", label: "知乎", favoritesLabel: "收藏夹",
    homeUrl: "https://www.zhihu.com/",
    url: "https://www.zhihu.com/collections/mine", symbol: "text.book.closed", needsResolve: false),
  PlatformShortcut(
    site: "instagram", label: "Instagram", favoritesLabel: "收藏",
    homeUrl: "https://www.instagram.com/",
    url: "https://www.instagram.com/", symbol: "camera", needsResolve: true),
  PlatformShortcut(
    site: "threads", label: "Threads", favoritesLabel: "已保存",
    homeUrl: "https://www.threads.com/",
    url: "https://www.threads.com/saved", symbol: "at", needsResolve: false),
  PlatformShortcut(
    site: "tiktok", label: "TikTok", favoritesLabel: "收藏",
    homeUrl: "https://www.tiktok.com/",
    url: "https://www.tiktok.com/", symbol: "film", needsResolve: true),
]

func shortcutFor(site: String) -> PlatformShortcut? {
  platformShortcuts.first { $0.site == site }
}

let platformNames: [String: String] = [
  "xiaohongshu": "小红书", "bilibili": "B站", "douyin": "抖音", "zhihu": "知乎", "weibo": "微博",
  "kuaishou": "快手", "x": "X", "youtube": "YouTube", "instagram": "Instagram", "threads": "Threads",
  "tiktok": "TikTok", "web": "网页",
]
func platformName(_ id: String) -> String { platformNames[id] ?? id }

/// Extracts one or more downloadable URLs from raw text (supports share copy, multi-line paste, bare known domains).
func extractDownloadableURLs(from text: String) -> [String] {
  let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
  guard !trimmed.isEmpty else { return [] }
  var results: [String] = []
  var seen = Set<String>()

  func addIfValid(_ raw: String) {
    let cleaned = raw.trimmingCharacters(in: CharacterSet(charactersIn: ".,;:!?)]}>\"'。，！？】）》」』"))
    guard let u = URL(string: cleaned), let scheme = u.scheme?.lowercased(),
      ["http", "https"].contains(scheme), let host = u.host, !host.isEmpty
    else { return }
    if seen.insert(cleaned).inserted {
      results.append(cleaned)
    }
  }

  // 1. Explicit http(s) URLs (may appear across multiple lines or wrapped in Chinese share copy)
  if let regex = try? NSRegularExpression(
    pattern: #"https?://[^\s<>'"\u3000\uFF0C\u3002\uFF01\uFF1F]+"#, options: [.caseInsensitive])
  {
    let range = NSRange(trimmed.startIndex..., in: trimmed)
    for match in regex.matches(in: trimmed, range: range) {
      if let r = Range(match.range, in: trimmed) {
        addIfValid(String(trimmed[r]))
      }
    }
  }
  if !results.isEmpty { return results }

  // 2. Known platform domains without scheme
  let knownPlatformPattern =
    #"(?:^|[\s\u3000\uFF0C\u3002\uFF01\uFF1F])((?:[a-zA-Z0-9-]+\.)*(?:youtube\.com|youtu\.be|bilibili\.com|b23\.tv|xiaohongshu\.com|xhslink\.com|rednote\.com|douyin\.com|iesdouyin\.com|x\.com|twitter\.com|t\.co|instagram\.com|threads\.com|threads\.net|tiktok\.com|zhihu\.com|weibo\.com|kuaishou\.com|vimeo\.com|twitch\.tv|reddit\.com|dailymotion\.com)(?:/[^\s<>'"\u3000\uFF0C\u3002\uFF01\uFF1F]*)?)"#
  if let regex = try? NSRegularExpression(pattern: knownPlatformPattern, options: .caseInsensitive) {
    let range = NSRange(trimmed.startIndex..., in: trimmed)
    for match in regex.matches(in: trimmed, range: range) {
      if let r = Range(match.range(at: 1), in: trimmed) {
        addIfValid("https://" + String(trimmed[r]))
      }
    }
  }
  if !results.isEmpty { return results }

  // 3. Bare URL on a single token (e.g. example.com/video/123)
  let lines = trimmed.components(separatedBy: .newlines)
    .map { $0.trimmingCharacters(in: .whitespaces) }
    .filter { !$0.isEmpty }
  let bareUrlPattern = #"^(?:www\.)?[a-zA-Z0-9-]+(?:\.[a-zA-Z0-9-]+)*\.[a-zA-Z]{2,}/[^\s<>'"]+$"#
  for line in lines {
    if !line.contains(where: \.isWhitespace),
      line.range(of: bareUrlPattern, options: .regularExpression) != nil
    {
      addIfValid("https://" + line)
    }
  }
  return results
}

/// Identifies a human-friendly platform name for a supported media URL (nil if generic/unknown).
func detectPlatformLabel(for rawUrl: String) -> String? {
  guard let host = URL(string: rawUrl)?.host?.lowercased() else { return nil }
  let matchers: [(suffixes: [String], label: String)] = [
    (["xiaohongshu.com", "xhslink.com", "rednote.com"], "小红书"),
    (["bilibili.com", "b23.tv"], "B站"),
    (["douyin.com", "iesdouyin.com"], "抖音"),
    (["youtube.com", "youtu.be"], "YouTube"),
    (["x.com", "twitter.com", "t.co"], "X"),
    (["instagram.com"], "Instagram"),
    (["threads.com", "threads.net"], "Threads"),
    (["tiktok.com"], "TikTok"),
    (["zhihu.com"], "知乎"),
    (["weibo.com", "weibo.cn"], "微博"),
    (["kuaishou.com"], "快手"),
    (["vimeo.com"], "Vimeo"),
    (["reddit.com", "redd.it"], "Reddit"),
    (["twitch.tv"], "Twitch"),
  ]
  for item in matchers {
    if item.suffixes.contains(where: { host == $0 || host.hasSuffix("." + $0) }) {
      return item.label
    }
  }
  return nil
}

// MARK: - Complete Failure Reason Mapping

let failureReasons: [String: String] = [
  "login_required": "需要登录账号",
  "login_expired": "登录状态已过期",
  "auth_required": "需要登录访问",
  "session_required": "需要站点登录会话",
  "verification_required": "需要完成安全验证",
  "source_unavailable": "原帖读取失败",
  "unavailable": "内容不可用或已删除",
  "network_error": "网络连接中断",
  "timeout": "连接响应超时",
  "rate_limited": "请求过于频繁",
  "forbidden": "访问被平台拒绝",
  "size_limit": "文件超过大小上限",
  "invalid_attachment": "媒体格式无法识别",
  "invalid_url": "链接无效或已过期",
  "unsupported_url": "暂不支持此链接",
  "full_text": "正文未完整加载",
  "attachments": "部分图片或视频未下齐",
  "partial": "部分图片或视频未下齐",
  "selection_missing": "收藏夹里已找不到这条",
  "wrong_video": "视频与原帖不匹配",
  "no_formats": "未找到可下载的媒体",
  "save_failed": "保存失败",
  "dependency_missing": "缺少下载运行组件",
  "conversion_failed": "音视频合并转码失败",
  "browser_unavailable": "内置浏览器会话不可用",
  "native_unavailable": "本地下载服务未就绪",
  "disk_full": "磁盘空间不足",
  "directory_unwritable": "下载目录无写入权限",
  "drm": "受版权保护 (DRM)",
  "output_invalid": "下载文件校验未通过",
  "premium_required": "需要平台会员权限",
  "engine_error": "下载引擎异常",
]

let nextSteps: [String: String] = [
  "login_required": "点击「去登录」完成该网站登录后再点击「重试」。",
  "login_expired": "该站登录态已失效，点击「去登录」重新登录后再试。",
  "auth_required": "该内容仅对登录用户开放，点击「去登录」在内置浏览器登录后重试。",
  "session_required": "抖音、小红书等平台要求有效浏览器会话，点击「去登录」登录后即可重试。",
  "verification_required": "平台触发了人机安全验证，点击「去验证」通过验证后回来重试。",
  "source_unavailable": "原帖暂时无法读取，可能受网络波动或登录限制影响，可点击「重试」或打开原帖确认。",
  "unavailable": "原帖可能已被删除、设为私密或为暂不支持的直播内容。",
  "network_error": "下载中途网络超时或连接重置，检查网络或代理后点击「重试」即可恢复。",
  "timeout": "平台服务器响应超时，点击「重试」重新连接。",
  "rate_limited": "触发了平台访问频率限制，稍等片刻后点击「重试」，或登录账号降低限流。",
  "forbidden": "请求被平台拦截，建议先点击「去登录」刷新会话后再重试。",
  "size_limit": "单个媒体文件超出了安全大小上限。",
  "invalid_attachment": "远端返回的不是有效图片或视频文件，可稍后点击「重试」。",
  "invalid_url": "媒体临时直链已过期，点击「重试」会自动重新解析最新地址。",
  "unsupported_url": "请确认输入的是受支持的视频或图文网页地址。",
  "full_text": "未登录时平台仅返回摘要，点击「去登录」后重试可保存完整图文。",
  "attachments": "已保留已下载部分，点击「重试」可自动补齐缺失的图片或视频。",
  "partial": "已保留已下载部分，点击「重试」可自动补齐缺失的图片或视频。",
  "selection_missing": "该条目可能已从原收藏夹移除。",
  "wrong_video": "校验发现媒体与原帖不一致，已自动拦截，可点击「重试」。",
  "no_formats": "当前页未解析出直接视频流，可在内置浏览器打开并播放以自动嗅探。",
  "save_failed": "请检查网络连接或磁盘剩余空间后点击「重试」。",
  "dependency_missing": "缺少 Node.js、yt-dlp 或 FFmpeg，点击「打开环境设置」可一键自动安装。",
  "conversion_failed": "FFmpeg 转码或音视频合流失败，可打开环境设置检查组件后点击「重试」。",
  "browser_unavailable": "无法启动内置浏览器组件，请重试或重启应用。",
  "native_unavailable": "本地后台服务暂未响应，点击「重试」将自动重新拉起服务。",
  "disk_full": "目标磁盘剩余空间不足，请清理磁盘或在设置中更换下载目录。",
  "directory_unwritable": "当前下载目录无法写入，请在设置中重新选择有效的保存文件夹。",
  "drm": "该视频受 DRM 数字版权加密保护，无法下载。",
  "output_invalid": "下载后的媒体文件不完整或已损坏，点击「重试」重新拉取。",
  "premium_required": "该内容为平台付费或会员专享，需使用开通会员的账号登录后重试。",
  "engine_error": "解析引擎返回异常，请检查网络或在环境设置中更新组件后重试。",
]

let loginReasons: Set<String> = [
  "login_required", "login_expired", "auth_required", "session_required", "full_text",
  "premium_required", "forbidden",
]

// MARK: - Data Models

private let relativeDateFormatter: RelativeDateTimeFormatter = {
  let f = RelativeDateTimeFormatter()
  f.locale = Locale(identifier: "zh_CN")
  f.unitsStyle = .short
  return f
}()

private func parseTimestamp(_ value: Any?) -> Date? {
  if let num = value as? NSNumber {
    let raw = num.doubleValue
    if raw > 1_000_000_000_000 { return Date(timeIntervalSince1970: raw / 1000.0) }
    if raw > 1_000_000_000 { return Date(timeIntervalSince1970: raw) }
  }
  if let str = value as? String, !str.isEmpty {
    let iso = ISO8601DateFormatter()
    iso.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
    if let d = iso.date(from: str) { return d }
    iso.formatOptions = [.withInternetDateTime]
    if let d = iso.date(from: str) { return d }
  }
  return nil
}

struct LibraryEntry: Identifiable, Equatable {
  let id: String
  let title: String
  let platform: String
  let author: String
  let status: String
  let kind: String
  let folders: [String]
  let file: URL?
  let primaryFile: URL?
  let savedDir: URL?
  let localFolder: String?
  let cover: URL?
  let coverKind: String?
  let sourceUrl: String?
  let files: [URL]
  let mediaCount: Int
  let createdAt: Date?

  init?(_ row: [String: Any]) {
    guard let key = row["key"] as? String else { return nil }
    id = key
    title = (row["title"] as? String).flatMap { $0.isEmpty ? nil : $0 } ?? key
    platform = row["platform"] as? String ?? ""
    author = (row["author"] as? String ?? "")
      .replacingOccurrences(of: "\\s+", with: " ", options: .regularExpression)
      .trimmingCharacters(in: .whitespaces)
    status = row["status"] as? String ?? ""
    kind = row["kind"] as? String ?? "post"
    folders = (row["folders"] as? [[String: Any]] ?? []).compactMap { $0["name"] as? String }
    file = (row["filepath"] as? String).map { URL(fileURLWithPath: $0) }
    primaryFile = (row["primaryFile"] as? String).map { URL(fileURLWithPath: $0) }
    savedDir = (row["savedDir"] as? String).map { URL(fileURLWithPath: $0, isDirectory: true) }
    localFolder = row["localFolder"] as? String
    cover = (row["cover"] as? String).map { URL(fileURLWithPath: $0) }
    coverKind = row["coverKind"] as? String
    sourceUrl = row["sourceUrl"] as? String
    files = (row["files"] as? [String] ?? []).map { URL(fileURLWithPath: $0) }
    mediaCount = row["mediaCount"] as? Int ?? files.count
    let parsedDate =
      parseTimestamp(row["updatedAt"])
      ?? parseTimestamp(row["savedAt"])
      ?? parseTimestamp(row["downloadedAt"])
      ?? parseTimestamp(row["createdAt"])
    if let parsedDate {
      createdAt = parsedDate
    } else if let targetPath = (row["primaryFile"] as? String) ?? (row["filepath"] as? String),
      let attrs = try? FileManager.default.attributesOfItem(atPath: targetPath),
      let mod = attrs[.modificationDate] as? Date
    {
      createdAt = mod
    } else {
      createdAt = nil
    }
  }

  /// Prefer opening the real downloaded file/folder in ~/Downloads/Fetchy.
  var openTarget: URL? {
    if let primaryFile, FileManager.default.fileExists(atPath: primaryFile.path) { return primaryFile }
    if let first = files.first(where: { FileManager.default.fileExists(atPath: $0.path) }) {
      return first
    }
    return file
  }

  var quickLookTargets: [URL] {
    let existing = files.filter { FileManager.default.fileExists(atPath: $0.path) }
    if !existing.isEmpty { return existing }
    if let openTarget, FileManager.default.fileExists(atPath: openTarget.path) {
      return [openTarget]
    }
    return []
  }

  var revealTargets: [URL] {
    if let savedDir, FileManager.default.fileExists(atPath: savedDir.path) { return [savedDir] }
    let existing = files.filter { FileManager.default.fileExists(atPath: $0.path) }
    if !existing.isEmpty { return existing }
    return [openTarget].compactMap { $0 }
  }

  var kindName: String {
    switch kind {
    case "video": return "视频"
    case "audio": return "音频"
    case "article": return "长文"
    default: return mediaCount == 0 ? "文字" : "图文"
    }
  }

  var relativeDateText: String {
    guard let createdAt else { return "" }
    return relativeDateFormatter.localizedString(for: createdAt, relativeTo: Date())
  }

  var meta: String {
    [platformName(platform), author].filter { !$0.isEmpty }.joined(separator: " · ")
  }
}

struct ActiveDownloadItem: Identifiable, Equatable {
  let id: String
  let taskId: String
  let key: String
  let title: String
  let platform: String
  let kind: String
  let folder: String
  let sourceUrl: String?
  let status: String
  let stage: String
  let downloadedBytes: Int64
  let totalBytes: Int64
  let speedBytesPerSec: Int64
  let attachmentIndex: Int
  let attachmentTotal: Int

  init?(_ row: [String: Any]) {
    guard let id = row["id"] as? String, let taskId = row["taskId"] as? String,
      let key = row["key"] as? String
    else { return nil }
    self.id = id
    self.taskId = taskId
    self.key = key
    title = (row["title"] as? String).flatMap { $0.isEmpty ? nil : $0 } ?? key
    platform = row["platform"] as? String ?? ""
    kind = row["kind"] as? String ?? "post"
    folder = row["folder"] as? String ?? ""
    sourceUrl = row["sourceUrl"] as? String
    status = row["status"] as? String ?? "queued"
    stage = row["stage"] as? String ?? "waiting"
    downloadedBytes = (row["downloadedBytes"] as? NSNumber)?.int64Value ?? 0
    totalBytes = (row["totalBytes"] as? NSNumber)?.int64Value ?? 0
    speedBytesPerSec = (row["speedBytesPerSec"] as? NSNumber)?.int64Value ?? 0
    attachmentIndex = row["attachmentIndex"] as? Int ?? 0
    attachmentTotal = row["attachmentTotal"] as? Int ?? 0
  }

  var isRunning: Bool { status == "running" }
  var isInterrupted: Bool { status == "interrupted" }

  var fraction: Double? {
    guard totalBytes > 0 else { return nil }
    return min(1.0, max(0.0, Double(downloadedBytes) / Double(totalBytes)))
  }

  var stageText: String {
    switch stage {
    case "resolving": return "正在解析链接…"
    case "reading_post": return "正在读取原帖…"
    case "downloading":
      if attachmentTotal > 1 && attachmentIndex > 0 {
        return "正在下载 (\(attachmentIndex)/\(attachmentTotal))"
      }
      return "正在下载"
    case "merging": return "正在合并音视频…"
    case "verifying": return "正在校验文件…"
    case "interrupted": return "已中断"
    default: return "等待中"
    }
  }
}

struct FailedDownloadItem: Identifiable, Equatable {
  let id: String
  let taskId: String
  let key: String
  let title: String
  let author: String
  let platform: String
  let status: String
  let reason: String
  let sourceUrl: String?

  init?(_ row: [String: Any]) {
    guard let id = row["id"] as? String, let taskId = row["taskId"] as? String,
      let key = row["key"] as? String
    else { return nil }
    self.id = id
    self.taskId = taskId
    self.key = key
    title = (row["title"] as? String).flatMap { $0.isEmpty ? nil : $0 } ?? key
    author = row["author"] as? String ?? ""
    platform = row["platform"] as? String ?? ""
    status = row["status"] as? String ?? "failed"
    reason = row["reason"] as? String ?? "save_failed"
    sourceUrl = row["sourceUrl"] as? String
  }

  var reasonLabel: String { failureReasons[reason] ?? "下载失败" }
  var stepHint: String { nextSteps[reason] ?? "点击「重试」，或在内置浏览器打开原帖确认。" }
  var needsLogin: Bool { loginReasons.contains(reason) }
  var needsVerification: Bool { reason == "verification_required" }
  var isDependencyMissing: Bool { reason == "dependency_missing" || reason == "conversion_failed" }
}

// MARK: - Safe Native Notifications Helper

@MainActor enum FetchyNotifications {
  private static var requestedAuth = false

  private static var isBundledApp: Bool {
    guard let bundleId = Bundle.main.bundleIdentifier, !bundleId.isEmpty else { return false }
    return Bundle.main.bundleURL.pathExtension == "app"
  }

  static func requestAuthorizationIfNeeded() {
    guard isBundledApp, !requestedAuth, FetchyPrefs.shared.notificationsEnabled else { return }
    requestedAuth = true
    UNUserNotificationCenter.current().requestAuthorization(options: [.alert, .sound]) { _, _ in }
  }

  static func post(title: String, body: String) {
    guard isBundledApp, FetchyPrefs.shared.notificationsEnabled, !NSApp.isActive else { return }
    requestAuthorizationIfNeeded()
    let content = UNMutableNotificationContent()
    content.title = title
    content.body = body
    content.sound = .default
    let request = UNNotificationRequest(
      identifier: "fetchy-\(UUID().uuidString)", content: content, trigger: nil)
    UNUserNotificationCenter.current().add(request, withCompletionHandler: nil)
  }
}

// MARK: - DownloadsModel

@MainActor final class DownloadsModel: ObservableObject {
  struct Stats: Equatable {
    var total = 0
    var activeCount = 0
    var failedCount = 0
    var kinds: [String: Int] = [:]
    var platforms: [String: Int] = [:]
  }

  @Published var stats = Stats()
  @Published var downloadsDir: URL?
  @Published var active: [ActiveDownloadItem] = []
  @Published var failed: [FailedDownloadItem] = []
  @Published var folders: [DownloadFolderNode] = []
  @Published var folderAllCount = 0
  @Published var folderRootCount = 0
  @Published var activeScope: DownloadsScope = .all
  @Published var revision = 0
  @Published var notice = ""
  @Published var noticeCode: String?
  @Published var dependencies: DependencyStatus?
  @Published var checkingDependencies = false
  let commands = LocalCommands()
  var onCollectionsStateChanged: (() -> Void)?
  var onDownloadsUpdated: (([ActiveDownloadItem], [FailedDownloadItem]) -> Void)?

  private var pushDebounceTask: Task<Void, Never>?
  private var listenerStarted = false
  private var hasInitialSnapshot = false
  private var previousActiveByKey: [String: ActiveDownloadItem] = [:]
  private var previousFailedKeys: Set<String> = []
  private let folderWatcher = SubfolderWatcher()

  var hasInterrupted: Bool { active.contains(where: \.isInterrupted) }

  var effectiveDownloadsDir: URL {
    downloadsDir
      ?? FileManager.default.homeDirectoryForCurrentUser
        .appendingPathComponent("Downloads/Fetchy", isDirectory: true)
  }

  func startPushListener() {
    guard !listenerStarted else { return }
    listenerStarted = true
    NativeSocketClient.shared.startEventListener { [weak self] event, payload in
      guard let self else { return }
      if event == "collectionsState" {
        self.onCollectionsStateChanged?()
        return
      }
      if event == "libraryState" || event == "state" {
        let stateObj = payload["state"] as? [String: Any]
        let hasCollectionsState =
          (stateObj?["collectionsState"] != nil) || (payload["collectionsState"] != nil)
        if hasCollectionsState {
          self.onCollectionsStateChanged?()
        }
        let directData =
          (payload["data"] as? [String: Any])
          ?? (stateObj?["libraryState"] as? [String: Any])
        if let data = directData,
          data["active"] != nil || data["stats"] != nil || data["counts"] != nil
        {
          self.applyDownloadsPayload(data)
        } else if !hasCollectionsState {
          self.scheduleDebouncedRefresh()
        }
      }
    }
  }

  private func scheduleDebouncedRefresh() {
    pushDebounceTask?.cancel()
    pushDebounceTask = Task { [weak self] in
      try? await Task.sleep(nanoseconds: 120_000_000)
      guard !Task.isCancelled else { return }
      await self?.refresh()
    }
  }

  func refresh() async {
    guard let res = try? await commands.run(["downloads"], bridge: true) as? [String: Any] else {
      return
    }
    applyDownloadsPayload(res)
  }

  private func applyDownloadsPayload(_ res: [String: Any]) {
    let nextActive = (res["active"] as? [[String: Any]] ?? []).compactMap(ActiveDownloadItem.init)
    let nextFailed = (res["failed"] as? [[String: Any]] ?? []).compactMap(FailedDownloadItem.init)
    let rawStats = (res["stats"] as? [String: Any]) ?? (res["counts"] as? [String: Any]) ?? [:]
    let nextStats = Stats(
      total: (rawStats["total"] as? Int) ?? (rawStats["completed"] as? Int) ?? stats.total,
      activeCount: (rawStats["activeCount"] as? Int) ?? (rawStats["active"] as? Int)
        ?? nextActive.count,
      failedCount: (rawStats["failedCount"] as? Int) ?? (rawStats["failed"] as? Int)
        ?? nextFailed.count,
      kinds: rawStats["kinds"] as? [String: Int] ?? stats.kinds,
      platforms: rawStats["platforms"] as? [String: Int] ?? stats.platforms)

    // Notify on completions/failures when running in the background
    if hasInitialSnapshot {
      let nextActiveIds = Set(nextActive.map(\.id))
      let nextFailedById = Dictionary(nextFailed.map { ($0.id, $0) }, uniquingKeysWith: { _, latest in latest })
      let nextFailedByKey = Dictionary(nextFailed.map { ($0.key, $0) }, uniquingKeysWith: { _, latest in latest })
      for (id, oldItem) in previousActiveByKey where !nextActiveIds.contains(id) {
        if let failedItem = nextFailedById[id] ?? nextFailedByKey[oldItem.key] {
          FetchyNotifications.post(
            title: "下载失败", body: "\(failedItem.title) · \(failedItem.reasonLabel)")
        } else if nextStats.total >= stats.total {
          FetchyNotifications.post(title: "下载完成", body: oldItem.title)
        }
      }
      for item in nextFailed where !previousFailedKeys.contains(item.id) && previousActiveByKey[item.id] == nil {
        FetchyNotifications.post(title: "下载失败", body: "\(item.title) · \(item.reasonLabel)")
      }
    }
    hasInitialSnapshot = true
    previousActiveByKey = Dictionary(nextActive.map { ($0.id, $0) }, uniquingKeysWith: { _, latest in latest })
    previousFailedKeys = Set(nextFailed.map(\.id))

    let worksChanged =
      nextStats.total != stats.total || nextStats.kinds != stats.kinds
      || (active.count > nextActive.count)
    let failedChanged = nextFailed != failed
    active = nextActive
    failed = nextFailed
    stats = nextStats
    if worksChanged || failedChanged {
      revision += 1
    }
    if worksChanged {
      onCollectionsStateChanged?()
    }
    onDownloadsUpdated?(nextActive, nextFailed)

    if let dir = (res["downloadsDir"] as? String) ?? (res["outputDir"] as? String), !dir.isEmpty {
      let nextURL = URL(fileURLWithPath: dir, isDirectory: true)
      let dirChanged = downloadsDir?.standardizedFileURL.path != nextURL.standardizedFileURL.path
      downloadsDir = nextURL
      folderWatcher.watch(directory: nextURL) { [weak self] in
        Task { await self?.refreshFolders() }
      }
      if dirChanged || worksChanged {
        Task { await refreshFolders() }
      }
    } else if worksChanged {
      Task { await refreshFolders() }
    }

    // Update Dock icon badge
    let runningCount = nextActive.filter { !$0.isInterrupted }.count
    NSApp.dockTile.badgeLabel = runningCount > 0 ? "\(runningCount)" : nil
  }

  func watch() async {
    try? await NativeSocketClient.shared.ensureCompatibleDaemon()
    startPushListener()
    FetchyNotifications.requestAuthorizationIfNeeded()
    await refresh()
    await refreshFolders()
    folderWatcher.watch(directory: effectiveDownloadsDir) { [weak self] in
      Task { await self?.refreshFolders() }
    }
    while !Task.isCancelled {
      let intervalNs: UInt64 = active.isEmpty ? 15_000_000_000 : 1_200_000_000
      try? await Task.sleep(nanoseconds: intervalNs)
      guard !Task.isCancelled else { break }
      await refresh()
    }
  }

  func refreshFolders() async {
    guard let res = try? await commands.run(["folders"], bridge: true) as? [String: Any] else {
      return
    }
    applyFoldersPayload(res)
  }

  private func applyFoldersPayload(_ res: [String: Any]) {
    let parsed = (res["folders"] as? [[String: Any]] ?? []).compactMap(DownloadFolderNode.init)
    folders = parsed
    folderAllCount = (res["allCount"] as? NSNumber)?.intValue ?? stats.total
    folderRootCount = (res["rootCount"] as? NSNumber)?.intValue ?? 0
    if let dir = res["outputDir"] as? String, !dir.isEmpty {
      downloadsDir = URL(fileURLWithPath: dir, isDirectory: true)
    }
    if case .folder(let currentPath) = activeScope,
      !parsed.contains(where: { $0.path == currentPath })
    {
      activeScope = .all
    }
  }

  func createFolder(parent: String = "", name: String) async throws -> String {
    let body: [String: Any] = ["parent": parent, "name": name]
    let data = try JSONSerialization.data(withJSONObject: body)
    guard
      let res = try await commands.run(["folder-create"], bridge: true, payload: data)
        as? [String: Any]
    else {
      throw FetchyFailure(text: "创建子文件夹失败。")
    }
    applyFoldersPayload(res)
    return (res["created"] as? String) ?? name
  }

  func renameFolder(path: String, newName: String) async throws -> String {
    let body: [String: Any] = ["path": path, "newName": newName]
    let data = try JSONSerialization.data(withJSONObject: body)
    guard
      let res = try await commands.run(["folder-rename"], bridge: true, payload: data)
        as? [String: Any]
    else {
      throw FetchyFailure(text: "重命名子文件夹失败。")
    }
    let nextPath = (res["to"] as? String) ?? path
    // Remap activeScope BEFORE applyFoldersPayload so renaming the currently viewed folder
    // stays focused on the renamed folder instead of resetting to .all.
    if case .folder(let current) = activeScope {
      if current == path {
        activeScope = .folder(nextPath)
      } else if current.hasPrefix(path + "/") {
        activeScope = .folder(nextPath + current.dropFirst(path.count))
      }
    }
    applyFoldersPayload(res)
    revision += 1
    return nextPath
  }

  func deleteFolder(path: String, mode: String) async throws -> DeleteFolderReceipt {
    let body: [String: Any] = ["path": path, "mode": mode]
    let data = try JSONSerialization.data(withJSONObject: body)
    guard
      let res = try await commands.run(["folder-delete"], bridge: true, payload: data)
        as? [String: Any]
    else {
      throw FetchyFailure(text: "删除子文件夹失败。")
    }
    if case .folder(let current) = activeScope,
      current == path || current.hasPrefix(path + "/")
    {
      activeScope = .all
    }
    applyFoldersPayload(res)
    revision += 1
    let trashPaths = res["trashFiles"] as? [String] ?? []
    let trashURLs = trashPaths.map { URL(fileURLWithPath: $0) }
      .filter { FileManager.default.fileExists(atPath: $0.path) }
    return DeleteFolderReceipt(
      removedDirectory: (res["removedDirectory"] as? Bool) ?? (mode == "trash"),
      movedToRoot: (res["movedToRoot"] as? NSNumber)?.intValue ?? 0,
      trashFiles: trashURLs
    )
  }

  func moveWorks(keys: [String], to targetFolder: String) async throws -> MoveWorksReceipt {
    let body: [String: Any] = ["keys": keys, "targetFolder": targetFolder]
    let data = try JSONSerialization.data(withJSONObject: body)
    guard
      let res = try await commands.run(["move-works"], bridge: true, payload: data)
        as? [String: Any]
    else {
      throw FetchyFailure(text: "移动文件失败。")
    }
    applyFoldersPayload(res)
    revision += 1
    return MoveWorksReceipt(
      moved: (res["moved"] as? [String])?.count ?? 0,
      alreadyInTarget: (res["alreadyInTarget"] as? [String])?.count ?? 0,
      missing: (res["missing"] as? [String])?.count ?? 0,
      unavailable: (res["unavailable"] as? [String])?.count ?? 0
    )
  }

  func inspectOutputDir(_ url: URL) async throws -> OutputDirInspection {
    guard
      let res = try await commands.run(["inspect-output-dir", url.path], bridge: true)
        as? [String: Any],
      let inspection = OutputDirInspection(res)
    else {
      throw FetchyFailure(text: "无法检查目标下载目录。")
    }
    return inspection
  }

  func changeOutputDir(_ url: URL, mode: String) async throws -> Int {
    let body: [String: Any] = ["outputDir": url.path, "mode": mode]
    let data = try JSONSerialization.data(withJSONObject: body)
    let res =
      try await commands.run(["change-output-dir"], bridge: true, payload: data) as? [String: Any]
    let saved =
      (res?["outputDir"] as? String)
      ?? ((res?["settings"] as? [String: Any])?["outputDir"] as? String)
      ?? url.path
    let nextURL = URL(fileURLWithPath: saved, isDirectory: true)
    downloadsDir = nextURL
    activeScope = .all
    folderWatcher.watch(directory: nextURL) { [weak self] in
      Task { await self?.refreshFolders() }
    }
    await refreshFolders()
    revision += 1
    let migration = res?["migration"] as? [String: Any]
    return (migration?["updatedWorks"] as? NSNumber)?.intValue ?? 0
  }

  func openSubfolderInFinder(_ relativePath: String) {
    let target = relativePath.isEmpty
      ? effectiveDownloadsDir
      : effectiveDownloadsDir.appendingPathComponent(relativePath, isDirectory: true)
    try? FileManager.default.createDirectory(at: target, withIntermediateDirectories: true)
    NSWorkspace.shared.open(target)
  }

  func checkDependencies(force: Bool = false) async {
    if checkingDependencies { return }
    if !force && dependencies != nil { return }
    checkingDependencies = true
    defer { checkingDependencies = false }

    let resources = Bundle.main.resourceURL
    async let localTask: LocalRuntimeSnapshot = Task.detached(priority: .utility) {
      RuntimeManager.probeLocalRuntime(resources: resources)
    }.value
    async let rawTask: [String: Any]? = (try? await commands.run(["deps"], bridge: true) as? [String: Any])

    let localSnapshot = await localTask
    dependencies = DependencyStatus.parse(nil, localSnapshot: localSnapshot)

    if let raw = await rawTask {
      dependencies = DependencyStatus.parse(raw, localSnapshot: localSnapshot)
    }
  }

  func loadOutputDirFromSettings() async {
    guard let res = try? await commands.run(["settings"], bridge: true) as? [String: Any] else {
      return
    }
    let dir =
      (res["outputDir"] as? String)
      ?? ((res["settings"] as? [String: Any])?["outputDir"] as? String)
    if let dir, !dir.isEmpty {
      downloadsDir = URL(fileURLWithPath: dir, isDirectory: true)
    }
  }

  func saveOutputDir(_ url: URL) async throws {
    let path = url.path
    let res = try await commands.run(["set-output-dir", path], bridge: true) as? [String: Any]
    let saved =
      (res?["outputDir"] as? String)
      ?? ((res?["settings"] as? [String: Any])?["outputDir"] as? String)
      ?? path
    downloadsDir = URL(fileURLWithPath: saved, isDirectory: true)
  }

  func recentCompleted(limit: Int = 5) async -> [LibraryEntry] {
    guard
      let raw = try? await commands.run(
        ["search", "", "", "", "", "0", "", String(limit), "newest"], bridge: true)
    else { return [] }
    let rows: [[String: Any]]
    if let dict = raw as? [String: Any], let items = dict["items"] as? [[String: Any]] {
      rows = items
    } else if let arr = raw as? [[String: Any]] {
      rows = arr
    } else {
      rows = []
    }
    return Array(rows.compactMap(LibraryEntry.init).prefix(limit))
  }

  func startUrlDownload(
    _ url: String, title: String? = nil, referer: String? = nil, pageUrl: String? = nil,
    subfolder: String? = nil
  ) async -> Bool {
    var body: [String: Any] = ["url": url]
    if let title, !title.isEmpty { body["title"] = title }
    if let referer, !referer.isEmpty { body["referer"] = referer }
    if let pageUrl, !pageUrl.isEmpty { body["pageUrl"] = pageUrl }
    if let subfolder, !subfolder.isEmpty { body["subfolder"] = subfolder }
    guard let data = try? JSONSerialization.data(withJSONObject: body) else { return false }
    do {
      _ = try await commands.run(["download-url"], bridge: true, payload: data)
      notice = ""
      noticeCode = nil
      await refresh()
      return true
    } catch {
      noticeCode = (error as? FetchyFailure)?.code
      notice = error.localizedDescription
      return false
    }
  }

  func cancelItem(_ item: ActiveDownloadItem) async {
    do {
      _ = try await commands.run(["cancel-item", item.id, item.taskId, item.key], bridge: true)
      await refresh()
    } catch {
      noticeCode = (error as? FetchyFailure)?.code
      notice = error.localizedDescription
    }
  }

  func cancelAllActive() async {
    for item in active {
      _ = try? await commands.run(["cancel-item", item.id, item.taskId, item.key], bridge: true)
    }
    await refresh()
  }

  func resumeInterrupted() async {
    let taskIds = Set(active.filter(\.isInterrupted).map(\.taskId))
    for taskId in taskIds {
      _ = try? await commands.run(["resume", taskId], bridge: true)
    }
    await refresh()
  }

  func retryItem(_ item: FailedDownloadItem) async {
    do {
      _ = try await commands.run(["retry", item.taskId, item.key], bridge: true)
      notice = ""
      noticeCode = nil
      await refresh()
    } catch {
      noticeCode = (error as? FetchyFailure)?.code
      notice = error.localizedDescription
    }
  }

  func retryAllFailed() async {
    let grouped = Dictionary(grouping: failed, by: \.taskId)
    for (taskId, items) in grouped {
      if taskId == "url" {
        for item in items {
          _ = try? await commands.run(["retry", "url", item.key], bridge: true)
        }
      } else {
        _ = try? await commands.run(["retry", taskId] + items.map(\.key), bridge: true)
      }
    }
    await refresh()
  }

  func dismissFailed(_ keys: [String] = []) async {
    let data = try? JSONSerialization.data(withJSONObject: keys)
    _ = try? await commands.run(["dismiss-failed"], bridge: true, payload: data)
    await refresh()
  }

  func openDownloadsFolder() {
    let target = effectiveDownloadsDir
    try? FileManager.default.createDirectory(at: target, withIntermediateDirectories: true)
    NSWorkspace.shared.open(target)
  }
}

// MARK: - Auto-Dismissing Floating Toasts

enum ToastStyle {
  case info, success, warning, error

  var symbol: String {
    switch self {
    case .info: return "info.circle.fill"
    case .success: return "checkmark.circle.fill"
    case .warning: return "exclamationmark.triangle.fill"
    case .error: return "xmark.octagon.fill"
    }
  }

  var color: Color {
    switch self {
    case .info: return fetchyAccent
    case .success: return .green
    case .warning: return .orange
    case .error: return .red
    }
  }
}

struct ToastMessage: Identifiable {
  let id = UUID()
  let text: String
  let style: ToastStyle
  let actionTitle: String?
  let action: (() -> Void)?
}

struct ToastBanner: View {
  let toast: ToastMessage
  let onDismiss: () -> Void

  var body: some View {
    HStack(spacing: 10) {
      Image(systemName: toast.style.symbol)
        .foregroundStyle(toast.style.color)
        .font(.callout)
      Text(toast.text)
        .font(.callout.weight(.medium))
        .lineLimit(2)
      if let title = toast.actionTitle, let action = toast.action {
        Button(title) {
          action()
          onDismiss()
        }
        .buttonStyle(.borderedProminent)
        .controlSize(.small)
      }
      Button(action: onDismiss) {
        Image(systemName: "xmark")
          .font(.caption2.weight(.semibold))
          .foregroundStyle(.secondary)
      }
      .buttonStyle(.plain)
    }
    .padding(.horizontal, 14)
    .padding(.vertical, 9)
    .background(.regularMaterial, in: Capsule())
    .overlay {
      Capsule().strokeBorder(Color.primary.opacity(0.12), lineWidth: 0.75)
    }
    .shadow(color: .black.opacity(0.14), radius: 12, y: 4)
  }
}

// MARK: - AppState & Unified NavigationSplitView Shell

@MainActor final class AppState: ObservableObject {
  @Published var pane: Pane = .downloads {
    didSet {
      browser.isPaneActive = (pane == .browser)
      if pane != .downloads {
        hasFloatingSelectionBar = false
      }
    }
  }
  @Published var focusedSite: String?
  @Published var signedInSites: Set<String> = []
  @Published var toast: ToastMessage?
  @Published var hasFloatingSelectionBar = false

  // Unified toolbar search (bound to native .searchable)
  @Published var downloadsSearchText = ""

  // View & inspector states surfaced in unified toolbar
  @Published var downloadsInspectorVisible = false
  @Published var showNewDownloadSheet = false
  @Published var showShortcutsSheet = false

  // Folder CRUD sheet states (accessible from sidebar & Downloads context menu)
  @Published var createFolderParent: String? = nil
  @Published var showCreateFolderSheet = false
  @Published var createFolderMoveKeys: [String] = []
  @Published var renamingFolder: DownloadFolderNode? = nil
  @Published var deletingFolder: DownloadFolderNode? = nil

  // Menu & keyboard shortcut triggers
  @Published var openImportManifestToken = 0
  @Published var focusSearchToken = 0
  @Published var toggleInspectorToken = 0
  @Published var quickLookToken = 0
  @Published var findInPageToken = 0
  @Published var keyCommandToken = 0
  @Published var lastKeyCommand: KeyCommandEvent?

  let browser = BrowserModel()
  let downloads = DownloadsModel()
  @Published var collections = CollectionsModel()
  private var toastDismissTask: Task<Void, Never>?

  init() {
    browser.downloads = downloads
    browser.isPaneActive = false
    browser.onOpenDownloads = { [weak self] in self?.pane = .downloads }
    browser.onSignInChanged = { [weak self] site, isSignedIn in
      guard let self else { return }
      if isSignedIn {
        self.signedInSites.insert(site)
      } else {
        self.signedInSites.remove(site)
      }
    }
    browser.onToast = { [weak self] text, style, actionTitle, action in
      self?.showToast(text, style: style, actionTitle: actionTitle, action: action)
    }

    downloads.onCollectionsStateChanged = { [weak self] in
      self?.collections.handleExternalStateChange()
    }
    downloads.onDownloadsUpdated = { [weak self] active, failed in
      self?.collections.reconcileDownloads(active: active, failed: failed)
    }
    collections.onOpenInBrowser = { [weak self] url in
      self?.open(url)
    }
    collections.onOpenVerification = { [weak self] platform, url in
      guard let self else { return }
      if let url, !url.isEmpty {
        self.focusedSite = platform
        self.open(url, signingIn: true)
      } else if let shortcut = shortcutFor(site: platform) {
        self.focusedSite = platform
        self.openFavorites(shortcut)
      } else {
        self.openLogin(for: platform)
      }
    }
    collections.onToast = { [weak self] text, style, actionTitle, action in
      self?.showToast(text, style: style, actionTitle: actionTitle, action: action)
    }
    collections.onDownloadQueued = { [weak self] in
      Task { await self?.downloads.refresh() }
    }
  }

  func emitKeyCommand(_ command: KeyCommandEvent) {
    lastKeyCommand = command
    keyCommandToken += 1
  }

  func focusToolbarSearchField() {
    guard let win = NSApp.keyWindow ?? NSApp.mainWindow else { return }
    if let field = findSearchField(in: win.contentView?.superview ?? win.contentView) {
      win.makeFirstResponder(field)
      field.selectText(nil)
      return
    }
    if let toolbar = win.toolbar {
      for item in toolbar.items {
        if let searchItem = item as? NSSearchToolbarItem {
          searchItem.beginSearchInteraction()
          return
        }
        if let field = item.view as? NSSearchField {
          win.makeFirstResponder(field)
          field.selectText(nil)
          return
        }
      }
    }
  }

  private func findSearchField(in view: NSView?) -> NSSearchField? {
    guard let view else { return nil }
    if let field = view as? NSSearchField { return field }
    for sub in view.subviews {
      if let found = findSearchField(in: sub) { return found }
    }
    return nil
  }

  func showToast(
    _ text: String, style: ToastStyle = .info, actionTitle: String? = nil,
    action: (() -> Void)? = nil
  ) {
    toastDismissTask?.cancel()
    withAnimation(.snappy(duration: 0.22)) {
      toast = ToastMessage(text: text, style: style, actionTitle: actionTitle, action: action)
    }
    let durationNs: UInt64 = actionTitle != nil ? 6_000_000_000 : 3_200_000_000
    toastDismissTask = Task { [weak self] in
      try? await Task.sleep(nanoseconds: durationNs)
      guard !Task.isCancelled else { return }
      withAnimation(.snappy(duration: 0.22)) {
        self?.toast = nil
      }
    }
  }

  func dismissToast() {
    toastDismissTask?.cancel()
    withAnimation(.snappy(duration: 0.22)) {
      toast = nil
    }
  }

  func open(_ url: String, signingIn: Bool = false) {
    pane = .browser
    browser.go(url)
    bringMainWindowForward()
    if signingIn {
      Task {
        if let info = try? await browser.siteInfo(url) { focusedSite = info.site }
      }
    }
  }

  func bringMainWindowForward() {
    if let mainWindow = NSApp.windows.first(where: { $0 is FetchyMainWindow }) {
      mainWindow.makeKeyAndOrderFront(nil)
      NSApp.activate(ignoringOtherApps: true)
    }
  }

  func openLogin(for site: String, fallbackUrl: String? = nil) {
    if let loginUrl = loginUrlFor(site: site) {
      focusedSite = site
      open(loginUrl, signingIn: true)
    } else if let shortcut = shortcutFor(site: site) {
      focusedSite = site
      open(shortcut.homeUrl, signingIn: true)
    } else if let fallback = fallbackUrl, !fallback.isEmpty {
      open(fallback, signingIn: true)
    } else {
      if !site.isEmpty { focusedSite = site }
      openSettings(tab: .accounts)
    }
  }

  func showFailureToast(_ message: String, code: String?, targetUrl: String? = nil) {
    if code == "dependency_missing" || code == "conversion_failed" {
      showToast(
        message, style: .error, actionTitle: "打开环境设置",
        action: { [weak self] in self?.openSettings(tab: .environment) })
      return
    }
    if let code, loginReasons.contains(code) {
      let site = targetUrl.flatMap { url -> String? in
        guard let host = URL(string: url)?.host?.lowercased() else { return nil }
        return knownAccountSites.first(where: { row in
          row.hosts.contains(where: { host == $0 || host.hasSuffix("." + $0) })
        })?.site
      }
      showToast(
        message, style: .warning, actionTitle: "去登录",
        action: { [weak self] in self?.openLogin(for: site ?? "", fallbackUrl: targetUrl) })
      return
    }
    showToast(message, style: .error)
  }

  func openFavorites(_ shortcut: PlatformShortcut) {
    pane = .browser
    browser.openFavorites(shortcut)
    bringMainWindowForward()
  }

  func openSettings(tab: SettingsTab = .general) {
    SettingsWindowController.shared.open(app: self, tab: tab)
  }

  func promptCreateFolder(parent: String = "", thenMoveKeys keys: [String] = []) {
    createFolderParent = parent
    createFolderMoveKeys = keys
    showCreateFolderSheet = true
  }

  func pasteAndDownloadFromClipboard() {
    let raw = NSPasteboard.general.string(forType: .string) ?? ""
    let urls = extractDownloadableURLs(from: raw)
    guard !urls.isEmpty else {
      showToast("剪贴板里没有检测到可下载的链接", style: .warning)
      return
    }
    queueURLs(urls)
  }

  func queueURLs(_ urls: [String], subfolder: String? = nil) {
    guard !urls.isEmpty else { return }
    let batch = Array(urls.prefix(20))
    let targetSubfolder = subfolder ?? downloads.activeScope.activeSubfolderTarget
    let destHint = targetSubfolder.map { "至「\($0)」" } ?? ""
    showToast(
      batch.count == 1 ? "正在加入下载队列\(destHint)…" : "正在将 \(batch.count) 个链接加入队列\(destHint)…",
      style: .info)
    Task {
      var okCount = 0
      for url in batch {
        if await downloads.startUrlDownload(url, subfolder: targetSubfolder) {
          okCount += 1
        }
      }
      if okCount > 0 {
        showToast(
          okCount == 1 ? "已加入下载队列\(destHint)" : "已将 \(okCount) 个链接加入下载队列\(destHint)",
          style: .success)
      } else {
        let msg = downloads.notice.isEmpty ? "加入下载失败，请检查链接后重试。" : downloads.notice
        let code = downloads.noticeCode
        downloads.notice = ""
        downloads.noticeCode = nil
        showFailureToast(msg, code: code, targetUrl: batch.first)
      }
    }
  }
}

struct MainView: View {
  @EnvironmentObject var app: AppState
  @ObservedObject private var downloads: DownloadsModel
  @ObservedObject private var collections: CollectionsModel
  @ObservedObject private var browser: BrowserModel
  @AppStorage("library.view") private var downloadsViewMode = "grid"
  @State private var columnVisibility: NavigationSplitViewVisibility = .all
  @State private var expandedPlatforms: Set<String> = ["xiaohongshu", "bilibili", "x", "youtube"]

  init(app: AppState) {
    _downloads = ObservedObject(wrappedValue: app.downloads)
    _collections = ObservedObject(wrappedValue: app.collections)
    _browser = ObservedObject(wrappedValue: app.browser)
  }

  private var activeCount: Int {
    downloads.active.filter { !$0.isInterrupted }.count
  }

  private var searchBinding: Binding<String> {
    Binding(
      get: {
        switch app.pane {
        case .downloads: return app.downloadsSearchText
        case .collections: return collections.searchText
        case .browser: return browser.findQuery
        }
      },
      set: { newValue in
        switch app.pane {
        case .downloads:
          app.downloadsSearchText = newValue
        case .collections:
          collections.searchText = newValue
          collections.onSearchTextChanged()
        case .browser:
          browser.findQuery = newValue
          if !browser.showingStartPage {
            browser.findInPage(backwards: false)
          }
        }
      }
    )
  }

  private var searchPrompt: String {
    switch app.pane {
    case .downloads: return "搜索已下载内容，或粘贴链接"
    case .collections: return "搜索收藏标题、作者或笔记"
    case .browser: return "在当前网页中查找"
    }
  }

  private var navigationTitleText: String {
    switch app.pane {
    case .downloads:
      return downloads.activeScope.displayTitle
    case .collections:
      return collectionsScopeTitle
    case .browser:
      return browser.showingStartPage ? "浏览器" : (browser.pageTitle.isEmpty ? "浏览器" : browser.pageTitle)
    }
  }

  private var navigationSubtitleText: String {
    switch app.pane {
    case .downloads:
      if case .folder(let rel) = downloads.activeScope {
        return rel
      }
      return abbreviateHomePath(downloads.effectiveDownloadsDir.path)
    case .collections:
      return collections.totalItems > 0 ? "共 \(collections.totalItems) 条收藏" : "多平台收藏索引"
    case .browser:
      return browser.showingStartPage ? "起始页" : (browser.currentUrl?.host ?? "")
    }
  }

  private var collectionsScopeTitle: String {
    switch collections.selection {
    case .all: return "全部收藏"
    case .recent: return "最近新增"
    case .platform(let p): return platformName(p)
    case .folder(let p, let key):
      if let folder = collections.platforms.first(where: { $0.platform == p })?
        .folders.first(where: { $0.key == key })
      {
        return folder.name
      }
      return platformName(p)
    }
  }

  private var activeBackfillTarget: (platform: String, folder: CollectionFolder)? {
    switch collections.selection {
    case .folder(let platform, let folderKey):
      if let group = collections.platforms.first(where: { $0.platform == platform }),
        let folder = group.folders.first(where: { $0.key == folderKey }),
        folder.canBackfill
      {
        return (platform, folder)
      }
      return nil
    case .platform(let platform):
      if let group = collections.platforms.first(where: { $0.platform == platform }),
        let folder = group.folders.first(where: { $0.canBackfill })
      {
        return (platform, folder)
      }
      return nil
    case .all, .recent:
      return nil
    }
  }

  var body: some View {
    NavigationSplitView(columnVisibility: $columnVisibility) {
      unifiedSidebar
        .navigationSplitViewColumnWidth(min: 204, ideal: 232, max: 296)
    } detail: {
      ZStack(alignment: .bottom) {
        // Keep all 3 workspaces alive so switching is instantaneous with zero state loss.
        ZStack {
          DownloadsHomePane(downloads: downloads)
            .opacity(app.pane == .downloads ? 1 : 0)
            .allowsHitTesting(app.pane == .downloads)
            .accessibilityHidden(app.pane != .downloads)

          CollectionsView(model: collections)
            .opacity(app.pane == .collections ? 1 : 0)
            .allowsHitTesting(app.pane == .collections)
            .accessibilityHidden(app.pane != .collections)

          BrowserPane(browser: browser)
            .opacity(app.pane == .browser ? 1 : 0)
            .allowsHitTesting(app.pane == .browser)
            .accessibilityHidden(app.pane != .browser)
        }

        if let toast = app.toast {
          ToastBanner(toast: toast) {
            app.dismissToast()
          }
          .padding(.bottom, app.hasFloatingSelectionBar ? 74 : 18)
          .transition(.move(edge: .bottom).combined(with: .opacity))
          .zIndex(100)
        }
      }
      .navigationTitle(navigationTitleText)
      .navigationSubtitle(navigationSubtitleText)
      .toolbar {
        unifiedToolbarContent
      }
    }
    .navigationSplitViewStyle(.balanced)
    .searchable(text: searchBinding, placement: .toolbar, prompt: searchPrompt)
    .onSubmit(of: .search) {
      if app.pane == .downloads {
        let links = extractDownloadableURLs(from: app.downloadsSearchText)
        if !links.isEmpty {
          app.downloadsSearchText = ""
          app.queueURLs(links)
        }
      } else if app.pane == .browser && !browser.showingStartPage {
        browser.findInPage(backwards: false)
      }
    }
    .frame(minWidth: 960, minHeight: 620)
    .tint(fetchyAccent)
    .onChange(of: app.focusSearchToken) { _, _ in
      if app.pane == .downloads || app.pane == .collections {
        app.focusToolbarSearchField()
      }
    }
    .sheet(isPresented: $app.showNewDownloadSheet) {
      NewDownloadSheet(targetSubfolder: downloads.activeScope.activeSubfolderTarget) { urls in
        app.queueURLs(urls)
      }
    }
    .sheet(isPresented: $app.showCreateFolderSheet) {
      FolderNameSheet(
        title: app.createFolderParent.map { $0.isEmpty ? "新建子文件夹" : "在「\($0)」下新建子文件夹" }
          ?? "新建子文件夹",
        initialName: "",
        confirmTitle: "创建"
      ) { name in
        let parent = app.createFolderParent ?? ""
        let moveKeys = app.createFolderMoveKeys
        app.createFolderMoveKeys = []
        Task {
          do {
            let created = try await downloads.createFolder(parent: parent, name: name)
            if !moveKeys.isEmpty {
              let receipt = try await downloads.moveWorks(keys: moveKeys, to: created)
              app.showToast("已创建「\(name)」并移入 \(receipt.moved) 项", style: .success)
            } else {
              app.showToast("已创建子文件夹「\(name)」", style: .success)
            }
            downloads.activeScope = .folder(created)
          } catch {
            app.showToast(error.localizedDescription, style: .error)
          }
        }
      }
    }
    .sheet(item: $app.renamingFolder) { folder in
      FolderNameSheet(
        title: "重命名子文件夹",
        initialName: folder.name,
        confirmTitle: "保存"
      ) { newName in
        Task {
          do {
            _ = try await downloads.renameFolder(path: folder.path, newName: newName)
            app.showToast("已重命名为「\(newName)」", style: .success)
          } catch {
            app.showToast(error.localizedDescription, style: .error)
          }
        }
      }
    }
    .confirmationDialog(
      app.deletingFolder.map { "删除子文件夹「\($0.name)」？" } ?? "",
      isPresented: Binding(
        get: { app.deletingFolder != nil },
        set: { if !$0 { app.deletingFolder = nil } }),
      titleVisibility: .visible
    ) {
      if let folder = app.deletingFolder {
        if folder.totalItemCount > 0 || folder.unindexedFileCount > 0 {
          if folder.totalItemCount > 0 {
            Button("仅删除文件夹，将 \(folder.totalItemCount) 项移回默认目录") {
              let target = folder
              app.deletingFolder = nil
              performDeleteFolder(target, mode: "move_to_root")
            }
          }
          Button(
            folder.unindexedFileCount > 0
              ? "将整个文件夹（含 \(folder.unindexedFileCount) 个其他文件）移到废纸篓"
              : "将文件夹及其中 \(folder.totalItemCount) 项移到废纸篓",
            role: .destructive
          ) {
            let target = folder
            app.deletingFolder = nil
            performDeleteFolder(target, mode: "trash")
          }
        } else {
          Button("删除文件夹", role: .destructive) {
            let target = folder
            app.deletingFolder = nil
            performDeleteFolder(target, mode: "move_to_root")
          }
        }
        Button("取消", role: .cancel) { app.deletingFolder = nil }
      }
    } message: {
      if let folder = app.deletingFolder {
        if folder.unindexedFileCount > 0 {
          Text(
            "该文件夹内除已索引下载项外，还包含 \(folder.unindexedFileCount) 个非 Fetchy 文件。选择「移到废纸篓」会一并移入系统废纸篓。"
          )
        } else if folder.totalItemCount > 0 {
          Text("可选择保留内容并移回默认下载目录，或连同文件夹一并移入系统废纸篓。")
        } else {
          Text("将移除此空子文件夹，不会影响其他已下载文件。")
        }
      }
    }
    .sheet(isPresented: $app.showShortcutsSheet) {
      KeyboardShortcutsSheet()
    }
    .task {
      collections.start()
      await downloads.watch()
    }
  }

  private func performDeleteFolder(_ folder: DownloadFolderNode, mode: String) {
    Task {
      do {
        let receipt = try await downloads.deleteFolder(path: folder.path, mode: mode)
        if !receipt.trashFiles.isEmpty {
          let recycleError: Error? = await withCheckedContinuation { continuation in
            NSWorkspace.shared.recycle(receipt.trashFiles) { _, error in
              continuation.resume(returning: error)
            }
          }
          if recycleError != nil {
            app.showToast("已移除索引，但部分文件未能自动移入废纸篓。", style: .warning)
            return
          }
        }
        if mode == "trash" {
          app.showToast("已将「\(folder.name)」移到废纸篓", style: .success)
        } else if receipt.removedDirectory {
          app.showToast("已删除子文件夹「\(folder.name)」", style: .success)
        } else {
          app.showToast(
            "已将 \(receipt.movedToRoot) 项移回默认目录；文件夹内仍有其他文件，已保留原目录",
            style: .info)
        }
      } catch {
        app.showToast(error.localizedDescription, style: .error)
      }
    }
  }

  // MARK: - Unified Native Sidebar

  private var unifiedSidebar: some View {
    VStack(spacing: 0) {
      ScrollView {
        VStack(alignment: .leading, spacing: 18) {
          // 1. Primary 3-destination workspace switcher
          VStack(spacing: 2) {
            SidebarPrimaryRow(
              title: "下载",
              icon: .download,
              badge: activeCount,
              badgeIsActive: true,
              selected: app.pane == .downloads
            ) {
              app.pane = .downloads
            }

            SidebarPrimaryRow(
              title: "收藏夹",
              icon: .bookmark,
              badge: collections.totalItems,
              badgeIsActive: false,
              selected: app.pane == .collections
            ) {
              app.pane = .collections
            }

            SidebarPrimaryRow(
              title: "浏览器",
              icon: .compass,
              badge: 0,
              badgeIsActive: false,
              selected: app.pane == .browser
            ) {
              app.pane = .browser
            }
          }

          Divider()
            .opacity(0.6)
            .padding(.horizontal, 6)

          // 2. Contextual section for the active workspace
          switch app.pane {
          case .downloads:
            downloadsSidebarSection
          case .collections:
            collectionsSidebarSection
          case .browser:
            browserSidebarSection
          }
        }
        .padding(.horizontal, 10)
        .padding(.vertical, 10)
      }

      Divider()
        .opacity(0.6)

      // 3. Lightweight Account & Settings Footer
      HStack(spacing: 8) {
        Button {
          app.openSettings(tab: .accounts)
        } label: {
          HStack(spacing: 7) {
            Circle()
              .fill(app.signedInSites.isEmpty ? Color.secondary.opacity(0.4) : Color.green)
              .frame(width: 7, height: 7)
            Text(
              app.signedInSites.isEmpty
                ? "站点账号" : "已登录 \(app.signedInSites.count) 个站点"
            )
            .font(.caption.weight(.medium))
            .foregroundStyle(.secondary)
            .lineLimit(1)
            Spacer(minLength: 4)
          }
          .padding(.horizontal, 8)
          .padding(.vertical, 6)
          .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .focusEffectDisabled()
        .help("管理平台登录态（设置 → 账号）")

        Button {
          app.openSettings(tab: .general)
        } label: {
          FetchyLineIcon(name: .settings, size: 14, strokeWidth: 1.75, color: .secondary)
            .padding(5)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .focusEffectDisabled()
        .help("Fetchy 设置 (⌘,)")
      }
      .padding(.horizontal, 8)
      .padding(.vertical, 6)
    }
  }

  // MARK: Downloads Sidebar Section (Real Disk Subfolder Tree + Drag Targets)

  private var downloadsSidebarSection: some View {
    VStack(alignment: .leading, spacing: 14) {
      VStack(alignment: .leading, spacing: 2) {
        HStack {
          Text("资料库")
            .font(.caption.weight(.semibold))
            .foregroundStyle(.secondary)
          Spacer()
          Button {
            app.promptCreateFolder(parent: "")
          } label: {
            FetchyLineIcon(name: .folderPlus, size: 13, strokeWidth: 1.8, color: .secondary)
              .padding(3)
              .contentShape(Rectangle())
          }
          .buttonStyle(.plain)
          .focusEffectDisabled()
          .help("新建下载子文件夹")
        }
        .padding(.horizontal, 8)
        .padding(.bottom, 3)

        SidebarFolderRow(
          title: "全部下载",
          icon: .inboxArrowDown,
          count: downloads.folderAllCount > 0 ? downloads.folderAllCount : downloads.stats.total,
          depth: 0,
          selected: downloads.activeScope == .all,
          acceptsDrop: false,
          onSelect: { downloads.activeScope = .all },
          onDropKeys: nil
        )

        SidebarFolderRow(
          title: "默认目录",
          icon: .folder,
          count: downloads.folderRootCount,
          depth: 0,
          selected: downloads.activeScope == .root,
          acceptsDrop: true,
          onSelect: { downloads.activeScope = .root },
          onDropKeys: { keys in
            moveDroppedWorks(keys, to: "", label: "默认目录")
          }
        )
        .contextMenu {
          Button("新建子文件夹…") { app.promptCreateFolder(parent: "") }
          Button("在访达中打开") { downloads.openDownloadsFolder() }
        }

        if downloads.failed.count > 0 || downloads.activeScope == .failed {
          SidebarFolderRow(
            title: "需处理",
            icon: .fileWarning,
            count: downloads.failed.count,
            depth: 0,
            selected: downloads.activeScope == .failed,
            accentOverride: .orange,
            acceptsDrop: false,
            onSelect: { downloads.activeScope = .failed },
            onDropKeys: nil
          )
        }
      }

      VStack(alignment: .leading, spacing: 2) {
        HStack {
          Text("子文件夹")
            .font(.caption.weight(.semibold))
            .foregroundStyle(.secondary)
          Spacer()
          if !downloads.folders.isEmpty {
            Text("\(downloads.folders.count)")
              .font(.caption2.monospacedDigit())
              .foregroundStyle(.tertiary)
          }
        }
        .padding(.horizontal, 8)
        .padding(.bottom, 3)

        if downloads.folders.isEmpty {
          Button {
            app.promptCreateFolder(parent: "")
          } label: {
            HStack(spacing: 7) {
              FetchyLineIcon(name: .plus, size: 12, strokeWidth: 1.8, color: .secondary)
              Text("新建子文件夹…")
                .font(.caption)
                .foregroundStyle(.secondary)
              Spacer()
            }
            .padding(.horizontal, 10)
            .padding(.vertical, 6)
            .contentShape(Rectangle())
          }
          .buttonStyle(.plain)
        } else {
          ForEach(downloads.folders) { folder in
            SidebarFolderRow(
              title: folder.name,
              icon: .folder,
              count: folder.totalItemCount,
              depth: folder.depth,
              selected: downloads.activeScope == .folder(folder.path),
              acceptsDrop: true,
              onSelect: { downloads.activeScope = .folder(folder.path) },
              onDropKeys: { keys in
                moveDroppedWorks(keys, to: folder.path, label: folder.name)
              }
            )
            .contextMenu {
              Button("新建子文件夹…") { app.promptCreateFolder(parent: folder.path) }
              Button("重命名…") { app.renamingFolder = folder }
              Button("在访达中显示") { downloads.openSubfolderInFinder(folder.path) }
              Divider()
              Button("删除文件夹…", role: .destructive) { app.deletingFolder = folder }
            }
          }
        }
      }
    }
  }

  private func moveDroppedWorks(_ keys: [String], to targetFolder: String, label: String) {
    guard !keys.isEmpty else { return }
    Task {
      do {
        let receipt = try await downloads.moveWorks(keys: keys, to: targetFolder)
        if receipt.moved > 0 {
          app.showToast("已将 \(receipt.moved) 项移至「\(label)」", style: .success)
        } else if receipt.missing > 0 || receipt.unavailable > 0 {
          app.showToast("部分条目缺少本地下载文件，未能移动", style: .warning)
        } else {
          app.showToast("所选条目已在「\(label)」中", style: .info)
        }
      } catch {
        app.showToast(error.localizedDescription, style: .error)
      }
    }
  }

  // MARK: Collections Sidebar Section (Unified into Main Split View)

  private var collectionsSidebarSection: some View {
    VStack(alignment: .leading, spacing: 14) {
      VStack(spacing: 2) {
        SidebarFolderRow(
          title: "全部收藏",
          icon: .folders,
          count: collections.totalItems,
          depth: 0,
          selected: collections.selection == .all,
          acceptsDrop: false,
          onSelect: { collections.selectScope(.all) },
          onDropKeys: nil
        )

        SidebarFolderRow(
          title: "最近新增",
          icon: .clock,
          count: collections.recentCount,
          depth: 0,
          selected: collections.selection == .recent,
          acceptsDrop: false,
          onSelect: { collections.selectScope(.recent) },
          onDropKeys: nil
        )
      }

      VStack(alignment: .leading, spacing: 4) {
        Text("平台收藏")
          .font(.caption.weight(.semibold))
          .foregroundStyle(.secondary)
          .padding(.horizontal, 8)

        VStack(spacing: 2) {
          ForEach(collections.orderedPlatforms) { group in
            let isExpanded = expandedPlatforms.contains(group.platform)
            let isSelected = collections.selection == .platform(group.platform)
            let isSyncingThis = collections.syncingPlatform == group.platform

            UnifiedPlatformSidebarRow(
              group: group,
              isExpanded: isExpanded,
              isSelected: isSelected,
              isSyncingThis: isSyncingThis,
              syncDisabled: collections.isSyncing,
              onToggleExpand: {
                if isExpanded {
                  expandedPlatforms.remove(group.platform)
                } else {
                  expandedPlatforms.insert(group.platform)
                }
              },
              onSelect: { collections.selectScope(.platform(group.platform)) },
              onSync: { Task { await collections.syncPlatform(group.platform, force: true) } },
              onOpenBrowser: { collections.openVerification(for: group.platform) },
              onResetAndSync: { Task { await collections.resetAndSync(platform: group.platform) } }
            )

            if isExpanded && !group.folders.isEmpty {
              VStack(spacing: 1) {
                ForEach(group.folders) { folder in
                  let folderSelected =
                    collections.selection
                    == .folder(platform: group.platform, folderKey: folder.key)
                  UnifiedCollectionFolderRow(
                    folder: folder,
                    selected: folderSelected,
                    syncDisabled: collections.isSyncing,
                    onSelect: {
                      collections.selectScope(
                        .folder(platform: group.platform, folderKey: folder.key))
                    },
                    onBackfill: {
                      Task {
                        await collections.backfillFolder(platform: group.platform, folder: folder)
                      }
                    }
                  )
                }
              }
              .padding(.leading, 16)
            }
          }
        }
      }
    }
  }

  // MARK: Browser Sidebar Section (Replaces Cluttered Bookmark Pill Strip)

  private var browserSidebarSection: some View {
    VStack(alignment: .leading, spacing: 14) {
      VStack(spacing: 2) {
        SidebarFolderRow(
          title: "起始页",
          icon: .home,
          count: 0,
          depth: 0,
          selected: browser.showingStartPage,
          acceptsDrop: false,
          onSelect: { browser.goHome() },
          onDropKeys: nil
        )
      }

      VStack(alignment: .leading, spacing: 2) {
        Text("平台快捷入口")
          .font(.caption.weight(.semibold))
          .foregroundStyle(.secondary)
          .padding(.horizontal, 8)
          .padding(.bottom, 3)

        ForEach(platformShortcuts) { shortcut in
          let active = !browser.showingStartPage && browser.site?.site == shortcut.site
          let signedIn = app.signedInSites.contains(shortcut.site)
          Button {
            browser.openFavorites(shortcut)
          } label: {
            HStack(spacing: 8) {
              Image(systemName: shortcut.symbol)
                .font(.caption.weight(.medium))
                .foregroundStyle(active ? fetchyAccent : .secondary)
                .frame(width: 16)
              Text(shortcut.label)
                .font(.callout.weight(active ? .semibold : .regular))
                .foregroundStyle(active ? Color.primary : Color.primary.opacity(0.9))
                .lineLimit(1)
              Spacer(minLength: 4)
              if signedIn {
                Circle()
                  .fill(Color.green)
                  .frame(width: 6, height: 6)
                  .help("已登录")
              }
            }
            .padding(.horizontal, 8)
            .padding(.vertical, 5)
            .background(
              RoundedRectangle(cornerRadius: 7, style: .continuous)
                .fill(active ? FetchyTheme.secondarySelectionFill : Color.clear)
            )
            .contentShape(Rectangle())
          }
          .buttonStyle(.plain)
          .focusEffectDisabled()
          .contextMenu {
            Button("打开\(shortcut.favoritesLabel)") { browser.openFavorites(shortcut) }
            Button("打开\(shortcut.label)主页") { browser.go(shortcut.homeUrl) }
            Divider()
            Button("在默认浏览器打开") {
              if let url = URL(string: shortcut.url) { NSWorkspace.shared.open(url) }
            }
          }
        }
      }
    }
  }

  // MARK: - Unified Context-Aware Native Toolbar

  @ToolbarContentBuilder
  private var unifiedToolbarContent: some ToolbarContent {
    if app.pane == .downloads {
      ToolbarItemGroup(placement: .primaryAction) {
        Menu {
          Button("粘贴剪贴板链接下载 (⌘V)") {
            app.pasteAndDownloadFromClipboard()
          }
          Button("输入链接下载… (⌘N)") {
            app.showNewDownloadSheet = true
          }
          Divider()
          Button("导入 JSON 收藏清单… (⌘O)") {
            app.openImportManifestToken += 1
          }
          Divider()
          Button("新建下载子文件夹…") {
            let parent = downloads.activeScope.activeSubfolderTarget ?? ""
            app.promptCreateFolder(parent: parent)
          }
        } label: {
          Label("新建下载", systemImage: "plus")
        } primaryAction: {
          app.showNewDownloadSheet = true
        }
        .help("新建下载或导入清单")

        Picker("视图", selection: $downloadsViewMode) {
          Image(systemName: "square.grid.2x2").tag("grid")
          Image(systemName: "list.bullet").tag("list")
        }
        .pickerStyle(.segmented)
        .labelsHidden()
        .help("切换网格或列表视图")

        Button {
          app.toggleInspectorToken += 1
        } label: {
          FetchyLineIcon(
            name: .panelRight,
            size: 16,
            strokeWidth: 1.75,
            color: app.downloadsInspectorVisible ? fetchyAccent : .secondary
          )
        }
        .help(app.downloadsInspectorVisible ? "隐藏检查器 (⌘I)" : "显示检查器 (⌘I)")
      }
    } else if app.pane == .collections {
      ToolbarItemGroup(placement: .primaryAction) {
        if let backfillTarget = activeBackfillTarget {
          Button {
            Task {
              await collections.backfillFolder(
                platform: backfillTarget.platform, folder: backfillTarget.folder)
            }
          } label: {
            Label("补录历史", systemImage: "clock.arrow.circlepath")
          }
          .disabled(collections.isSyncing)
          .help("继续补录「\(backfillTarget.folder.name)」的历史收藏")
        }

        Button {
          Task { await collections.syncAll(force: true) }
        } label: {
          if collections.isSyncing {
            HStack(spacing: 5) {
              ProgressView().controlSize(.small)
              Text(collections.syncingPlatform.map { "同步 \(platformName($0))…" } ?? "同步中…")
            }
          } else {
            HStack(spacing: 5) {
              FetchyLineIcon(name: .rotateCw, size: 14, strokeWidth: 1.75, color: .primary)
              Text("同步")
            }
          }
        }
        .disabled(collections.isSyncing)
        .help("增量同步所有已登录平台的收藏夹")

        Picker(
          "视图",
          selection: Binding(
            get: { collections.viewMode },
            set: { collections.viewMode = $0 }
          )
        ) {
          Image(systemName: "square.grid.2x2").tag(CollectionViewMode.grid)
          Image(systemName: "list.bullet").tag(CollectionViewMode.list)
        }
        .pickerStyle(.segmented)
        .labelsHidden()
        .help("切换网格或列表视图")

        Button {
          app.toggleInspectorToken += 1
        } label: {
          FetchyLineIcon(
            name: .panelRight,
            size: 16,
            strokeWidth: 1.75,
            color: collections.inspectorOpen ? fetchyAccent : .secondary
          )
        }
        .help(collections.inspectorOpen ? "隐藏详情检查器 (⌘I)" : "显示详情检查器 (⌘I)")
      }
    } else if app.pane == .browser {
      ToolbarItemGroup(placement: .primaryAction) {
        Button {
          downloads.openDownloadsFolder()
        } label: {
          FetchyLineIcon(name: .folder, size: 16, strokeWidth: 1.75, color: .secondary)
        }
        .help("在访达中打开下载文件夹")
      }
    }
  }
}

// MARK: - Unified Sidebar Row Components (KubaiDuotoneIcon + Drag-to-Folder Open Motion)

private struct SidebarPrimaryRow: View {
  let title: String
  let icon: KubaiDuotoneName
  let badge: Int
  let badgeIsActive: Bool
  let selected: Bool
  let action: () -> Void
  @State private var hovering = false

  var body: some View {
    Button(action: action) {
      HStack(spacing: 9) {
        FetchyDuotoneIcon(
          name: icon,
          size: 17,
          color: selected ? fetchyAccent : .secondary,
          isActive: hovering || selected
        )
        Text(title)
          .font(.callout.weight(selected ? .semibold : .medium))
          .foregroundStyle(selected ? Color.primary : Color.primary.opacity(0.88))
          .lineLimit(1)
        Spacer(minLength: 4)
        if badge > 0 {
          Text("\(badge)")
            .font(.caption2.weight(.semibold)).monospacedDigit()
            .foregroundStyle(badgeIsActive ? .white : (selected ? fetchyAccent : .secondary))
            .padding(.horizontal, badgeIsActive ? 6 : 0)
            .padding(.vertical, badgeIsActive ? 1.5 : 0)
            .background {
              if badgeIsActive {
                Capsule().fill(fetchyAccent)
              }
            }
        }
      }
      .padding(.horizontal, 9)
      .padding(.vertical, 6.5)
      .background(
        RoundedRectangle(cornerRadius: 7, style: .continuous)
          .fill(selected ? FetchyTheme.selectionFill : (hovering ? FetchyTheme.hoverSurface : .clear))
      )
      .contentShape(Rectangle())
    }
    .buttonStyle(.plain)
    .focusEffectDisabled()
    .onHover { hovering = $0 }
  }
}

private struct SidebarFolderRow: View {
  let title: String
  let icon: KubaiDuotoneName
  let count: Int
  let depth: Int
  let selected: Bool
  var accentOverride: Color? = nil
  let acceptsDrop: Bool
  let onSelect: () -> Void
  let onDropKeys: (([String]) -> Void)?

  @State private var hovering = false
  @State private var dropTargeted = false

  private var iconColor: Color {
    if dropTargeted { return fetchyAccent }
    if let accentOverride { return accentOverride }
    return selected ? fetchyAccent : .secondary
  }

  private var effectiveIcon: KubaiDuotoneName {
    if icon == .folder && dropTargeted { return .folderOpen }
    return icon
  }

  var body: some View {
    let row = Button(action: onSelect) {
      HStack(spacing: 8) {
        FetchyDuotoneIcon(
          name: effectiveIcon,
          size: 17,
          color: iconColor,
          isActive: dropTargeted || hovering
        )
        Text(title)
          .font(.callout.weight(selected || dropTargeted ? .semibold : .regular))
          .foregroundStyle(selected || dropTargeted ? Color.primary : Color.primary.opacity(0.9))
          .lineLimit(1)
          .truncationMode(.middle)
        Spacer(minLength: 4)
        if count > 0 {
          Text("\(count)")
            .font(.caption2.monospacedDigit())
            .foregroundStyle(
              accentOverride ?? (selected || dropTargeted ? fetchyAccent : .secondary)
            )
        }
      }
      .padding(.leading, CGFloat(8 + min(depth, 4) * 14))
      .padding(.trailing, 8)
      .padding(.vertical, 5.5)
      .background(
        RoundedRectangle(cornerRadius: 7, style: .continuous)
          .fill(
            dropTargeted
              ? fetchyAccent.opacity(0.18)
              : (selected
                ? FetchyTheme.secondarySelectionFill
                : (hovering ? FetchyTheme.hoverSurface : Color.clear))
          )
      )
      .overlay {
        if dropTargeted {
          RoundedRectangle(cornerRadius: 7, style: .continuous)
            .strokeBorder(fetchyAccent, lineWidth: 1.5)
        }
      }
      .contentShape(Rectangle())
    }
    .buttonStyle(.plain)
    .focusEffectDisabled()
    .onHover { hovering = $0 }

    if acceptsDrop, let onDropKeys {
      row.onDrop(of: [FetchyDrag.workKeysType], isTargeted: $dropTargeted) { providers in
        Task {
          let keys = await FetchyDrag.extractWorkKeys(from: providers)
          if !keys.isEmpty {
            await MainActor.run { onDropKeys(keys) }
          }
        }
        return true
      }
    } else {
      row
    }
  }
}

private struct UnifiedPlatformSidebarRow: View {
  let group: CollectionPlatformGroup
  let isExpanded: Bool
  let isSelected: Bool
  let isSyncingThis: Bool
  let syncDisabled: Bool
  let onToggleExpand: () -> Void
  let onSelect: () -> Void
  let onSync: () -> Void
  let onOpenBrowser: () -> Void
  let onResetAndSync: () -> Void

  @State private var hovering = false

  private var statusDotColor: Color {
    if group.needsAttention { return .orange }
    if group.status == "ok" || group.totalItems > 0 { return .green }
    return .secondary.opacity(0.35)
  }

  var body: some View {
    HStack(spacing: 6) {
      if !group.folders.isEmpty {
        Button(action: onToggleExpand) {
          Image(systemName: isExpanded ? "chevron.down" : "chevron.right")
            .font(.system(size: 9, weight: .semibold))
            .foregroundStyle(.secondary)
            .frame(width: 14, height: 14)
        }
        .buttonStyle(.plain)
      } else {
        Color.clear.frame(width: 14, height: 14)
      }

      if isSyncingThis {
        ProgressView().controlSize(.mini).scaleEffect(0.65).frame(width: 9, height: 9)
      } else {
        Circle().fill(statusDotColor).frame(width: 7, height: 7).frame(width: 9, height: 9)
      }

      Text(group.label)
        .font(.callout.weight(isSelected ? .semibold : .regular))
        .lineLimit(1)

      Spacer(minLength: 4)

      if hovering && !isSyncingThis {
        Button(action: onSync) {
          FetchyLineIcon(name: .rotateCw, size: 12, strokeWidth: 1.75, color: .secondary)
        }
        .buttonStyle(.plain)
        .disabled(syncDisabled)
        .help("同步 \(group.label)")
      } else if group.totalItems > 0 {
        Text("\(group.totalItems)")
          .font(.caption2.monospacedDigit())
          .foregroundStyle(isSelected ? fetchyAccent : .secondary)
      }
    }
    .padding(.horizontal, 6)
    .padding(.vertical, 5.5)
    .background(
      RoundedRectangle(cornerRadius: 7, style: .continuous)
        .fill(
          isSelected
            ? FetchyTheme.secondarySelectionFill
            : (hovering ? FetchyTheme.hoverSurface : Color.clear))
    )
    .contentShape(Rectangle())
    .onHover { hovering = $0 }
    .onTapGesture(perform: onSelect)
    .contextMenu {
      Button("同步 \(group.label)", action: onSync).disabled(syncDisabled)
      Button("在浏览器打开收藏页", action: onOpenBrowser)
      if group.needsAttention {
        Divider()
        Button("重置状态并重新同步", action: onResetAndSync).disabled(syncDisabled)
      }
    }
  }
}

private struct UnifiedCollectionFolderRow: View {
  let folder: CollectionFolder
  let selected: Bool
  let syncDisabled: Bool
  let onSelect: () -> Void
  let onBackfill: () -> Void
  @State private var hovering = false

  var body: some View {
    HStack(spacing: 6) {
      FetchyDuotoneIcon(
        name: .folder,
        size: 14,
        color: selected ? fetchyAccent : .secondary,
        isActive: hovering
      )
      Text(folder.name)
        .font(.caption.weight(selected ? .semibold : .regular))
        .lineLimit(1)
      Spacer(minLength: 4)
      if hovering && folder.canBackfill {
        Button("补录", action: onBackfill)
          .font(.caption2)
          .buttonStyle(.bordered)
          .controlSize(.mini)
          .disabled(syncDisabled)
      } else {
        Text("\(folder.itemCount)")
          .font(.caption2.monospacedDigit())
          .foregroundStyle(selected ? fetchyAccent : Color.secondary.opacity(0.75))
      }
    }
    .padding(.horizontal, 8)
    .padding(.vertical, 4.5)
    .background(
      RoundedRectangle(cornerRadius: 6, style: .continuous)
        .fill(
          selected
            ? FetchyTheme.secondarySelectionFill
            : (hovering ? FetchyTheme.hoverSurface : Color.clear))
    )
    .contentShape(Rectangle())
    .onHover { hovering = $0 }
    .onTapGesture(perform: onSelect)
    .contextMenu {
      if folder.canBackfill {
        Button("补录历史", action: onBackfill).disabled(syncDisabled)
      }
    }
  }
}

// MARK: - Native Sheets: New Download, Folder Name, Keyboard Shortcuts

private struct NewDownloadSheet: View {
  let targetSubfolder: String?
  let onSubmit: ([String]) -> Void
  @Environment(\.dismiss) private var dismiss
  @State private var rawInput = ""

  private var detectedURLs: [String] { extractDownloadableURLs(from: rawInput) }

  var body: some View {
    VStack(alignment: .leading, spacing: 14) {
      HStack(spacing: 10) {
        FetchyDuotoneIcon(name: .download, size: 22, color: fetchyAccent)
        VStack(alignment: .leading, spacing: 2) {
          Text("新建下载").font(.headline)
          Text(
            targetSubfolder.map { "将直接保存至子文件夹「\($0)」" }
              ?? "支持小红书、B站、抖音、YouTube、X 等 32 个平台链接，可一次粘贴多行"
          )
          .font(.caption)
          .foregroundStyle(.secondary)
        }
      }

      TextEditor(text: $rawInput)
        .font(.callout)
        .frame(height: 110)
        .padding(6)
        .background(
          RoundedRectangle(cornerRadius: 8, style: .continuous)
            .fill(Color(nsColor: .textBackgroundColor))
            .overlay(
              RoundedRectangle(cornerRadius: 8, style: .continuous)
                .strokeBorder(FetchyTheme.hairline, lineWidth: 1)
            )
        )

      HStack {
        Button("从剪贴板粘贴") {
          rawInput = NSPasteboard.general.string(forType: .string) ?? ""
        }
        .controlSize(.small)
        if !detectedURLs.isEmpty {
          Text("已识别 \(detectedURLs.count) 条链接")
            .font(.caption)
            .foregroundStyle(fetchyAccent)
        }
        Spacer()
        Button("取消") { dismiss() }
          .keyboardShortcut(.cancelAction)
        Button(detectedURLs.count > 1 ? "下载 \(detectedURLs.count) 条" : "开始下载") {
          onSubmit(detectedURLs)
          dismiss()
        }
        .buttonStyle(.borderedProminent)
        .keyboardShortcut(.defaultAction)
        .disabled(detectedURLs.isEmpty)
      }
    }
    .padding(20)
    .frame(width: 480)
    .onAppear {
      if let clip = NSPasteboard.general.string(forType: .string),
        !extractDownloadableURLs(from: clip).isEmpty
      {
        rawInput = clip
      }
    }
  }
}

private struct FolderNameSheet: View {
  let title: String
  let initialName: String
  let confirmTitle: String
  let onConfirm: (String) -> Void
  @Environment(\.dismiss) private var dismiss
  @State private var name: String

  init(title: String, initialName: String, confirmTitle: String, onConfirm: @escaping (String) -> Void) {
    self.title = title
    self.initialName = initialName
    self.confirmTitle = confirmTitle
    self.onConfirm = onConfirm
    _name = State(initialValue: initialName)
  }

  private var cleaned: String { name.trimmingCharacters(in: .whitespacesAndNewlines) }

  var body: some View {
    VStack(alignment: .leading, spacing: 14) {
      Text(title).font(.headline)
      TextField("文件夹名称", text: $name)
        .textFieldStyle(.roundedBorder)
        .onSubmit {
          guard !cleaned.isEmpty else { return }
          onConfirm(cleaned)
          dismiss()
        }
      Text("将在真实下载目录下同步创建或重命名对应文件夹。")
        .font(.caption)
        .foregroundStyle(.secondary)
      HStack {
        Spacer()
        Button("取消") { dismiss() }
          .keyboardShortcut(.cancelAction)
        Button(confirmTitle) {
          onConfirm(cleaned)
          dismiss()
        }
        .buttonStyle(.borderedProminent)
        .keyboardShortcut(.defaultAction)
        .disabled(cleaned.isEmpty)
      }
    }
    .padding(20)
    .frame(width: 380)
  }
}

struct KeyboardShortcutsSheet: View {
  @Environment(\.dismiss) private var dismiss

  private let sections: [(title: String, items: [(key: String, desc: String)])] = [
    (
      "全局导航",
      [
        ("⌘1 / ⌘2 / ⌘3", "切换 下载 / 收藏夹 / 浏览器"),
        ("⌘F", "搜索下载或收藏 / 浏览器页内查找"),
        ("⌘,", "打开 Fetchy 设置"),
        ("⌘/", "打开快捷键参考"),
      ]
    ),
    (
      "下载与列表操作",
      [
        ("⌘V", "粘贴剪贴板链接并下载到当前目录"),
        ("⌘N", "打开新建下载窗口"),
        ("⌘O", "导入 JSON 收藏清单"),
        ("↑ ↓ ← →", "在网格或列表中移动选中项（加 Shift 扩展选择）"),
        ("Space", "快速查看选中条目"),
        ("Return", "重命名选中条目"),
        ("⌘↓", "使用默认应用打开选中文件"),
        ("⌘⌫", "将选中条目移到废纸篓"),
        ("⌘I", "显示 / 隐藏右侧详情检查器"),
        ("Esc", "关闭检查器或取消选择"),
        ("⌘A", "全选当前视图条目"),
      ]
    ),
    (
      "内置浏览器",
      [
        ("⌘L", "聚焦地址栏"),
        ("⌘R", "重新加载页面"),
        ("⌘[ / ⌘]", "后退 / 前进"),
        ("⌘\\", "展开 / 收起右侧媒体嗅探栏"),
        ("⌘+ / ⌘- / ⌘0", "放大 / 缩小 / 重置页面缩放"),
        ("⇧⌘H", "返回浏览器起始页"),
      ]
    ),
  ]

  var body: some View {
    VStack(spacing: 0) {
      HStack {
        Label("快捷键参考", systemImage: "keyboard")
          .font(.headline)
        Spacer()
        Button("完成") { dismiss() }
          .keyboardShortcut(.cancelAction)
          .controlSize(.small)
      }
      .padding(.horizontal, 20)
      .padding(.vertical, 14)

      Divider()

      Form {
        ForEach(sections, id: \.title) { section in
          Section(section.title) {
            ForEach(section.items, id: \.key) { item in
              HStack {
                Text(item.desc)
                  .font(.callout)
                Spacer()
                Text(item.key)
                  .font(.system(.caption, design: .monospaced).weight(.medium))
                  .foregroundStyle(.secondary)
                  .padding(.horizontal, 7)
                  .padding(.vertical, 2.5)
                  .background(
                    RoundedRectangle(cornerRadius: 5, style: .continuous)
                      .fill(FetchyTheme.subtleSurface)
                  )
              }
            }
          }
        }
      }
      .formStyle(.grouped)
    }
    .frame(width: 500, height: 520)
  }
}
