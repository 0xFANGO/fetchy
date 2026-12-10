import AppKit
import CryptoKit
import Foundation

// MARK: - Pinned Verified macOS arm64 Runtime Artifacts

struct PinnedRuntimeArtifact: Sendable {
  enum ArchiveKind: Sendable {
    case rawBinary
    case gzip(expectedBinarySHA256: String)
    case tarGz(memberPath: String)
  }

  let id: String
  let binaryName: String
  let displayName: String
  let version: String
  let url: URL
  let sha256: String
  let archiveKind: ArchiveKind
  let versionArgs: [String]
}

enum PinnedRuntimeCatalog {
  static let node = PinnedRuntimeArtifact(
    id: "node",
    binaryName: "node",
    displayName: "Node.js 22.24.0",
    version: "v22.24.0",
    url: URL(string: "https://nodejs.org/dist/v22.24.0/node-v22.24.0-darwin-arm64.tar.gz")!,
    sha256: "3c50870c74752340f1413be9b5005f1b1d71dbbe8e1a890a9425568614a75b5b",
    archiveKind: .tarGz(memberPath: "node-v22.24.0-darwin-arm64/bin/node"),
    versionArgs: ["--version"]
  )

  static let ytdlp = PinnedRuntimeArtifact(
    id: "ytdlp",
    binaryName: "yt-dlp",
    displayName: "yt-dlp 2026.12.06",
    version: "2026.12.06",
    url: URL(
      string: "https://github.com/yt-dlp/yt-dlp/releases/download/2026.12.06/yt-dlp_macos")!,
    sha256: "4cc85940e10e5d7f8705d1461dba87fda6d9f703fc3ea3de978349c4492c1417",
    archiveKind: .rawBinary,
    versionArgs: ["--version"]
  )

  static let ffmpeg = PinnedRuntimeArtifact(
    id: "ffmpeg",
    binaryName: "ffmpeg",
    displayName: "FFmpeg 6.1.1",
    version: "ffmpeg version 6.0",
    url: URL(
      string:
        "https://github.com/eugeneware/ffmpeg-static/releases/download/b6.1.1/ffmpeg-darwin-arm64.gz"
    )!,
    sha256: "8923876afa8db5585022d7860ec7e589af192f441c56793971276d450ed3bbfa",
    archiveKind: .gzip(
      expectedBinarySHA256: "a90e3db6a3fd35f6074b013f948b1aa45b31c6375489d39e572bea3f18336584"),
    versionArgs: ["-version"]
  )

  static let ffprobe = PinnedRuntimeArtifact(
    id: "ffprobe",
    binaryName: "ffprobe",
    displayName: "ffprobe 6.1.1",
    version: "ffprobe version 6.0",
    url: URL(
      string:
        "https://github.com/eugeneware/ffmpeg-static/releases/download/b6.1.1/ffprobe-darwin-arm64.gz"
    )!,
    sha256: "d986a8ec7b030899fe66a8a288ed809a3543338705a3ce178cfb85869c5d80be",
    archiveKind: .gzip(
      expectedBinarySHA256: "bb2db6f5d8cef919da12fbf592119a987202a8c060a886f3cab091f9cab90b64"),
    versionArgs: ["-version"]
  )

  static let all: [PinnedRuntimeArtifact] = [node, ytdlp, ffmpeg, ffprobe]
}

// MARK: - Unified Runtime Search Paths & Local Probe Snapshot

struct DiscoveredToolInfo: Sendable, Equatable {
  let ok: Bool
  let path: String?
  let version: String?
}

struct LocalRuntimeSnapshot: Sendable, Equatable {
  let node: DiscoveredToolInfo
  let ytdlp: DiscoveredToolInfo
  let ffmpeg: DiscoveredToolInfo
  let ffprobe: DiscoveredToolInfo
}

enum RuntimePaths {
  ///Managed runtime directory (`~/Library/Application Support/Fetchy/runtime/bin` or `$FETCHY_DATA_DIR/runtime/bin`).
  static func managedBinDirectory(dataDir: String? = nil) -> String {
    let base = dataDir ?? fetchyDataDirectory()
    return (base as NSString).appendingPathComponent("runtime/bin")
  }

  static func defaultAppSupportRuntimeBin() -> String {
    FileManager.default.homeDirectoryForCurrentUser
      .appendingPathComponent("Library/Application Support/Fetchy/runtime/bin")
      .path
  }

  static func bundledBinDirectory(resources: URL? = Bundle.main.resourceURL) -> String? {
    guard let res = resources else { return nil }
    return res.appendingPathComponent("bin").path
  }

  /// Dev-only `.venv/bin` when running `dist/Fetchy.app` inside a source checkout.
  static func devRepoVenvBinDirectory(bundleURL: URL = Bundle.main.bundleURL) -> String? {
    // <repo>/dist/Fetchy.app -> <repo>
    let distDir = bundleURL.deletingLastPathComponent()
    guard distDir.lastPathComponent == "dist" else { return nil }
    let repoRoot = distDir.deletingLastPathComponent()
    let pkgJson = repoRoot.appendingPathComponent("package.json").path
    let venvBin = repoRoot.appendingPathComponent(".venv/bin").path
    let fm = FileManager.default
    guard fm.fileExists(atPath: pkgJson), fm.fileExists(atPath: venvBin) else { return nil }
    return venvBin
  }

  static func readToolsConfig(resources: URL? = Bundle.main.resourceURL) -> [String: String] {
    guard let res = resources,
      let data = try? Data(contentsOf: res.appendingPathComponent("tools.json")),
      let raw = try? JSONSerialization.jsonObject(with: data) as? [String: Any]
    else { return [:] }
    var out: [String: String] = [:]
    for (k, v) in raw {
      if let str = v as? String { out[k] = str }
    }
    return out
  }

