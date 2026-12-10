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
}

/// Coordinates single-flight daemon startup so concurrent UI requests spawn at most one Node bootstrap.
private actor DaemonBootstrapper {
  private var inFlight: Task<Void, Error>?

  func ensureRunning(bootstrapper: @escaping @Sendable () async throws -> Void) async throws {
    if let existing = inFlight {
      return try await existing.value
    }
    let task = Task {
      try await bootstrapper()
    }
    inFlight = task
    defer { inFlight = nil }
    try await task.value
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

  /// Sends a single JSON-RPC call directly over `bridge.sock`.
  /// If the daemon is not running yet, runs the single-flight bootstrap hook once and reconnects.
  func call(
    method: String,
    params: [String: Any] = [:],
    timeoutSeconds: TimeInterval = 30
  ) async throws -> Any {
    do {
      return try await performSingleCall(
        method: method, params: params, timeoutSeconds: timeoutSeconds)
    } catch let error as NativeSocketError where error.isConnectionError {
      let hook = stateLock.withLock { bootstrapHook }
      guard let hook else { throw error }
      try await bootstrapper.ensureRunning(bootstrapper: hook)
      return try await performSingleCall(
        method: method, params: params, timeoutSeconds: timeoutSeconds)
    }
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
