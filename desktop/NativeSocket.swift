import Darwin
import Foundation

/// Resolves Fetchy's runtime data directory (matching native/settings.mjs and FETCHY_HOME).
func fetchyDataDirectory() -> String {
  let env = ProcessInfo.processInfo.environment
  if let override = dataDirectoryOverride, !override.isEmpty { return override }
  if let dir = env["FETCHY_DATA_DIR"], !dir.isEmpty { return dir }
  if let home = env["FETCHY_HOME"], !home.isEmpty { return home }
  return FileManager.default.homeDirectoryForCurrentUser
    .appendingPathComponent("Library/Application Support/Fetchy")
    .path
}

func fetchySocketPath() -> String {
  (fetchyDataDirectory() as NSString).appendingPathComponent("bridge.sock")
}

struct NativeSocketError: LocalizedError {
  let code: String
  let message: String
  let isConnectionError: Bool

  var errorDescription: String? { message }
}

private enum SocketFraming {
  static let maxFrameBytes = 16 * 1024 * 1024

  static func openUnixSocket(path: String, timeoutSeconds: TimeInterval?) throws -> Int32 {
    let fd = Darwin.socket(AF_UNIX, SOCK_STREAM, 0)
    guard fd >= 0 else {
      throw NativeSocketError(
        code: "socket_create_failed",
        message: "无法创建本机通信套接字。",
        isConnectionError: true)
    }

    var noSigPipe: Int32 = 1
    _ = setsockopt(
      fd, SOL_SOCKET, SO_NOSIGPIPE, &noSigPipe, socklen_t(MemoryLayout<Int32>.size))

    if let timeoutSeconds {
      var tv = timeval(
        tv_sec: max(1, Int(timeoutSeconds)),
        tv_usec: Int32((timeoutSeconds.truncatingRemainder(dividingBy: 1)) * 1_000_000))
      _ = setsockopt(fd, SOL_SOCKET, SO_RCVTIMEO, &tv, socklen_t(MemoryLayout<timeval>.size))
      _ = setsockopt(fd, SOL_SOCKET, SO_SNDTIMEO, &tv, socklen_t(MemoryLayout<timeval>.size))
    }

    var addr = sockaddr_un()
    addr.sun_family = sa_family_t(AF_UNIX)
    let pathBytes = Array(path.utf8)
    let maxLen = MemoryLayout.size(ofValue: addr.sun_path)
    guard pathBytes.count < maxLen else {
      Darwin.close(fd)
      throw NativeSocketError(
        code: "socket_path_too_long",
        message: "本机套接字路径过长。",
        isConnectionError: true)
    }
    withUnsafeMutableBytes(of: &addr.sun_path) { rawBuf in
      rawBuf.initializeMemory(as: UInt8.self, repeating: 0)
      for (i, byte) in pathBytes.enumerated() {
        rawBuf[i] = byte
      }
    }
    addr.sun_len = UInt8(MemoryLayout<sockaddr_un>.size)

    let connectResult = withUnsafePointer(to: &addr) { ptr in
      ptr.withMemoryRebound(to: sockaddr.self, capacity: 1) { sockPtr in
        Darwin.connect(fd, sockPtr, socklen_t(MemoryLayout<sockaddr_un>.size))
      }
    }
    guard connectResult == 0 else {
      let err = errno
      Darwin.close(fd)
      let isMissingOrRefused = [ENOENT, ECONNREFUSED, ENOTSOCK, EACCES, EAGAIN].contains(err)
      throw NativeSocketError(
        code: "socket_connect_failed",
        message: "无法连接本机下载服务（errno \(err)）。",
        isConnectionError: isMissingOrRefused)
    }
    return fd
  }

  static func writeAll(fd: Int32, data: Data) throws {
    try data.withUnsafeBytes { rawBuffer in
      guard let base = rawBuffer.baseAddress else { return }
      var written = 0
      while written < data.count {
        let n = Darwin.write(fd, base.advanced(by: written), data.count - written)
        if n > 0 {
          written += n
        } else if n < 0 && errno == EINTR {
          continue
        } else {
          throw NativeSocketError(
            code: "socket_write_failed",
            message: "写入本机服务通信失败。",
            isConnectionError: true)
        }
      }
    }
  }