  /// Ordered directory search path strictly obeying:
  /// 1) `<Bundle>/Contents/Resources/bin/`
  /// 2) `~/Library/Application Support/Fetchy/runtime/bin/` (and `$FETCHY_DATA_DIR/runtime/bin/`)
  /// 3) Repo `.venv/bin` (dev only)
  /// 4) `nvm`/`fnm`/`volta`/`mise`/`asdf`/`/opt/homebrew/bin`/`/usr/local/bin` + user/system bins
  static func orderedSearchDirectories(
    resources: URL? = Bundle.main.resourceURL,
    preferredNodeDir: String? = nil
  ) -> [String] {
    let fm = FileManager.default
    let home = fm.homeDirectoryForCurrentUser.path
    let toolsConfig = readToolsConfig(resources: resources)

    var dirs: [String] = []
    func add(_ dir: String?) {
      guard let dir, !dir.isEmpty, !dirs.contains(dir) else { return }
      dirs.append(dir)
    }

    // 1. Bundled Contents/Resources/bin
    add(bundledBinDirectory(resources: resources))
    if let res = resources, let relBin = toolsConfig["bundledBin"], !relBin.isEmpty {
      add(res.appendingPathComponent(relBin).path)
    }

    // 2. In-app managed runtime/bin
    add(managedBinDirectory())
    add(defaultAppSupportRuntimeBin())

    // Optional resolved node directory if it came from bundled/managed or version manager
    add(preferredNodeDir)

    // 3. Repo .venv/bin (dev only)
    add(devRepoVenvBinDirectory())

    // 4. Version managers & standard macOS package locations
    for dir in discoverVersionedNodeDirs(root: "\(home)/.nvm/versions/node", suffix: "bin") {
      add(dir)
    }
    for dir in discoverVersionedNodeDirs(
      root: "\(home)/.fnm/node-versions", suffix: "installation/bin")
    {
      add(dir)
    }
    for dir in discoverVersionedNodeDirs(
      root: "\(home)/Library/Application Support/fnm/node-versions", suffix: "installation/bin")
    {
      add(dir)
    }
    add("\(home)/.volta/bin")
    add("\(home)/.local/share/mise/shims")
    add("\(home)/.asdf/shims")
    add("/opt/homebrew/bin")
    add("/opt/homebrew/sbin")
    add("/usr/local/bin")
    add("/usr/local/sbin")
    add("/opt/local/bin")
    add("\(home)/.local/bin")
    if let pyVersions = try? fm.contentsOfDirectory(atPath: "\(home)/Library/Python") {
      for ver in pyVersions.sorted(by: >) {
        add("\(home)/Library/Python/\(ver)/bin")
      }
    }
    if let toolsPath = toolsConfig["path"] {
      for part in toolsPath.split(separator: ":") { add(String(part)) }
    }
    if let envPath = ProcessInfo.processInfo.environment["PATH"] {
      for part in envPath.split(separator: ":") { add(String(part)) }
    }
    add("/usr/bin")
    add("/bin")
    add("/usr/sbin")
    add("/sbin")
    return dirs
  }

  static func findExecutable(
    named name: String,
    resources: URL? = Bundle.main.resourceURL
  ) -> String? {
    let fm = FileManager.default
    for dir in orderedSearchDirectories(resources: resources) {
      let candidate = (dir as NSString).appendingPathComponent(name)
      var isDir: ObjCBool = false
      if fm.fileExists(atPath: candidate, isDirectory: &isDir), !isDir.boolValue,
        fm.isExecutableFile(atPath: candidate)
      {
        return candidate
      }
    }
    return nil
  }

  static func discoverVersionedNodeDirs(root: String, suffix: String) -> [String] {
    let fm = FileManager.default
    guard let entries = try? fm.contentsOfDirectory(atPath: root) else { return [] }
    let sorted = entries.compactMap { name -> (String, (Int, Int, Int))? in
      guard name.hasPrefix("v"), let semver = parseSemver(name) else { return nil }
      return (name, semver)
    }.sorted { isSemverGreater($0.1, $1.1) }
    return sorted.map { "\(root)/\($0.0)/\(suffix)" }
  }

  static func parseSemver(_ raw: String) -> (Int, Int, Int)? {
    let cleaned = raw.hasPrefix("v") ? String(raw.dropFirst()) : raw
    let parts = cleaned.split(separator: ".").prefix(3).compactMap {
      Int($0.prefix(while: \.isNumber))
    }
    guard parts.count >= 2 else { return nil }
    return (parts[0], parts[1], parts.count > 2 ? parts[2] : 0)
  }

  static func isSemverAtLeast(_ lhs: (Int, Int, Int), _ rhs: (Int, Int, Int)) -> Bool {
    if lhs.0 != rhs.0 { return lhs.0 > rhs.0 }
    if lhs.1 != rhs.1 { return lhs.1 > rhs.1 }
    return lhs.2 >= rhs.2
  }

  static func isSemverGreater(_ lhs: (Int, Int, Int), _ rhs: (Int, Int, Int)) -> Bool {
    if lhs.0 != rhs.0 { return lhs.0 > rhs.0 }
    if lhs.1 != rhs.1 { return lhs.1 > rhs.1 }
    return lhs.2 > rhs.2
  }
}

// MARK: - Streaming SHA-256 & Bounded Process Helper

enum RuntimeVerifier {
  static func sha256Hex(of fileURL: URL) throws -> String {
    let handle = try FileHandle(forReadingFrom: fileURL)
    defer { try? handle.close() }
    var hasher = SHA256()
    while autoreleasepool(invoking: {
      guard let chunk = try? handle.read(upToCount: 64 * 1024), !chunk.isEmpty else {
        return false
      }
      hasher.update(data: chunk)
      return true
    }) {}
    return hasher.finalize().map { String(format: "%02x", $0) }.joined()
  }

