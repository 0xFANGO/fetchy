import AppKit
import SwiftUI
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

// MARK: - Smart Node.js 22.13+ Runtime Discovery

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
        enrichedPath: buildEnrichedPath(nodeDir: nil, toolsPath: nil))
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
        text: "检测到 Node.js \(bad.version)，但 Fetchy 需要 Node.js 22.13 或更高版本。请升级后重试（brew install node）。",
        code: "dependency_missing")
    }
    lock.unlock()

    let fm = FileManager.default
    let home = fm.homeDirectoryForCurrentUser.path
    var toolsConfig: [String: String] = [:]
    if let res = resources,
      let data = try? Data(contentsOf: res.appendingPathComponent("tools.json")),
      let decoded = try? JSONDecoder().decode([String: String].self, from: data)
    {
      toolsConfig = decoded
    }

    var candidates: [String] = []
    func appendUnique(_ path: String?) {
      guard let path, !path.isEmpty else { return }
      if !candidates.contains(path) { candidates.append(path) }
    }

    // 1. Bundled Resources/bin/node
    if let res = resources {
      appendUnique(res.appendingPathComponent("bin/node").path)
    }
    // 2. ~/Library/Application Support/Fetchy/runtime/bin/node
    appendUnique("\(home)/Library/Application Support/Fetchy/runtime/bin/node")
    // 3. tools.json node + path
    appendUnique(toolsConfig["node"])
    if let rawPath = toolsConfig["path"] {
      for dir in rawPath.split(separator: ":") {
        appendUnique("\(dir)/node")
      }
    }
    // 4. Common macOS Node installations & version managers
    appendUnique("/opt/homebrew/bin/node")
    appendUnique("/usr/local/bin/node")
    appendUnique("\(home)/.volta/bin/node")
    appendUnique("\(home)/.local/share/mise/shims/node")
    appendUnique("\(home)/.asdf/shims/node")
    for path in discoverVersionedNodes(root: "\(home)/.nvm/versions/node", suffix: "bin/node") {
      appendUnique(path)
    }
    for path in discoverVersionedNodes(
      root: "\(home)/.fnm/node-versions", suffix: "installation/bin/node")
    {
      appendUnique(path)
    }
    appendUnique("/opt/local/bin/node")
    if let envPath = ProcessInfo.processInfo.environment["PATH"] {
      for dir in envPath.split(separator: ":") {
        appendUnique("\(dir)/node")
      }
    }

    var bestUnsupported: (path: String, version: String, semver: (Int, Int, Int))?

    for candidate in candidates where fm.isExecutableFile(atPath: candidate) {
      guard let version = probeNodeVersion(candidate),
        let semver = parseSemver(version)
      else { continue }
      if isAtLeast(semver, (22, 13, 0)) {
        let nodeDir = (candidate as NSString).deletingLastPathComponent
        let info = NodeRuntimeInfo(
          path: candidate,
          version: version,
          isSupported: true,
          enrichedPath: buildEnrichedPath(nodeDir: nodeDir, toolsPath: toolsConfig["path"]))
        lock.lock()
        cached = info
        hasAttempted = true
        highestUnsupported = nil
        lock.unlock()
        return info
      } else {
        if bestUnsupported == nil || isGreater(semver, bestUnsupported!.semver) {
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
        text: "检测到 Node.js \(bad.version)，但 Fetchy 需要 Node.js 22.13 或更高版本。请升级后重试（brew install node）。",
        code: "dependency_missing")
    }
    throw FetchyFailure(
      text: "找不到 Node.js 22.13+。请安装后重试（brew install node），或在设置 → 环境检查查看说明。",
      code: "dependency_missing")
  }

  private func discoverVersionedNodes(root: String, suffix: String) -> [String] {
    let fm = FileManager.default
    guard let entries = try? fm.contentsOfDirectory(atPath: root) else { return [] }
    let sorted = entries.compactMap { name -> (String, (Int, Int, Int))? in
      guard name.hasPrefix("v"), let semver = parseSemver(name) else { return nil }
      return (name, semver)
    }.sorted { isGreater($0.1, $1.1) }
    return sorted.map { "\(root)/\($0.0)/\(suffix)" }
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

  private func parseSemver(_ raw: String) -> (Int, Int, Int)? {
    let cleaned = raw.hasPrefix("v") ? String(raw.dropFirst()) : raw
    let parts = cleaned.split(separator: ".").prefix(3).compactMap {
      Int($0.prefix(while: \.isNumber))
    }
    guard parts.count >= 2 else { return nil }
    return (parts[0], parts[1], parts.count > 2 ? parts[2] : 0)
  }

  private func isAtLeast(_ lhs: (Int, Int, Int), _ rhs: (Int, Int, Int)) -> Bool {
    if lhs.0 != rhs.0 { return lhs.0 > rhs.0 }
    if lhs.1 != rhs.1 { return lhs.1 > rhs.1 }
    return lhs.2 >= rhs.2
  }

  private func isGreater(_ lhs: (Int, Int, Int), _ rhs: (Int, Int, Int)) -> Bool {
    if lhs.0 != rhs.0 { return lhs.0 > rhs.0 }
    if lhs.1 != rhs.1 { return lhs.1 > rhs.1 }
    return lhs.2 > rhs.2
  }

  private func buildEnrichedPath(nodeDir: String?, toolsPath: String?) -> String {
    let fm = FileManager.default
    let home = fm.homeDirectoryForCurrentUser.path
    var dirs: [String] = []
    func add(_ dir: String?) {
      guard let dir, !dir.isEmpty, !dirs.contains(dir) else { return }
      dirs.append(dir)
    }

    add(nodeDir)
    if let toolsPath {
      for part in toolsPath.split(separator: ":") { add(String(part)) }
    }
    add("\(home)/.local/bin")
    if let pyVersions = try? fm.contentsOfDirectory(atPath: "\(home)/Library/Python") {
      for ver in pyVersions.sorted(by: >) {
        add("\(home)/Library/Python/\(ver)/bin")
      }
    }
    add("/opt/homebrew/bin")
    add("/opt/homebrew/sbin")
    add("/usr/local/bin")
    add("/usr/local/sbin")
    add("/usr/bin")
    add("/bin")
    add("/usr/sbin")
    add("/sbin")
    if let envPath = ProcessInfo.processInfo.environment["PATH"] {
      for part in envPath.split(separator: ":") { add(String(part)) }
    }
    return dirs.joined(separator: ":")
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

  /// Spawns `node bridge.mjs downloads` once to bootstrap `native/daemon.mjs`, then waits for `bridge.sock`.
  private static func bootstrapDaemon(resources: URL?) async throws {
    let runtime = try NodeRuntimeResolver.shared.resolve(resources: resources)
    guard let res = resources else {
      throw FetchyFailure(text: "找不到应用资源目录，请重新安装 Fetchy。")
    }
    let bridgeScript = res.appendingPathComponent("app/desktop/bridge.mjs")
    let daemonScript = res.appendingPathComponent("app/native/daemon.mjs")

    if FileManager.default.fileExists(atPath: bridgeScript.path) {
      _ = try await runSubprocess(
        runtime: runtime, script: bridgeScript, arguments: ["downloads"], payload: nil)
      return
    }
    guard FileManager.default.fileExists(atPath: daemonScript.path) else {
      throw FetchyFailure(text: "找不到本机下载服务脚本，请重新构建 Fetchy。")
    }
    try await Task.detached(priority: .userInitiated) {
      let process = Process()
      process.executableURL = URL(fileURLWithPath: runtime.path)
      process.arguments = [daemonScript.path]
      var env = ProcessInfo.processInfo.environment
      env["PATH"] = runtime.enrichedPath
      env["FETCHY_DESKTOP_APP"] = Bundle.main.bundleURL.path
      env["FETCHY_DATA_DIR"] = fetchyDataDirectory()
      process.environment = env
      process.standardInput = FileHandle.nullDevice
      process.standardOutput = FileHandle.nullDevice
      process.standardError = FileHandle.nullDevice
      try process.run()
    }.value

    let sock = fetchySocketPath()
    for _ in 0..<40 {
      if FileManager.default.fileExists(atPath: sock) { return }
      try? await Task.sleep(nanoseconds: 100_000_000)
    }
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
    "libraryDownloads", "libraryStats", "librarySearch", "dependencies", "getSettings",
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
    case "deps":
      return ("dependencies", [:], 15)
    case "settings":
      return ("getSettings", [:], 15)
    case "set-output-dir":
      guard let dir = args.first else { return nil }
      return ("saveSettings", ["outputDir": dir, "source": "desktop"], 15)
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
      var filters: [String: Any] = [
        "query": query,
        "platform": platform,
        "folder": folder,
        "topic": topic,
        "kind": kind,
        "limit": limit,
      ]
      if !sort.isEmpty { filters["sort"] = sort }
      return ("librarySearch", ["filters": filters, "offset": offset, "limit": limit, "paginated": true], 25)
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

// MARK: - Brand Accent, Platforms & URL Helpers

/// Unified Fetchy vermilion brand accent (#C94227).
let fetchyAccent = Color(red: 0.788, green: 0.259, blue: 0.153)

enum Pane: Hashable {
  case downloads, browser, accounts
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
  "login_required": "需要登录",
  "login_expired": "登录已过期",
  "auth_required": "媒体拒绝访问",
  "verification_required": "网站要求验证",
  "source_unavailable": "原帖读取失败",
  "unavailable": "原帖不可用或已删除",
  "network_error": "网络中断",
  "timeout": "读取超时",
  "size_limit": "文件超过上限",
  "invalid_attachment": "文件格式无法识别",
  "invalid_url": "媒体地址无法访问",
  "full_text": "正文不完整",
  "attachments": "部分媒体缺失",
  "selection_missing": "收藏夹里已找不到这条",
  "wrong_video": "视频与原帖不符",
  "no_formats": "未找到可下载的视频",
  "save_failed": "下载失败",
  "partial": "部分媒体缺失",
  "dependency_missing": "缺少下载依赖",
  "disk_full": "磁盘空间不足",
  "directory_unwritable": "下载目录不可写",
  "drm": "受版权保护 (DRM)",
  "output_invalid": "输出文件损坏",
  "premium_required": "需要会员权限",
  "engine_error": "下载引擎异常",
]

let nextSteps: [String: String] = [
  "login_required": "登录该网站后重试。",
  "login_expired": "登录已过期，重新登录后重试。",
  "auth_required": "网站仅允许登录用户访问，登录后重试。",
  "verification_required": "在浏览器打开原帖完成人机验证，回来重试。",
  "source_unavailable": "原帖未读出，可能是需要登录、限流或超时。可先重试，或打开原帖确认。",
  "unavailable": "原帖可能已删除或设为私密。",
  "network_error": "网络波动，点击重试即可。",
  "timeout": "网站响应超时，点击重试。",
  "size_limit": "文件超过大小上限。",
  "invalid_attachment": "返回的不是有效图片或视频。",
  "invalid_url": "媒体链接已过期，重试会重新获取。",
  "full_text": "登录后重试可获取完整内容。",
  "attachments": "重试可补下缺失的图片或视频。",
  "selection_missing": "可能已取消收藏。",
  "wrong_video": "下载到的视频与原帖不一致，已丢弃，可重试。",
  "no_formats": "该页面没有可直接下载的视频，可在浏览器播放后嗅探。",
  "save_failed": "检查网络或磁盘空间后重试。",
  "dependency_missing": "本机缺少 yt-dlp 或 FFmpeg，点击「检查依赖」一键安装。",
  "disk_full": "目标磁盘剩余空间不足，请清理空间或更换下载目录后重试。",
  "directory_unwritable": "无法写入当前下载目录，请在设置中检查权限或更改目录。",
  "drm": "该视频受 DRM 数字版权保护，无法直接下载。",
  "output_invalid": "下载后的媒体文件校验未通过，可点击重试重新拉取。",
  "premium_required": "该内容仅限平台付费会员或订阅用户观看。",
  "engine_error": "下载引擎返回异常，请检查网络或更新 yt-dlp 后重试。",
]

let loginReasons: Set<String> = [
  "login_required", "login_expired", "auth_required",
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
  var stepHint: String { nextSteps[reason] ?? "点击重试，或打开原帖确认。" }
  var needsLogin: Bool { loginReasons.contains(reason) }
  var needsVerification: Bool { reason == "verification_required" }
  var isDependencyMissing: Bool { reason == "dependency_missing" }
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
  @Published var revision = 0
  @Published var notice = ""
  @Published var dependencies: DependencyStatus?
  @Published var checkingDependencies = false
  let commands = LocalCommands()

  private var pushDebounceTask: Task<Void, Never>?
  private var listenerStarted = false
  private var hasInitialSnapshot = false
  private var previousActiveByKey: [String: ActiveDownloadItem] = [:]
  private var previousFailedKeys: Set<String> = []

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
      if event == "libraryState" || event == "state" {
        let directData =
          (payload["data"] as? [String: Any])
          ?? ((payload["state"] as? [String: Any])?["libraryState"] as? [String: Any])
        if let data = directData,
          data["active"] != nil || data["stats"] != nil || data["counts"] != nil
        {
          self.applyDownloadsPayload(data)
        } else {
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
    if worksChanged { revision += 1 }
    active = nextActive
    failed = nextFailed
    stats = nextStats

    if let dir = (res["downloadsDir"] as? String) ?? (res["outputDir"] as? String), !dir.isEmpty {
      downloadsDir = URL(fileURLWithPath: dir, isDirectory: true)
    }

    // Update Dock icon badge
    let runningCount = nextActive.filter { !$0.isInterrupted }.count
    NSApp.dockTile.badgeLabel = runningCount > 0 ? "\(runningCount)" : nil
  }

  func watch() async {
    startPushListener()
    FetchyNotifications.requestAuthorizationIfNeeded()
    while !Task.isCancelled {
      await refresh()
      let intervalNs: UInt64 = active.isEmpty ? 15_000_000_000 : 1_200_000_000
      try? await Task.sleep(nanoseconds: intervalNs)
    }
  }

  func checkDependencies(force: Bool = false) async {
    if checkingDependencies { return }
    if !force && dependencies != nil { return }
    checkingDependencies = true
    defer { checkingDependencies = false }

    let localNode: NodeRuntimeInfo? = await Task.detached(priority: .utility) {
      if let info = try? NodeRuntimeResolver.shared.resolve() { return info }
      return NodeRuntimeResolver.shared.peekCached()
    }.value

    let raw = try? await commands.run(["deps"], bridge: true) as? [String: Any]
    dependencies = DependencyStatus.parse(raw, localNode: localNode)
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
    _ url: String, title: String? = nil, referer: String? = nil, pageUrl: String? = nil
  ) async -> Bool {
    var body: [String: Any] = ["url": url]
    if let title, !title.isEmpty { body["title"] = title }
    if let referer, !referer.isEmpty { body["referer"] = referer }
    if let pageUrl, !pageUrl.isEmpty { body["pageUrl"] = pageUrl }
    guard let data = try? JSONSerialization.data(withJSONObject: body) else { return false }
    do {
      _ = try await commands.run(["download-url"], bridge: true, payload: data)
      notice = ""
      await refresh()
      return true
    } catch {
      notice = error.localizedDescription
      return false
    }
  }

  func cancelItem(_ item: ActiveDownloadItem) async {
    do {
      _ = try await commands.run(["cancel-item", item.id, item.taskId, item.key], bridge: true)
      await refresh()
    } catch {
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
      await refresh()
    } catch {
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

// MARK: - AppState & MainView

@MainActor final class AppState: ObservableObject {
  @Published var pane: Pane = .downloads {
    didSet {
      browser.isPaneActive = (pane == .browser)
    }
  }
  @Published var focusedSite: String?
  @Published var signedInSites: Set<String> = []
  @Published var toast: ToastMessage?

  // Menu & keyboard shortcut triggers
  @Published var openImportManifestToken = 0
  @Published var focusSearchToken = 0
  @Published var toggleInspectorToken = 0
  @Published var quickLookToken = 0
  @Published var findInPageToken = 0

  let browser = BrowserModel()
  let downloads = DownloadsModel()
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
    browser.onToast = { [weak self] text, style in
      self?.showToast(text, style: style)
    }
  }

  func showToast(
    _ text: String, style: ToastStyle = .info, actionTitle: String? = nil,
    action: (() -> Void)? = nil
  ) {
    toastDismissTask?.cancel()
    withAnimation(.snappy(duration: 0.22)) {
      toast = ToastMessage(text: text, style: style, actionTitle: actionTitle, action: action)
    }
    toastDismissTask = Task { [weak self] in
      try? await Task.sleep(nanoseconds: 3_200_000_000)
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
    if signingIn {
      Task {
        if let info = try? await browser.siteInfo(url) { focusedSite = info.site }
      }
    }
  }

  func openFavorites(_ shortcut: PlatformShortcut) {
    pane = .browser
    browser.openFavorites(shortcut)
  }

  func openSettings(tab: SettingsTab = .general) {
    SettingsWindowController.shared.open(app: self, tab: tab)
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

  func queueURLs(_ urls: [String]) {
    guard !urls.isEmpty else { return }
    let batch = Array(urls.prefix(20))
    showToast(
      batch.count == 1 ? "正在加入下载队列…" : "正在将 \(batch.count) 个链接加入队列…", style: .info)
    Task {
      var okCount = 0
      for url in batch {
        if await downloads.startUrlDownload(url) {
          okCount += 1
        }
      }
      if okCount > 0 {
        showToast(
          okCount == 1 ? "已加入下载队列" : "已将 \(okCount) 个链接加入下载队列",
          style: .success)
      } else {
        let msg = downloads.notice.isEmpty ? "加入下载失败，请检查链接后重试。" : downloads.notice
        showToast(msg, style: .error)
      }
    }
  }
}

struct MainView: View {
  @EnvironmentObject var app: AppState

  private var activeCount: Int {
    app.downloads.active.filter { !$0.isInterrupted }.count
  }

  var body: some View {
    ZStack(alignment: .bottom) {
      // Keep all 3 panes alive so switching tabs is instantaneous with zero state loss or spinner flash.
      ZStack {
        DownloadsHomePane(downloads: app.downloads)
          .opacity(app.pane == .downloads ? 1 : 0)
          .allowsHitTesting(app.pane == .downloads)
          .accessibilityHidden(app.pane != .downloads)

        BrowserPane(browser: app.browser)
          .opacity(app.pane == .browser ? 1 : 0)
          .allowsHitTesting(app.pane == .browser)
          .accessibilityHidden(app.pane != .browser)

        AccountsPane()
          .opacity(app.pane == .accounts ? 1 : 0)
          .allowsHitTesting(app.pane == .accounts)
          .accessibilityHidden(app.pane != .accounts)
      }

      if let toast = app.toast {
        ToastBanner(toast: toast) {
          app.dismissToast()
        }
        .padding(.bottom, 18)
        .transition(.move(edge: .bottom).combined(with: .opacity))
        .zIndex(100)
      }
    }
    .frame(minWidth: 960, minHeight: 620)
    .tint(fetchyAccent)
    .toolbar {
      ToolbarItem(placement: .principal) {
        HStack(spacing: 2) {
          panePill(
            title: "下载",
            symbol: "arrow.down.circle",
            badge: activeCount,
            active: app.pane == .downloads
          ) { app.pane = .downloads }
          panePill(
            title: "浏览器",
            symbol: "safari",
            badge: 0,
            active: app.pane == .browser
          ) { app.pane = .browser }
          panePill(
            title: "账号",
            symbol: "person.crop.circle",
            badge: 0,
            active: app.pane == .accounts
          ) { app.pane = .accounts }
        }
        .padding(3)
        .background(
          Capsule().fill(Color.primary.opacity(0.06))
        )
      }

      ToolbarItemGroup(placement: .primaryAction) {
        Button {
          app.pane = .downloads
          app.pasteAndDownloadFromClipboard()
        } label: {
          Label("粘贴下载", systemImage: "doc.on.clipboard")
        }
        .help("粘贴剪贴板里的链接并下载 (⌘V)")

        Button {
          app.downloads.openDownloadsFolder()
        } label: {
          Label("下载文件夹", systemImage: "folder")
        }
        .help("在访达中打开下载文件夹")

        Button {
          app.openSettings(tab: .general)
        } label: {
          Label("设置", systemImage: "gearshape")
        }
        .help("Fetchy 设置 (⌘,)")
      }
    }
    .task {
      await app.downloads.watch()
    }
  }

  @ViewBuilder private func panePill(
    title: String, symbol: String, badge: Int, active: Bool, action: @escaping () -> Void
  ) -> some View {
    Button(action: action) {
      HStack(spacing: 5) {
        Image(systemName: symbol)
          .font(.caption.weight(active ? .semibold : .regular))
        Text(title)
          .font(.callout.weight(active ? .semibold : .regular))
        if badge > 0 {
          Text("\(badge)")
            .font(.caption2.weight(.bold)).monospacedDigit()
            .foregroundStyle(.white)
            .padding(.horizontal, 5).padding(.vertical, 1)
            .background(Capsule().fill(fetchyAccent))
        }
      }
      .foregroundStyle(active ? fetchyAccent : .primary)
      .padding(.horizontal, 12).padding(.vertical, 5)
      .background {
        if active {
          Capsule()
            .fill(Color(nsColor: .controlBackgroundColor))
            .shadow(color: .black.opacity(0.08), radius: 2, y: 1)
        }
      }
    }
    .buttonStyle(.plain)
  }
}