  static func readExact(fd: Int32, count: Int, shouldStop: (() -> Bool)? = nil) throws -> Data {
    var result = Data(count: count)
    var totalRead = 0
    while totalRead < count {
      if let shouldStop, shouldStop() {
        throw NativeSocketError(code: "cancelled", message: "已停止监听。", isConnectionError: false)
      }
      if shouldStop != nil {
        var pfd = pollfd(fd: fd, events: Int16(POLLIN), revents: 0)
        let pr = Darwin.poll(&pfd, 1, 350)
        if pr == 0 { continue }
        if pr < 0 {
          if errno == EINTR { continue }
          throw NativeSocketError(
            code: "socket_poll_failed", message: "监听连接已断开。", isConnectionError: true)
        }
      }
      let n: Int = result.withUnsafeMutableBytes { rawBuffer in
        guard let base = rawBuffer.baseAddress else { return -1 }
        return Darwin.read(fd, base.advanced(by: totalRead), count - totalRead)
      }
      if n > 0 {
        totalRead += n
      } else if n == 0 {
        throw NativeSocketError(
          code: "disconnected", message: "本机下载服务已断开。", isConnectionError: true)
      } else if errno == EINTR {
        continue
      } else if errno == EAGAIN || errno == EWOULDBLOCK {
        throw NativeSocketError(
          code: "timeout", message: "本机服务响应超时。", isConnectionError: false)
      } else {
        throw NativeSocketError(
          code: "socket_read_failed", message: "读取本机服务响应失败。", isConnectionError: true)
      }
    }
    return result
  }

  static func sendMessage(fd: Int32, object: [String: Any]) throws {
    let payload = try JSONSerialization.data(withJSONObject: object)
    guard payload.count > 0 && payload.count <= maxFrameBytes else {
      throw NativeSocketError(
        code: "frame_too_large", message: "消息体超出大小限制。", isConnectionError: false)
    }
    var lengthLE = UInt32(payload.count).littleEndian
    var frame = Data(capacity: 4 + payload.count)
    withUnsafeBytes(of: &lengthLE) { frame.append(contentsOf: $0) }
    frame.append(payload)
    try writeAll(fd: fd, data: frame)
  }

  static func readMessage(fd: Int32, shouldStop: (() -> Bool)? = nil) throws -> [String: Any] {
    let header = try readExact(fd: fd, count: 4, shouldStop: shouldStop)
    let size = header.withUnsafeBytes { ptr -> Int in
      Int(UInt32(littleEndian: ptr.load(as: UInt32.self)))
    }
    guard size > 0 && size <= maxFrameBytes else {
      throw NativeSocketError(
        code: "invalid_frame", message: "收到无效的本机协议帧。", isConnectionError: true)
    }
    let body = try readExact(fd: fd, count: size, shouldStop: shouldStop)
    guard let json = try JSONSerialization.jsonObject(with: body) as? [String: Any] else {
      throw NativeSocketError(
        code: "invalid_json", message: "收到无效的本机 JSON 响应。", isConnectionError: false)
    }
    return json
  }

  static func canConnect(path: String, timeoutSeconds: TimeInterval = 0.8) -> Bool {
    guard let fd = try? openUnixSocket(path: path, timeoutSeconds: timeoutSeconds) else {
      return false
    }
    Darwin.close(fd)
    return true
  }
}

/// Coordinates single-flight daemon startup & version handshake so concurrent UI requests spawn at most one Node bootstrap.
private actor DaemonBootstrapper {
  private var isBusy = false
  private var waiters: [CheckedContinuation<Void, Never>] = []
  private var verifiedCompatible = false
  private var deferredUpgradeUntil: Date?

  func invalidateCompatibility() {
    verifiedCompatible = false
    deferredUpgradeUntil = nil
  }

  func isVerifiedCompatible() -> Bool {
    verifiedCompatible
  }

  func markVerifiedCompatible() {
    verifiedCompatible = true
    deferredUpgradeUntil = nil
  }

  func isUpgradeDeferred(now: Date = Date()) -> Bool {
    if let until = deferredUpgradeUntil, until > now { return true }
    deferredUpgradeUntil = nil
    return false
  }

  func deferUpgrade(seconds: TimeInterval = 60) {
    deferredUpgradeUntil = Date().addingTimeInterval(seconds)
  }

  func runExclusive(_ operation: @escaping @Sendable () async throws -> Void) async throws {
    if isBusy {
      await withCheckedContinuation { continuation in
        waiters.append(continuation)
      }
    }
    isBusy = true
    defer {
      if !waiters.isEmpty {
        let next = waiters.removeFirst()
        next.resume()
      } else {
        isBusy = false
      }
    }
    try await operation()
  }
}