  static func runCommand(
    executable: String,
    arguments: [String],
    environment: [String: String]? = nil,
    timeoutSeconds: TimeInterval = 25
  ) -> (code: Int32, stdout: String, stderr: String) {
    let process = Process()
    process.executableURL = URL(fileURLWithPath: executable)
    process.arguments = arguments
    if let environment { process.environment = environment }
    let outPipe = Pipe()
    let errPipe = Pipe()
    process.standardInput = FileHandle.nullDevice
    process.standardOutput = outPipe
    process.standardError = errPipe
    do {
      try process.run()
    } catch {
      return (-1, "", error.localizedDescription)
    }
    let outLock = NSLock()
    var outData = Data()
    var errData = Data()
    let group = DispatchGroup()
    group.enter()
    DispatchQueue.global(qos: .utility).async {
      let data = outPipe.fileHandleForReading.readDataToEndOfFile()
      outLock.lock()
      outData = data
      outLock.unlock()
      group.leave()
    }
    group.enter()
    DispatchQueue.global(qos: .utility).async {
      let data = errPipe.fileHandleForReading.readDataToEndOfFile()
      outLock.lock()
      errData = data
      outLock.unlock()
      group.leave()
    }
    let watchdog = DispatchWorkItem {
      if process.isRunning {
        process.terminate()
        DispatchQueue.global(qos: .utility).asyncAfter(deadline: .now() + 0.4) {
          if process.isRunning { Darwin.kill(process.processIdentifier, SIGKILL) }
        }
      }
    }
    DispatchQueue.global(qos: .utility).asyncAfter(
      deadline: .now() + timeoutSeconds, execute: watchdog)
    process.waitUntilExit()
    watchdog.cancel()
    _ = group.wait(timeout: .now() + 1.5)
    try? outPipe.fileHandleForReading.close()
    try? errPipe.fileHandleForReading.close()
    outLock.lock()
    let outSnapshot = outData
    let errSnapshot = errData
    outLock.unlock()
    let stdout = String(decoding: outSnapshot.prefix(65536), as: UTF8.self)
      .trimmingCharacters(in: .whitespacesAndNewlines)
    let stderr = String(decoding: errSnapshot.prefix(65536), as: UTF8.self)
      .trimmingCharacters(in: .whitespacesAndNewlines)
    return (process.terminationStatus, stdout, stderr)
  }
}

// MARK: - Cached Local Tool Probe (Fast Path for Standalone PyInstaller yt-dlp_macos)

private final class ToolProbeCache: @unchecked Sendable {
  static let shared = ToolProbeCache()
  private static let defaultsKey = "toolProbeVersionsV1"

  private struct Entry {
    let mtime: TimeInterval
    let size: Int64
    let version: String
  }

  private let lock = NSLock()
  private var entries: [String: Entry] = [:]
  private let defaults = UserDefaults(suiteName: "app.fetchy.desktop.tool-probe")

  init() {
    if let stored = defaults?.dictionary(forKey: Self.defaultsKey) as? [String: [String: Any]] {
      for (path, info) in stored {
        if let mtime = info["mtime"] as? TimeInterval,
          let size = (info["size"] as? NSNumber)?.int64Value,
          let version = info["version"] as? String, !version.isEmpty
        {
          entries[path] = Entry(mtime: mtime, size: size, version: version)
        }
      }
    }
  }

  private func persistLocked() {
    guard let defaults else { return }
    var serialized: [String: [String: Any]] = [:]
    for (path, entry) in entries {
      serialized[path] = ["mtime": entry.mtime, "size": entry.size, "version": entry.version]
    }
    defaults.set(serialized, forKey: Self.defaultsKey)
  }

  func clear() {
    lock.lock()
    entries.removeAll()
    defaults?.removeObject(forKey: Self.defaultsKey)
    lock.unlock()
  }

  func probeVersion(path: String, args: [String], timeoutSeconds: TimeInterval = 25) -> String? {
    guard let attrs = try? FileManager.default.attributesOfItem(atPath: path),
      let modDate = attrs[.modificationDate] as? Date,
      let sizeNum = attrs[.size] as? NSNumber
    else { return nil }
    let mtime = modDate.timeIntervalSince1970
    let size = sizeNum.int64Value

    lock.lock()
    if let hit = entries[path], hit.mtime == mtime && hit.size == size {
      lock.unlock()
      return hit.version
    }
    lock.unlock()

    // Fast path 1: bundled yt-dlp inside our own signed app Resources/bin/ (codesign changes SHA-256).
    let standardizedPath = URL(fileURLWithPath: path).standardizedFileURL.path
    if let bundledYtDlp = Bundle.main.resourceURL?.appendingPathComponent("bin/yt-dlp")
      .standardizedFileURL.path,
      standardizedPath == bundledYtDlp,
      FileManager.default.isExecutableFile(atPath: standardizedPath)
    {
      let ver = PinnedRuntimeCatalog.ytdlp.version
      lock.lock()
      entries[path] = Entry(mtime: mtime, size: size, version: ver)
      persistLocked()
      lock.unlock()
      return ver
    }

    // Fast path 2: SHA-256 match for standalone pinned yt-dlp_macos in managed runtime.
    if (path as NSString).lastPathComponent == "yt-dlp",
      let digest = try? RuntimeVerifier.sha256Hex(of: URL(fileURLWithPath: path)),
      digest.caseInsensitiveCompare(PinnedRuntimeCatalog.ytdlp.sha256) == .orderedSame
    {
      let ver = PinnedRuntimeCatalog.ytdlp.version
      lock.lock()
      entries[path] = Entry(mtime: mtime, size: size, version: ver)
      persistLocked()
      lock.unlock()
      return ver
    }

    let res = RuntimeVerifier.runCommand(
      executable: path, arguments: args, timeoutSeconds: timeoutSeconds)
    guard res.code == 0 else { return nil }
    let firstLine = res.stdout.split(separator: "\n").first.map(String.init) ?? ""
    let summary = firstLine.split(whereSeparator: \.isWhitespace).prefix(3).joined(separator: " ")
    guard !summary.isEmpty else { return nil }

    lock.lock()
    entries[path] = Entry(mtime: mtime, size: size, version: summary)
    persistLocked()
    lock.unlock()
    return summary
  }
}

// MARK: - URLSession File Download Delegate with Byte Progress

private final class FileDownloadDelegate: NSObject, URLSessionDownloadDelegate, @unchecked Sendable
{
  private let onProgress: @Sendable (Int64, Int64) -> Void
  private let lock = NSLock()
  private var continuation: CheckedContinuation<URL, Error>?
  private var tempDestination: URL?

  init(
    continuation: CheckedContinuation<URL, Error>,
    onProgress: @escaping @Sendable (Int64, Int64) -> Void
  ) {
    self.continuation = continuation
    self.onProgress = onProgress
  }

  func urlSession(
    _ session: URLSession,
    downloadTask: URLSessionDownloadTask,
    didWriteData bytesWritten: Int64,
    totalBytesWritten: Int64,
    totalBytesExpectedToWrite: Int64
  ) {
    onProgress(totalBytesWritten, totalBytesExpectedToWrite)
  }

  func urlSession(
    _ session: URLSession,
    downloadTask: URLSessionDownloadTask,
    didFinishDownloadingTo location: URL
  ) {
    let fm = FileManager.default
    let copyURL = fm.temporaryDirectory.appendingPathComponent(
      "fetchy-dl-\(UUID().uuidString).tmp")
    do {
      if let http = downloadTask.response as? HTTPURLResponse,
        !(200..<300).contains(http.statusCode)
      {
        throw FetchyFailure(
          text: "下载服务器返回 HTTP \(http.statusCode)。", code: "network_error")
      }
      try fm.moveItem(at: location, to: copyURL)
      lock.lock()
      tempDestination = copyURL
      let cont = continuation
      continuation = nil
      lock.unlock()
      cont?.resume(returning: copyURL)
    } catch {
      try? fm.removeItem(at: copyURL)
      lock.lock()
      let cont = continuation
      continuation = nil
      lock.unlock()
      cont?.resume(throwing: error)
    }
  }

  func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
    guard let error else { return }
    lock.lock()
    let cont = continuation
    continuation = nil
    if let dest = tempDestination {
      try? FileManager.default.removeItem(at: dest)
      tempDestination = nil
    }
    lock.unlock()
    cont?.resume(throwing: error)
  }
}

// MARK: - CLI & Browser Extension Status Models

struct CLIIntegrationStatus: Equatable {
  var installed = false
  var pointsToCurrentBundle = false
  var symlinkPath = ""
  var targetPath = ""
  var inLoginPath = true
}

struct ExtensionIntegrationStatus: Equatable {
  var chromeConnected = false
  var egoConnected = false
  var runtimeHealthy = true
  var extensionId: String?
}

// MARK: - RuntimeManager (Zero-CLI Bootstrap, Stale runtime.json Repair & 1-Click Setup)

@MainActor final class RuntimeManager: ObservableObject {
  static let shared = RuntimeManager()

  @Published var isInstalling = false
  @Published var overallProgress: Double = 0
  @Published var statusText = ""
  @Published var lastError: String?

  @Published var cliStatus = CLIIntegrationStatus()
  @Published var extensionStatus = ExtensionIntegrationStatus()
  @Published var busyIntegration = false
  @Published var integrationFeedback = ""
  @Published var showPathHint = false

  private var installTask: Task<Void, Never>?
  private var installGeneration: UInt64 = 0

  func invalidateCache() {
    ToolProbeCache.shared.clear()
    NodeRuntimeResolver.shared.invalidate()
  }

  /// Pure-Swift local dependency probe — works even when zero Node.js is installed on the Mac.
  nonisolated static func probeLocalRuntime(
    resources: URL? = Bundle.main.resourceURL
  ) -> LocalRuntimeSnapshot {
    let nodeInfo: DiscoveredToolInfo
    if let resolved = try? NodeRuntimeResolver.shared.resolve(resources: resources) {
      nodeInfo = DiscoveredToolInfo(ok: resolved.isSupported, path: resolved.path, version: resolved.version)
    } else if let bad = NodeRuntimeResolver.shared.peekCached() {
      nodeInfo = DiscoveredToolInfo(ok: false, path: bad.path, version: bad.version)
    } else {
      nodeInfo = DiscoveredToolInfo(ok: false, path: nil, version: nil)
    }

    func probeTool(_ name: String, args: [String]) -> DiscoveredToolInfo {
      guard let path = RuntimePaths.findExecutable(named: name, resources: resources) else {
        return DiscoveredToolInfo(ok: false, path: nil, version: nil)
      }
      if let ver = ToolProbeCache.shared.probeVersion(path: path, args: args) {
        return DiscoveredToolInfo(ok: true, path: path, version: ver)
      }
      return DiscoveredToolInfo(ok: false, path: path, version: nil)
    }

    return LocalRuntimeSnapshot(
      node: nodeInfo,
      ytdlp: probeTool("yt-dlp", args: ["--version"]),
      ffmpeg: probeTool("ffmpeg", args: ["-version"]),
      ffprobe: probeTool("ffprobe", args: ["-version"])
    )
  }

  // MARK: - Stale runtime.json & fetchy-native-host Detection & Auto-Repair