/// Direct POSIX AF_UNIX client for Fetchy's native daemon (`bridge.sock`) with push event support.
final class NativeSocketClient: @unchecked Sendable {
  static let shared = NativeSocketClient()

  private let rpcQueue = DispatchQueue(
    label: "app.fetchy.native-socket.rpc", qos: .userInitiated, attributes: .concurrent)
  private let listenerQueue = DispatchQueue(
    label: "app.fetchy.native-socket.events", qos: .utility)
  private let bootstrapper = DaemonBootstrapper()

  private let stateLock = NSLock()
  private var listenerRunning = false
  private var listenerFd: Int32 = -1
  private var eventHandler: (@MainActor @Sendable (String, [String: Any]) -> Void)?
  private var bootstrapHook: (@Sendable () async throws -> Void)?

  func configureBootstrap(_ hook: @escaping @Sendable () async throws -> Void) {
    stateLock.lock()
    bootstrapHook = hook
    stateLock.unlock()
  }

  static func canConnectSocket() -> Bool {
    SocketFraming.canConnect(path: fetchySocketPath())
  }

  /// Sends a single JSON-RPC call directly over `bridge.sock`.
  /// Automatically verifies running daemon version/path compatibility once and bootstraps if needed.
  func call(
    method: String,
    params: [String: Any] = [:],
    timeoutSeconds: TimeInterval = 30
  ) async throws -> Any {
    if !(await bootstrapper.isVerifiedCompatible()) {
      try? await ensureCompatibleDaemon()
    }
    do {
      return try await performSingleCall(
        method: method, params: params, timeoutSeconds: timeoutSeconds)
    } catch let error as NativeSocketError where error.isConnectionError {
      let hook = stateLock.withLock { bootstrapHook }
      guard let hook else { throw error }
      try await bootstrapper.runExclusive {
        _ = RuntimeManager.repairStaleRuntimeJsonIfNeeded()
        if !SocketFraming.canConnect(path: fetchySocketPath()) {
          try await hook()
        }
      }
      await bootstrapper.markVerifiedCompatible()
      return try await performSingleCall(
        method: method, params: params, timeoutSeconds: timeoutSeconds)
    }
  }