  /// Detects stale `~/Library/Application Support/Fetchy/runtime.json` (`nodePath` or tool paths missing on disk)
  /// and repairs it atomically using the newly discovered Node runtime.
  nonisolated static func repairStaleRuntimeJsonIfNeeded(
    resources: URL? = Bundle.main.resourceURL,
    dataDir: String? = nil
  ) -> Bool {
    let fm = FileManager.default
    let directory = dataDir ?? fetchyDataDirectory()
    let runtimeFile = (directory as NSString).appendingPathComponent("runtime.json")
    guard fm.fileExists(atPath: runtimeFile),
      let data = try? Data(contentsOf: URL(fileURLWithPath: runtimeFile)),
      var json = try? JSONSerialization.jsonObject(with: data) as? [String: Any]
    else { return false }

    let currentNodePath = json["nodePath"] as? String ?? ""
    let nodeMissing = currentNodePath.isEmpty || !fm.isExecutableFile(atPath: currentNodePath)

    var engineOpts = json["engineOptions"] as? [String: Any] ?? [:]
    let toolSpecs: [(key: String, bin: String)] = [
      ("ytDlpPath", "yt-dlp"),
      ("ffmpegLocation", "ffmpeg"),
      ("ffprobePath", "ffprobe"),
    ]
    var toolsChanged = false
    for spec in toolSpecs {
      let existing = engineOpts[spec.key] as? String
      if let existing, !existing.isEmpty, fm.isExecutableFile(atPath: existing) {
        continue
      }
      if let discovered = RuntimePaths.findExecutable(named: spec.bin, resources: resources) {
        if existing != discovered {
          engineOpts[spec.key] = discovered
          toolsChanged = true
        }
      } else if existing != nil {
        engineOpts.removeValue(forKey: spec.key)
        toolsChanged = true
      }
    }

    guard nodeMissing || toolsChanged else { return false }
    guard let resolvedNode = try? NodeRuntimeResolver.shared.resolve(resources: resources) else {
      return false
    }

    json["nodePath"] = resolvedNode.path
    json["path"] = resolvedNode.enrichedPath
    json["engineOptions"] = engineOpts

    guard
      let updatedData = try? JSONSerialization.data(
        withJSONObject: json, options: [.prettyPrinted, .sortedKeys])
    else { return false }

    let tempFile = runtimeFile + ".tmp-\(UUID().uuidString)"
    do {
      try updatedData.write(to: URL(fileURLWithPath: tempFile), options: .atomic)
      try fm.setAttributes([.posixPermissions: 0o600], ofItemAtPath: tempFile)
      if fm.fileExists(atPath: runtimeFile) {
        _ = try fm.replaceItemAt(
          URL(fileURLWithPath: runtimeFile), withItemAt: URL(fileURLWithPath: tempFile))
      } else {
        try fm.moveItem(atPath: tempFile, toPath: runtimeFile)
      }
      try? fm.setAttributes([.posixPermissions: 0o600], ofItemAtPath: runtimeFile)
    } catch {
      try? fm.removeItem(atPath: tempFile)
      return false
    }

    // Also repair fetchy-native-host wrapper if its embedded nodePath or host.mjs moved.
    let launcherPath = (directory as NSString).appendingPathComponent("fetchy-native-host")
    if nodeMissing, fm.fileExists(atPath: launcherPath),
      let res = resources
    {
      let bundledHost = res.appendingPathComponent("app/native/host.mjs").path
      if fm.fileExists(atPath: bundledHost) {
        let quote: (String) -> String = { "'" + $0.replacingOccurrences(of: "'", with: "'\\''") + "'" }
        let script =
          "#!/bin/sh\nexport FETCHY_DATA_DIR=\(quote(directory))\nexec \(quote(resolvedNode.path)) \(quote(bundledHost)) \"$@\"\n"
        if let scriptData = script.data(using: .utf8) {
          try? scriptData.write(to: URL(fileURLWithPath: launcherPath), options: .atomic)
          try? fm.setAttributes([.posixPermissions: 0o700], ofItemAtPath: launcherPath)
        }
      }
    }
    return true
  }

  // MARK: - 1-Click Self-Bootstrapping Runtime Installer

  func cancelInstall() {
    installGeneration &+= 1
    installTask?.cancel()
    installTask = nil
    isInstalling = false
    statusText = ""
  }

  func installMissingRuntime(
    currentStatus: DependencyStatus?,
    forceAll: Bool = false,
    onCompleted: (@MainActor () async -> Void)? = nil
  ) {
    guard !isInstalling else { return }

    let targets: [PinnedRuntimeArtifact]
    if forceAll || currentStatus == nil {
      targets = PinnedRuntimeCatalog.all
    } else if let status = currentStatus {
      var missing: [PinnedRuntimeArtifact] = []
      if !status.node.ok { missing.append(PinnedRuntimeCatalog.node) }
      if !status.ytdlp.ok { missing.append(PinnedRuntimeCatalog.ytdlp) }
      if !status.ffmpeg.ok { missing.append(PinnedRuntimeCatalog.ffmpeg) }
      if !status.ffprobe.ok { missing.append(PinnedRuntimeCatalog.ffprobe) }
      targets = missing.isEmpty ? PinnedRuntimeCatalog.all : missing
    } else {
      targets = PinnedRuntimeCatalog.all
    }

    installGeneration &+= 1
    let gen = installGeneration
    isInstalling = true
    overallProgress = 0.01
    lastError = nil
    statusText = "正在准备下载运行组件…"

    let targetBinDir = RuntimePaths.managedBinDirectory()
    let dataDir = fetchyDataDirectory()
    let resources = Bundle.main.resourceURL

    installTask = Task { [weak self] in
      do {
        try await Self.performBatchInstall(
          artifacts: targets,
          destinationBinDir: targetBinDir
        ) { fraction, message in
          Task { @MainActor [weak self] in
            guard let self, self.isInstalling, self.installGeneration == gen else { return }
            self.overallProgress = min(0.99, max(0.01, fraction))
            self.statusText = message
          }
        }

        await Task.detached(priority: .utility) {
          NodeRuntimeResolver.shared.invalidate()
          ToolProbeCache.shared.clear()
          _ = Self.repairStaleRuntimeJsonIfNeeded(resources: resources, dataDir: dataDir)
        }.value
        await NativeSocketClient.shared.restartIdleDaemonForRuntimeUpdate()
        guard let self, self.installGeneration == gen else { return }
        self.overallProgress = 1.0
        self.statusText = "全部组件已就绪"
        self.isInstalling = false
        await onCompleted?()
      } catch is CancellationError {
        guard let self, self.installGeneration == gen else { return }
        self.isInstalling = false
        self.statusText = ""
      } catch {
        guard let self, self.installGeneration == gen else { return }
        self.isInstalling = false
        self.statusText = ""
        self.lastError = error.localizedDescription
      }
    }
  }

  nonisolated private static func performBatchInstall(
    artifacts: [PinnedRuntimeArtifact],
    destinationBinDir: String,
    onProgress: @escaping @Sendable (Double, String) -> Void
  ) async throws {
    let fm = FileManager.default
    try fm.createDirectory(
      atPath: destinationBinDir,
      withIntermediateDirectories: true,
      attributes: [.posixPermissions: 0o755])

    let stagingRoot = fm.temporaryDirectory.appendingPathComponent(
      "fetchy-runtime-install-\(UUID().uuidString)", isDirectory: true)
    try fm.createDirectory(at: stagingRoot, withIntermediateDirectories: true)
    defer { try? fm.removeItem(at: stagingRoot) }

    let count = Double(max(1, artifacts.count))
    for (index, artifact) in artifacts.enumerated() {
      try Task.checkCancellation()
      let baseSlice = Double(index) / count
      let sliceWidth = 1.0 / count

      onProgress(baseSlice + 0.02 * sliceWidth, "正在下载 \(artifact.displayName)…")

      let downloadedFile = try await downloadWithRetry(
        url: artifact.url,
        displayName: artifact.displayName,
        maxAttempts: 3
      ) { written, expected in
        if expected > 0 {
          let ratio = min(1.0, max(0.0, Double(written) / Double(expected)))
          let pct = Int((ratio * 100).rounded())
          onProgress(
            baseSlice + (ratio * 0.78) * sliceWidth,
            "正在下载 \(artifact.displayName)（\(pct)%）…"
          )
        } else {
          let mb = String(format: "%.1f MB", Double(written) / (1024 * 1024))
          onProgress(
            baseSlice + 0.4 * sliceWidth,
            "正在下载 \(artifact.displayName)（\(mb)）…"
          )
        }
      }
      defer { try? fm.removeItem(at: downloadedFile) }

      try Task.checkCancellation()
      onProgress(baseSlice + 0.82 * sliceWidth, "正在校验 \(artifact.displayName) SHA-256…")
      let actualSHA = try RuntimeVerifier.sha256Hex(of: downloadedFile)
      guard actualSHA.caseInsensitiveCompare(artifact.sha256) == .orderedSame else {
        throw FetchyFailure(
          text: "\(artifact.displayName) SHA-256 校验失败，已中止安装。",
          code: "checksum_mismatch")
      }

      try Task.checkCancellation()
      onProgress(baseSlice + 0.88 * sliceWidth, "正在部署 \(artifact.displayName)…")

      let itemStage = stagingRoot.appendingPathComponent(artifact.id, isDirectory: true)
      try fm.createDirectory(at: itemStage, withIntermediateDirectories: true)
      let stagedBinary = itemStage.appendingPathComponent(artifact.binaryName)

      switch artifact.archiveKind {
      case .rawBinary:
        try fm.moveItem(at: downloadedFile, to: stagedBinary)

      case .gzip(let expectedBinarySHA256):
        let gzTarget = itemStage.appendingPathComponent(artifact.binaryName + ".gz")
        try fm.moveItem(at: downloadedFile, to: gzTarget)
        let gunzip = RuntimeVerifier.runCommand(
          executable: "/usr/bin/gunzip",
          arguments: ["-f", gzTarget.path],
          timeoutSeconds: 30)
        guard gunzip.code == 0, fm.fileExists(atPath: stagedBinary.path) else {
          throw FetchyFailure(text: "解压 \(artifact.displayName) 失败。", code: "extract_failed")
        }
        let binarySHA = try RuntimeVerifier.sha256Hex(of: stagedBinary)
        guard binarySHA.caseInsensitiveCompare(expectedBinarySHA256) == .orderedSame else {
          throw FetchyFailure(
            text: "\(artifact.displayName) 解压后完整性校验失败。", code: "checksum_mismatch")
        }

      case .tarGz(let memberPath):
        let tar = RuntimeVerifier.runCommand(
          executable: "/usr/bin/tar",
          arguments: ["-xzf", downloadedFile.path, "-C", itemStage.path, memberPath],
          timeoutSeconds: 45)
        let extractedMember = itemStage.appendingPathComponent(memberPath)
        guard tar.code == 0, fm.fileExists(atPath: extractedMember.path) else {
          throw FetchyFailure(text: "解压 \(artifact.displayName) 失败。", code: "extract_failed")
        }
        try fm.moveItem(at: extractedMember, to: stagedBinary)
      }

      try fm.setAttributes([.posixPermissions: 0o755], ofItemAtPath: stagedBinary.path)
      _ = RuntimeVerifier.runCommand(
        executable: "/usr/bin/xattr",
        arguments: ["-d", "com.apple.quarantine", stagedBinary.path],
        timeoutSeconds: 5)
      let sign = RuntimeVerifier.runCommand(
        executable: "/usr/bin/codesign",
        arguments: ["--force", "--sign", "-", stagedBinary.path],
        timeoutSeconds: 20)
      guard sign.code == 0 else {
        throw FetchyFailure(
          text: "\(artifact.displayName) 本地签名校验失败：\(sign.stderr)", code: "codesign_failed")
      }

      onProgress(baseSlice + 0.95 * sliceWidth, "正在验证 \(artifact.displayName)…")
      let check = RuntimeVerifier.runCommand(
        executable: stagedBinary.path,
        arguments: artifact.versionArgs,
        timeoutSeconds: 30)
      guard check.code == 0 else {
        throw FetchyFailure(
          text: "\(artifact.displayName) 无法在当前 Mac 上启动。", code: "verify_failed")
      }

      let finalURL = URL(fileURLWithPath: destinationBinDir).appendingPathComponent(
        artifact.binaryName)
      if fm.fileExists(atPath: finalURL.path) {
        _ = try fm.replaceItemAt(finalURL, withItemAt: stagedBinary)
      } else {
        try fm.moveItem(at: stagedBinary, to: finalURL)
      }
      try? fm.setAttributes([.posixPermissions: 0o755], ofItemAtPath: finalURL.path)
    }
  }

  nonisolated private static func downloadWithRetry(
    url: URL,
    displayName: String,
    maxAttempts: Int,
    onProgress: @escaping @Sendable (Int64, Int64) -> Void
  ) async throws -> URL {
    var lastError: Error?
    for attempt in 1...max(1, maxAttempts) {
      try Task.checkCancellation()
      do {
        return try await downloadOnce(url: url, onProgress: onProgress)
      } catch {
        if Task.isCancelled || error is CancellationError { throw CancellationError() }
        lastError = error
        if attempt < maxAttempts {
          try await Task.sleep(nanoseconds: UInt64(attempt) * 1_000_000_000)
        }
      }
    }
    let reason = lastError?.localizedDescription ?? "网络连接异常"
    throw FetchyFailure(
      text: "下载 \(displayName) 失败（\(reason)），请检查网络后点击重试。",
      code: "network_error")
  }