  /// Repairs stale `runtime.json` and auto-upgrades an older or relocated idle daemon on startup/connect.
  func ensureCompatibleDaemon() async throws {
    let hook = stateLock.withLock { bootstrapHook }
    try await bootstrapper.runExclusive { [weak self] in
      guard let self else { return }
      if await self.bootstrapper.isVerifiedCompatible() { return }
      _ = RuntimeManager.repairStaleRuntimeJsonIfNeeded()

      let sockPath = fetchySocketPath()
      guard SocketFraming.canConnect(path: sockPath) else {
        if let hook {
          try await hook()
          await self.bootstrapper.markVerifiedCompatible()
        }
        return
      }

      let bundleVersion =
        (Bundle.main.infoDictionary?["CFBundleShortVersionString"] as? String)?
        .trimmingCharacters(in: .whitespacesAndNewlines)
      let expectedScript = Bundle.main.resourceURL?
        .appendingPathComponent("app/native/daemon.mjs")
        .resolvingSymlinksInPath().path

      do {
        if let status = try await self.performSingleCall(
          method: "status", params: [:], timeoutSeconds: 2.5) as? [String: Any]
        {
          let daemonVersion = (status["version"] as? String)?
            .trimmingCharacters(in: .whitespacesAndNewlines)
          let daemonScript = (status["scriptPath"] as? String).map {
            URL(fileURLWithPath: $0).resolvingSymlinksInPath().path
          }
          let activeTasks = (status["activeTasks"] as? NSNumber)?.intValue ?? 0
          let daemonPid = (status["pid"] as? NSNumber)?.int32Value

          let versionMismatch =
            if let bundleVersion, !bundleVersion.isEmpty {
              daemonVersion != bundleVersion
            } else {
              false
            }
          let scriptMismatch =
            if let expectedScript, let daemonScript, !daemonScript.isEmpty {
              daemonScript != expectedScript
            } else {
              false
            }

          if versionMismatch || (scriptMismatch && activeTasks == 0) {
            if await self.bootstrapper.isUpgradeDeferred() {
              return
            }
            let shutDown = await self.requestGracefulShutdownAndWait(
              socketPath: sockPath, pid: daemonPid, allowLegacyTerm: false)
            if shutDown {
              if let hook { try await hook() }
              await self.bootstrapper.markVerifiedCompatible()
            } else {
              await self.bootstrapper.deferUpgrade(seconds: 60)
            }
            return
          }
          await self.bootstrapper.markVerifiedCompatible()
          return
        }
      } catch let failure as FetchyFailure where failure.code == "invalid_request" {
        // Running daemon predates `status` RPC: check `hello` + `daemon.lock` and upgrade if idle & mismatched.
        let upgraded = await self.upgradeLegacyDaemonIfNeeded(
          socketPath: sockPath, bundleVersion: bundleVersion, expectedScript: expectedScript,
          hook: hook)
        if upgraded {
          await self.bootstrapper.markVerifiedCompatible()
        }
        return
      } catch {
        return
      }
    }
  }

  /// Restarts an idle daemon after `RuntimeManager` installs or repairs runtime binaries so new PATH takes effect immediately.
  func restartIdleDaemonForRuntimeUpdate() async {
    await bootstrapper.invalidateCompatibility()
    let hook = stateLock.withLock { bootstrapHook }
    try? await bootstrapper.runExclusive { [weak self] in
      guard let self else { return }
      let sockPath = fetchySocketPath()
      if SocketFraming.canConnect(path: sockPath) {
        let legacyBusy = await self.isLegacyDaemonBusy()
        let shutDown = await self.requestGracefulShutdownAndWait(
          socketPath: sockPath, pid: Self.readLockedDaemonPid()?.pid, allowLegacyTerm: !legacyBusy)
        if shutDown, let hook {
          try? await hook()
        }
      }
    }
  }

  private func isLegacyDaemonBusy(helloPayload: [String: Any]? = nil) async -> Bool {
    let hello: [String: Any]?
    if let helloPayload {
      hello = helloPayload
    } else {
      hello = try? await performSingleCall(method: "hello", params: [:], timeoutSeconds: 2.5)
        as? [String: Any]
    }
    if let state = hello?["state"] as? [String: Any] {
      let taskStatus = (state["task"] as? [String: Any])?["status"] as? String ?? ""
      if ["running", "cancelling"].contains(taskStatus) { return true }
    }
    if let dl = try? await performSingleCall(
      method: "libraryDownloads", params: [:], timeoutSeconds: 2.5) as? [String: Any],
      let active = dl["active"] as? [[String: Any]],
      active.contains(where: { ($0["status"] as? String) == "running" })
    {
      return true
    }
    return false
  }

  private func upgradeLegacyDaemonIfNeeded(
    socketPath: String,
    bundleVersion: String?,
    expectedScript: String?,
    hook: (@Sendable () async throws -> Void)?
  ) async -> Bool {
    guard
      let hello = try? await performSingleCall(
        method: "hello", params: [:], timeoutSeconds: 2.5) as? [String: Any]
    else { return false }

    let helloVersion = (hello["version"] as? String)?
      .trimmingCharacters(in: .whitespacesAndNewlines)
    let lockInfo = Self.readLockedDaemonPid()

    let versionMismatch =
      if let bundleVersion, !bundleVersion.isEmpty {
        helloVersion != bundleVersion
      } else {
        false
      }
    let scriptMismatch: Bool
    if let expectedScript, let cmd = lockInfo?.command, cmd.contains("daemon.mjs") {
      scriptMismatch = !cmd.contains(expectedScript)
    } else {
      scriptMismatch = false
    }

    guard versionMismatch || scriptMismatch else {
      return true
    }

    // Check active tasks before terminating a legacy daemon without `shutdown` RPC.
    if await isLegacyDaemonBusy(helloPayload: hello) {
      return false
    }

    let shutDown = await requestGracefulShutdownAndWait(
      socketPath: socketPath, pid: lockInfo?.pid, allowLegacyTerm: true)
    if shutDown, let hook {
      try? await hook()
      return true
    }
    return false
  }