  nonisolated private static func downloadOnce(
    url: URL,
    onProgress: @escaping @Sendable (Int64, Int64) -> Void
  ) async throws -> URL {
    let config = URLSessionConfiguration.ephemeral
    config.timeoutIntervalForRequest = 30
    config.timeoutIntervalForResource = 600
    var request = URLRequest(url: url)
    request.setValue("Fetchy-Desktop/1.0", forHTTPHeaderField: "User-Agent")

    let sessionBox = LockBox<URLSession?>(nil)
    return try await withTaskCancellationHandler {
      try await withCheckedThrowingContinuation { continuation in
        let delegate = FileDownloadDelegate(continuation: continuation, onProgress: onProgress)
        let session = URLSession(configuration: config, delegate: delegate, delegateQueue: nil)
        sessionBox.set(session)
        let task = session.downloadTask(with: request)
        task.resume()
        session.finishTasksAndInvalidate()
      }
    } onCancel: {
      sessionBox.get()?.invalidateAndCancel()
    }
  }

  // MARK: - 1-Click CLI Symlink & Chrome / Ego Lite Extension Registration

  func refreshIntegrationStatus() async {
    let resources = Bundle.main.resourceURL
    let dataDir = fetchyDataDirectory()
    let snapshot = await Task.detached(priority: .utility) {
      (
        Self.inspectCLIStatus(resources: resources),
        Self.inspectExtensionStatus(dataDir: dataDir)
      )
    }.value
    cliStatus = snapshot.0
    extensionStatus = snapshot.1
  }

  func installCLISymlink() async {
    guard !busyIntegration else { return }
    busyIntegration = true
    defer { busyIntegration = false }

    guard let res = Bundle.main.resourceURL else {
      integrationFeedback = "找不到应用资源目录，请重新安装 Fetchy。"
      return
    }
    let targetScript = res.appendingPathComponent("app/bin/fetchy.mjs").path
    let fm = FileManager.default
    guard fm.fileExists(atPath: targetScript) else {
      integrationFeedback = "当前应用包内未找到 bin/fetchy.mjs。"
      return
    }

    let quote: (String) -> String = { "'" + $0.replacingOccurrences(of: "'", with: "'\\''") + "'" }
    let shimContent = """
      #!/bin/sh
      # Fetchy CLI launcher
      RES=\(quote(res.path))
      SCRIPT="$RES/app/bin/fetchy.mjs"
      if [ -x "$RES/bin/node" ]; then
        exec "$RES/bin/node" --no-warnings=ExperimentalWarning "$SCRIPT" "$@"
      fi
      MANAGED="${FETCHY_DATA_DIR:-$HOME/Library/Application Support/Fetchy}/runtime/bin/node"
      if [ -x "$MANAGED" ]; then
        exec "$MANAGED" --no-warnings=ExperimentalWarning "$SCRIPT" "$@"
      fi
      exec node "$SCRIPT" "$@"

      """

    do {
      if !fm.isExecutableFile(atPath: targetScript) {
        try fm.setAttributes([.posixPermissions: 0o755], ofItemAtPath: targetScript)
      }
      let localBinDir = fm.homeDirectoryForCurrentUser.appendingPathComponent(".local/bin")
      try fm.createDirectory(
        at: localBinDir, withIntermediateDirectories: true,
        attributes: [.posixPermissions: 0o755])
      let linkURL = localBinDir.appendingPathComponent("fetchy")
      let tempURL = localBinDir.appendingPathComponent(".fetchy-shim-\(UUID().uuidString)")
      guard let data = shimContent.data(using: .utf8) else {
        throw FetchyFailure(text: "无法编码命令行启动脚本。", code: "encode_failed")
      }
      try data.write(to: tempURL)
      try fm.setAttributes([.posixPermissions: 0o755], ofItemAtPath: tempURL.path)
      try? fm.removeItem(at: linkURL)
      try fm.moveItem(at: tempURL, to: linkURL)

      await refreshIntegrationStatus()
      showPathHint = !cliStatus.inLoginPath
      integrationFeedback =
        cliStatus.inLoginPath
        ? "已安装命令行工具：~/.local/bin/fetchy，可在终端直接运行 fetchy。"
        : "已创建 ~/.local/bin/fetchy，将 ~/.local/bin 加入 PATH 后即可直接运行 fetchy。"
    } catch {
      integrationFeedback = "安装命令行工具失败：\(error.localizedDescription)"
    }
  }

  func connectBrowserExtension(browser: String) async {
    guard !busyIntegration else { return }
    busyIntegration = true
    defer { busyIntegration = false }

    guard let res = Bundle.main.resourceURL else {
      integrationFeedback = "找不到应用资源目录，请重新安装 Fetchy。"
      return
    }
    let installScript = res.appendingPathComponent("app/native/install.mjs")
    guard FileManager.default.fileExists(atPath: installScript.path) else {
      integrationFeedback = "未找到内置扩展连接脚本 native/install.mjs。"
      return
    }

    do {
      let dataDir = fetchyDataDirectory()
      let bundlePath = Bundle.main.bundleURL.path
      let output = try await Task.detached(priority: .userInitiated) {
        let runtime = try NodeRuntimeResolver.shared.resolve(resources: res)
        var env = ProcessInfo.processInfo.environment
        env["PATH"] = runtime.enrichedPath
        env["FETCHY_DATA_DIR"] = dataDir
        env["FETCHY_DESKTOP_APP"] = bundlePath
        return RuntimeVerifier.runCommand(
          executable: runtime.path,
          arguments: [installScript.path, "--browser", browser],
          environment: env,
          timeoutSeconds: 20)
      }.value

      guard output.code == 0 else {
        let errText = output.stderr.isEmpty ? output.stdout : output.stderr
        throw FetchyFailure(
          text: errText.isEmpty ? "扩展宿主注册失败。" : errText, code: "install_failed")
      }

      await refreshIntegrationStatus()
      let label: String
      switch browser {
      case "chrome": label = "Chrome"
      case "ego": label = "Ego Lite"
      default: label = "Chrome 与 Ego Lite"
      }
      integrationFeedback = "已连接 \(label) 扩展本地服务，无需任何终端命令。"
    } catch {
      integrationFeedback = error.localizedDescription
    }
  }

  nonisolated private static func inspectCLIStatus(resources: URL?) -> CLIIntegrationStatus {
    let fm = FileManager.default
    let home = fm.homeDirectoryForCurrentUser.path
    let localBin = "\(home)/.local/bin"
    let linkPath = "\(localBin)/fetchy"
    let expectedRes = resources?.path ?? ""
    let expectedTarget = resources?.appendingPathComponent("app/bin/fetchy.mjs").path ?? ""
    let inPath = isDirectoryInUserLoginPath(localBin)

    if let symDest = try? fm.destinationOfSymbolicLink(atPath: linkPath) {
      let resolvedDest: String
      if (symDest as NSString).isAbsolutePath {
        resolvedDest = symDest
      } else {
        resolvedDest = URL(fileURLWithPath: localBin).appendingPathComponent(symDest)
          .standardizedFileURL.path
      }
      let exists = fm.isExecutableFile(atPath: resolvedDest)
      let matchesBundle =
        !expectedTarget.isEmpty
        && URL(fileURLWithPath: resolvedDest).resolvingSymlinksInPath().path
          == URL(fileURLWithPath: expectedTarget).resolvingSymlinksInPath().path
      return CLIIntegrationStatus(
        installed: exists,
        pointsToCurrentBundle: exists && matchesBundle,
        symlinkPath: linkPath,
        targetPath: resolvedDest,
        inLoginPath: inPath
      )
    }

    guard fm.isExecutableFile(atPath: linkPath) else {
      return CLIIntegrationStatus(
        installed: false, pointsToCurrentBundle: false, symlinkPath: linkPath, targetPath: "",
        inLoginPath: inPath)
    }

    var matchesBundle = false
    var targetPath = linkPath
    if let data = try? Data(contentsOf: URL(fileURLWithPath: linkPath)),
      let content = String(data: data, encoding: .utf8),
      content.contains("# Fetchy CLI launcher")
    {
      if !expectedRes.isEmpty {
        let escapedRes = "'" + expectedRes.replacingOccurrences(of: "'", with: "'\\''") + "'"
        if content.contains("RES=\(escapedRes)") && fm.isExecutableFile(atPath: expectedTarget) {
          matchesBundle = true
          targetPath = expectedTarget
        }
      }
    }

    return CLIIntegrationStatus(
      installed: true,
      pointsToCurrentBundle: matchesBundle,
      symlinkPath: linkPath,
      targetPath: targetPath,
      inLoginPath: inPath
    )
  }

  nonisolated private static func isDirectoryInUserLoginPath(_ targetDir: String) -> Bool {
    let normalized = URL(fileURLWithPath: targetDir).standardizedFileURL.path
    let envPath = ProcessInfo.processInfo.environment["PATH"] ?? ""
    if envPath.split(separator: ":").contains(where: {
      URL(fileURLWithPath: String($0)).standardizedFileURL.path == normalized
    }) {
      return true
    }
    let shell = ProcessInfo.processInfo.environment["SHELL"] ?? "/bin/zsh"
    if FileManager.default.isExecutableFile(atPath: shell) {
      let res = RuntimeVerifier.runCommand(
        executable: shell,
        arguments: ["-l", "-c", "/usr/bin/printenv PATH"],
        timeoutSeconds: 1.5)
      if res.code == 0,
        res.stdout.split(separator: ":").contains(where: {
          URL(fileURLWithPath: String($0)).standardizedFileURL.path == normalized
        })
      {
        return true
      }
    }
    return false
  }

  nonisolated private static func inspectExtensionStatus(dataDir: String)
    -> ExtensionIntegrationStatus
  {
    let fm = FileManager.default
    let home = fm.homeDirectoryForCurrentUser.path
    let chromeManifest =
      "\(home)/Library/Application Support/Google/Chrome/NativeMessagingHosts/com.fetchy.video_downloader.json"
    let egoManifest =
      "\(home)/Library/Application Support/Citro Labs/ego lite/NativeMessagingHosts/com.fetchy.video_downloader.json"

    let runtimeFile = (dataDir as NSString).appendingPathComponent("runtime.json")
    var runtimeHealthy = true
    var extensionId: String?
    if fm.fileExists(atPath: runtimeFile),
      let data = try? Data(contentsOf: URL(fileURLWithPath: runtimeFile)),
      let json = try? JSONSerialization.jsonObject(with: data) as? [String: Any]
    {
      extensionId = json["extensionId"] as? String
      if let nodePath = json["nodePath"] as? String, !nodePath.isEmpty {
        runtimeHealthy = fm.isExecutableFile(atPath: nodePath)
      } else {
        runtimeHealthy = false
      }
    }

    func manifestValid(_ path: String) -> Bool {
      guard fm.fileExists(atPath: path),
        let data = try? Data(contentsOf: URL(fileURLWithPath: path)),
        let json = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
        let launcher = json["path"] as? String, !launcher.isEmpty
      else { return false }
      return fm.isExecutableFile(atPath: launcher) && runtimeHealthy
    }

    return ExtensionIntegrationStatus(
      chromeConnected: manifestValid(chromeManifest),
      egoConnected: manifestValid(egoManifest),
      runtimeHealthy: runtimeHealthy,
      extensionId: extensionId
    )
  }
}

private final class LockBox<T>: @unchecked Sendable {
  private let lock = NSLock()
  private var value: T
  init(_ value: T) { self.value = value }
  func set(_ newValue: T) {
    lock.lock()
    value = newValue
    lock.unlock()
  }
  func get() -> T {
    lock.lock()
    defer { lock.unlock() }
    return value
  }
}