  private func requestGracefulShutdownAndWait(
    socketPath: String,
    pid: Int32?,
    allowLegacyTerm: Bool
  ) async -> Bool {
    do {
      _ = try await performSingleCall(method: "shutdown", params: [:], timeoutSeconds: 2.0)
    } catch let failure as FetchyFailure {
      if failure.code == "busy" { return false }
      if failure.code == "invalid_request" {
        guard allowLegacyTerm, let pid, pid > 1 else { return false }
        Darwin.kill(pid, SIGTERM)
      }
    } catch let sockErr as NativeSocketError where sockErr.isConnectionError {
      // Daemon closed connection immediately during shutdown — expected.
    } catch {
      return false
    }

    // Wait up to 2.0s for the old daemon to exit cleanly and release bridge.sock.
    for _ in 0..<25 {
      let sockAlive = SocketFraming.canConnect(path: socketPath, timeoutSeconds: 0.25)
      let pidAlive: Bool
      if let pid, pid > 1 {
        pidAlive = (Darwin.kill(pid, 0) == 0)
      } else {
        pidAlive = false
      }
      if !sockAlive && !pidAlive { return true }
      try? await Task.sleep(nanoseconds: 80_000_000)
    }
    return !SocketFraming.canConnect(path: socketPath, timeoutSeconds: 0.25)
  }

  private static func readLockedDaemonPid() -> (pid: Int32, command: String)? {
    let lockDir = (fetchyDataDirectory() as NSString).appendingPathComponent("daemon.lock")
    let pidFile = (lockDir as NSString).appendingPathComponent("pid")
    let ownerFile = (lockDir as NSString).appendingPathComponent("owner.json")
    guard let rawPid = try? String(contentsOfFile: pidFile, encoding: .utf8),
      let parsed = Int32(rawPid.trimmingCharacters(in: .whitespacesAndNewlines)),
      parsed > 1
    else { return nil }
    var command = ""
    if let data = try? Data(contentsOf: URL(fileURLWithPath: ownerFile)),
      let json = try? JSONSerialization.jsonObject(with: data) as? [String: Any]
    {
      if let scriptPath = json["scriptPath"] as? String, !scriptPath.isEmpty {
        command = scriptPath
      } else if let ident = json["identity"] as? [String: Any],
        let cmd = ident["command"] as? String
      {
        command = cmd
      }
    }
    guard command.isEmpty || command.contains("daemon.mjs") else { return nil }
    return (parsed, command)
  }

  private func performSingleCall(
    method: String,
    params: [String: Any],
    timeoutSeconds: TimeInterval
  ) async throws -> Any {
    let socketPath = fetchySocketPath()
    let requestId = UUID().uuidString
    // Capture params serialized to Data so crossing the DispatchQueue boundary is strictly Sendable.
    let requestObject: [String: Any] = ["id": requestId, "method": method, "params": params]
    let requestData = try JSONSerialization.data(withJSONObject: requestObject)

    let responseData: Data = try await withCheckedThrowingContinuation { continuation in
      rpcQueue.async {
        var fd: Int32 = -1
        var requestSent = false
        do {
          fd = try SocketFraming.openUnixSocket(path: socketPath, timeoutSeconds: timeoutSeconds)
          defer { Darwin.close(fd) }

          var lengthLE = UInt32(requestData.count).littleEndian
          var frame = Data(capacity: 4 + requestData.count)
          withUnsafeBytes(of: &lengthLE) { frame.append(contentsOf: $0) }
          frame.append(requestData)
          try SocketFraming.writeAll(fd: fd, data: frame)
          requestSent = true

          let deadline = Date().addingTimeInterval(timeoutSeconds)
          while Date() < deadline {
            let msg = try SocketFraming.readMessage(fd: fd)
            if msg["event"] != nil {
              // Ignore unsolicited state frames on one-shot RPC connections;
              // live push updates are dispatched solely by the persistent event listener.
              continue
            }
            guard msg["id"] as? String == requestId else { continue }
            let encoded = try JSONSerialization.data(withJSONObject: msg)
            continuation.resume(returning: encoded)
            return
          }
          throw NativeSocketError(
            code: "timeout", message: "本机服务未及时响应。", isConnectionError: false)
        } catch let err as NativeSocketError where requestSent && err.isConnectionError {
          continuation.resume(
            throwing: NativeSocketError(
              code: err.code, message: err.message, isConnectionError: false))
        } catch {
          continuation.resume(throwing: error)
        }
      }
    }

    guard let msg = try JSONSerialization.jsonObject(with: responseData) as? [String: Any] else {
      throw FetchyFailure(text: "本机服务返回了无法解析的数据。", code: "invalid_json")
    }
    if msg["ok"] as? Bool == true {
      return msg["result"] ?? [String: Any]()
    }
    let errObj = msg["error"] as? [String: Any]
    let code = errObj?["code"] as? String ?? "engine_error"
    let message = errObj?["message"] as? String ?? "本机操作失败。"
    throw FetchyFailure(text: message, code: code)
  }

  /// Starts a persistent background listener on `bridge.sock` for push events (`libraryState`, `state`).
  func startEventListener(
    onEvent: @escaping @MainActor @Sendable (String, [String: Any]) -> Void
  ) {
    stateLock.lock()
    eventHandler = onEvent
    if listenerRunning {
      stateLock.unlock()
      return
    }
    listenerRunning = true
    stateLock.unlock()

    listenerQueue.async { [weak self] in
      self?.runListenerLoop()
    }
  }

  func stopEventListener() {
    stateLock.lock()
    listenerRunning = false
    let fd = listenerFd
    stateLock.unlock()
    if fd >= 0 {
      // Only shutdown here so the listener loop wakes and performs the sole Darwin.close(fd).
      Darwin.shutdown(fd, SHUT_RDWR)
    }
  }

  private func isListenerActive() -> Bool {
    stateLock.lock()
    let active = listenerRunning
    stateLock.unlock()
    return active
  }

  private func runListenerLoop() {
    var backoffMs: UInt64 = 500
    while isListenerActive() {
      let path = fetchySocketPath()
      do {
        let fd = try SocketFraming.openUnixSocket(path: path, timeoutSeconds: nil)
        stateLock.lock()
        listenerFd = fd
        stateLock.unlock()
        backoffMs = 500

        defer {
          stateLock.lock()
          if listenerFd == fd { listenerFd = -1 }
          stateLock.unlock()
          Darwin.close(fd)
        }

        var receivedInitialState = false
        while isListenerActive() {
          let message = try SocketFraming.readMessage(fd: fd) { [weak self] in
            !(self?.isListenerActive() ?? false)
          }
          if let event = message["event"] as? String {
            if event == "state" {
              let stateObj = message["state"] as? [String: Any]
              if stateObj?["libraryState"] == nil && !receivedInitialState {
                receivedInitialState = true
                continue
              }
            }
            dispatchEvent(event, payload: message)
          }
        }
      } catch {
        if !isListenerActive() { break }
        usleep(useconds_t(backoffMs * 1000))
        backoffMs = min(backoffMs * 2, 5000)
      }
    }
  }

  private func dispatchEvent(_ event: String, payload: [String: Any]) {
    stateLock.lock()
    let handler = eventHandler
    stateLock.unlock()
    guard let handler,
      let data = try? JSONSerialization.data(withJSONObject: payload)
    else { return }
    Task { @MainActor in
      if let decoded = try? JSONSerialization.jsonObject(with: data) as? [String: Any] {
        handler(event, decoded)
      }
    }
  }
}
