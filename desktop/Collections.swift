import AppKit
import Combine
import ImageIO
import SwiftUI
import WebKit

// MARK: - Data Models

private let collectionsRelativeDateFormatter: RelativeDateTimeFormatter = {
  let formatter = RelativeDateTimeFormatter()
  formatter.locale = Locale(identifier: "zh_CN")
  formatter.unitsStyle = .short
  return formatter
}()

private func parseCollectionDate(_ value: Any?) -> Date? {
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
    let rfc = DateFormatter()
    rfc.locale = Locale(identifier: "en_US_POSIX")
    rfc.dateFormat = "EEE MMM dd HH:mm:ss Z yyyy"
    if let d = rfc.date(from: str) { return d }
  }
  return nil
}

struct CollectionFolder: Identifiable, Equatable, Hashable {
  let key: String
  let platform: String
  let folderId: String
  let name: String
  let url: String?
  let total: Int?
  let itemCount: Int
  let anchorId: String?
  let backfillCursor: String?
  let backfillComplete: Bool
  let lastSyncedAt: Date?

  var id: String { key }

  var canBackfill: Bool {
    guard let cursor = backfillCursor, !cursor.isEmpty else { return false }
    return !backfillComplete
  }

  init?(_ row: [String: Any]) {
    guard let key = row["key"] as? String, !key.isEmpty else { return nil }
    self.key = key
    self.platform = row["platform"] as? String ?? ""
    self.folderId = row["folderId"] as? String ?? ""
    let rawName = (row["name"] as? String ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
    self.name = rawName.isEmpty ? "默认收藏夹" : rawName
    self.url = (row["url"] as? String).flatMap { $0.isEmpty ? nil : $0 }
    self.total = (row["total"] as? NSNumber)?.intValue
    self.itemCount = (row["itemCount"] as? NSNumber)?.intValue ?? 0
    self.anchorId = (row["anchorId"] as? String).flatMap { $0.isEmpty ? nil : $0 }
    self.backfillCursor = (row["backfillCursor"] as? String).flatMap { $0.isEmpty ? nil : $0 }
    self.backfillComplete = (row["backfillComplete"] as? Bool) ?? false
    self.lastSyncedAt = parseCollectionDate(row["lastSyncedAt"])
  }
}

struct CollectionPlatformGroup: Identifiable, Equatable {
  let platform: String
  let label: String
  let status: String
  let reason: String?
  let message: String
  let lastSyncAt: Date?
  let lastSuccessAt: Date?
  let cooldownUntil: Date?
  let inCooldown: Bool
  let circuitBroken: Bool
  let totalItems: Int
  let folders: [CollectionFolder]

  var id: String { platform }

  var needsAttention: Bool {
    circuitBroken || status == "needs_auth" || status == "cooldown"
  }

  var isNeedsAuth: Bool {
    status == "needs_auth"
      || [
        "login_required", "login_expired", "auth_required", "verification_required", "forbidden",
      ].contains(reason ?? "")
  }

  var bannerTitle: String {
    if !message.isEmpty {
      return "\(label)：\(message)"
    }
    switch reason ?? status {
    case "verification_required":
      return "\(label) 需要完成安全验证，已暂停同步"
    case "login_required", "login_expired", "auth_required", "needs_auth", "forbidden":
      return "\(label) 登录态需验证，请前往内置浏览器确认"
    case "rate_limited", "cooldown":
      return "\(label) 触发访问冷却，已自动暂停同步"
    case "empty_anomaly":
      return "\(label) 检测到异常空列表，已熔断保护本地收藏"
    default:
      return "\(label) 同步状态异常，请在浏览器确认后重试"
    }
  }

  init?(_ row: [String: Any]) {
    guard let platform = row["platform"] as? String, !platform.isEmpty else { return nil }
    self.platform = platform
    self.label = (row["label"] as? String).flatMap { $0.isEmpty ? nil : $0 } ?? platformName(platform)
    self.status = row["status"] as? String ?? "idle"
    self.reason = (row["reason"] as? String).flatMap { $0.isEmpty ? nil : $0 }
    self.message = row["message"] as? String ?? ""
    self.lastSyncAt = parseCollectionDate(row["lastSyncAt"])
    self.lastSuccessAt = parseCollectionDate(row["lastSuccessAt"])
    self.cooldownUntil = parseCollectionDate(row["cooldownUntil"])
    self.inCooldown = (row["inCooldown"] as? Bool) ?? false
    self.circuitBroken = (row["circuitBroken"] as? Bool) ?? false
    self.totalItems = (row["totalItems"] as? NSNumber)?.intValue ?? 0
    self.folders = (row["folders"] as? [[String: Any]] ?? []).compactMap(CollectionFolder.init)
  }

  static func placeholder(platform: String) -> CollectionPlatformGroup {
    CollectionPlatformGroup(
      platform: platform,
      label: platformName(platform),
      status: "idle",
      reason: nil,
      message: "",
      lastSyncAt: nil,
      lastSuccessAt: nil,
      cooldownUntil: nil,
      inCooldown: false,
      circuitBroken: false,
      totalItems: 0,
      folders: [])
  }

  private init(
    platform: String,
    label: String,
    status: String,
    reason: String?,
    message: String,
    lastSyncAt: Date?,
    lastSuccessAt: Date?,
    cooldownUntil: Date?,
    inCooldown: Bool,
    circuitBroken: Bool,
    totalItems: Int,
    folders: [CollectionFolder]
  ) {
    self.platform = platform
    self.label = label
    self.status = status
    self.reason = reason
    self.message = message
    self.lastSyncAt = lastSyncAt
    self.lastSuccessAt = lastSuccessAt
    self.cooldownUntil = cooldownUntil
    self.inCooldown = inCooldown
    self.circuitBroken = circuitBroken
    self.totalItems = totalItems
    self.folders = folders
  }
}

struct CollectionItemFolderRef: Identifiable, Equatable, Hashable {
  let key: String
  let name: String
  var id: String { key }

  init?(_ row: [String: Any]) {
    guard let key = row["key"] as? String, !key.isEmpty else { return nil }
    self.key = key
    let raw = (row["name"] as? String ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
    self.name = raw.isEmpty ? "默认收藏夹" : raw
  }
}

struct CollectionItem: Identifiable, Equatable {
  let key: String
  let platform: String
  let itemId: String
  let kind: String
  let title: String
  let author: String
  let summary: String
  let coverUrl: String?
  let coverPath: String?
  let sourceUrl: String
  let collectedAt: Date?
  let firstSeenAt: Date?
  let updatedAt: Date?
  var userNotes: String
  var userTags: [String]
  let folders: [CollectionItemFolderRef]
  let archived: Bool
  let archivedFilepath: String?
  let archivedPrimaryFile: String?
  let archivedSavedDir: String?
  let archivedFiles: [String]
  let isTextOnly: Bool

  // Optional detail fields populated by `collectionsGet`
  let archivedBody: String?
  let archivedTitle: String?
  let archivedAuthor: String?

  var id: String { key }

  var hasCover: Bool {
    guard !isTextOnly else { return false }
    if let path = coverPath, !path.isEmpty { return true }
    if let url = coverUrl, !url.isEmpty { return true }
    return false
  }

  var displayTitle: String {
    let trimmedTitle = title.trimmingCharacters(in: .whitespacesAndNewlines)
    if !trimmedTitle.isEmpty { return trimmedTitle }
    if let archTitle = archivedTitle?.trimmingCharacters(in: .whitespacesAndNewlines),
      !archTitle.isEmpty
    {
      return archTitle
    }
    let firstLine = summary
      .components(separatedBy: .newlines)
      .map { $0.trimmingCharacters(in: .whitespaces) }
      .first(where: { !$0.isEmpty })
    return firstLine ?? key
  }

  var displayAuthor: String {
    let primary = author.trimmingCharacters(in: .whitespacesAndNewlines)
    if !primary.isEmpty { return primary }
    return archivedAuthor?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
  }

  var displayBodyText: String {
    if let body = archivedBody?.trimmingCharacters(in: .whitespacesAndNewlines), !body.isEmpty {
      return body
    }
    let sum = summary.trimmingCharacters(in: .whitespacesAndNewlines)
    if !sum.isEmpty { return sum }
    return displayTitle
  }

  var kindLabel: String {
    switch kind {
    case "video": return "视频"
    case "article": return "长文"
    case "audio": return "音频"
    case "text": return "文字"
    default: return isTextOnly ? "文字" : "图文"
    }
  }

  var referenceDate: Date? {
    collectedAt ?? firstSeenAt ?? updatedAt
  }

  var relativeDateText: String {
    guard let date = referenceDate else { return "" }
    return collectionsRelativeDateFormatter.localizedString(for: date, relativeTo: Date())
  }

  var metaLine: String {
    [platformName(platform), displayAuthor, relativeDateText]
      .filter { !$0.isEmpty }
      .joined(separator: " · ")
  }

  var quickLookURLs: [URL] {
    var urls: [URL] = []
    var seen = Set<String>()
    func addIfExists(_ path: String?) {
      guard let path, !path.isEmpty, FileManager.default.fileExists(atPath: path) else { return }
      if seen.insert(path).inserted {
        urls.append(URL(fileURLWithPath: path))
      }
    }
    for f in archivedFiles { addIfExists(f) }
    addIfExists(archivedPrimaryFile)
    addIfExists(archivedFilepath)
    return urls
  }

  var revealURLs: [URL] {
    if let dir = archivedSavedDir, !dir.isEmpty, FileManager.default.fileExists(atPath: dir) {
      return [URL(fileURLWithPath: dir, isDirectory: true)]
    }
    if let primary = archivedPrimaryFile, !primary.isEmpty,
      FileManager.default.fileExists(atPath: primary)
    {
      return [URL(fileURLWithPath: primary)]
    }
    return quickLookURLs
  }

  init?(_ row: [String: Any]) {
    guard let key = row["key"] as? String, !key.isEmpty else { return nil }
    self.key = key
    self.platform = row["platform"] as? String ?? ""
    self.itemId = row["itemId"] as? String ?? ""
    self.kind = row["kind"] as? String ?? "post"
    self.title = row["title"] as? String ?? ""
    self.author = (row["author"] as? String ?? "")
      .replacingOccurrences(of: "\\s+", with: " ", options: .regularExpression)
      .trimmingCharacters(in: .whitespaces)
    self.summary = row["summary"] as? String ?? ""
    self.coverUrl = (row["coverUrl"] as? String).flatMap { $0.isEmpty ? nil : $0 }
    self.coverPath = (row["coverPath"] as? String).flatMap { $0.isEmpty ? nil : $0 }
    self.sourceUrl = row["sourceUrl"] as? String ?? ""
    self.collectedAt = parseCollectionDate(row["collectedAt"])
    self.firstSeenAt = parseCollectionDate(row["firstSeenAt"])
    self.updatedAt = parseCollectionDate(row["updatedAt"])
    self.userNotes = row["userNotes"] as? String ?? ""
    self.userTags = (row["userTags"] as? [String] ?? [])
      .map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }
      .filter { !$0.isEmpty }
    self.folders = (row["folders"] as? [[String: Any]] ?? [])
      .compactMap(CollectionItemFolderRef.init)
    self.archived = (row["archived"] as? Bool) ?? false
    self.archivedFilepath = (row["archivedFilepath"] as? String).flatMap { $0.isEmpty ? nil : $0 }
    self.archivedPrimaryFile = (row["archivedPrimaryFile"] as? String).flatMap {
      $0.isEmpty ? nil : $0
    }
    self.archivedSavedDir = (row["archivedSavedDir"] as? String).flatMap { $0.isEmpty ? nil : $0 }
    self.archivedFiles = row["archivedFiles"] as? [String] ?? []
    let explicitTextOnly = row["isTextOnly"] as? Bool
    let noCover = (self.coverUrl == nil) && (self.coverPath == nil)
    self.isTextOnly = explicitTextOnly ?? (noCover && (self.kind == "text" || self.kind == "post"))
    self.archivedBody = (row["archivedBody"] as? String).flatMap { $0.isEmpty ? nil : $0 }
    self.archivedTitle = (row["archivedTitle"] as? String).flatMap { $0.isEmpty ? nil : $0 }
    self.archivedAuthor = (row["archivedAuthor"] as? String).flatMap { $0.isEmpty ? nil : $0 }
  }
}

enum CollectionSelection: Hashable {
  case all
  case recent
  case platform(String)
  case folder(platform: String, folderKey: String)

  var selectedPlatform: String? {
    switch self {
    case .all, .recent: return nil
    case .platform(let p): return p
    case .folder(let p, _): return p
    }
  }
}

enum CollectionKindFilter: String, CaseIterable, Identifiable {
  case all
  case video
  case post
  case article

  var id: String { rawValue }

  var title: String {
    switch self {
    case .all: return "全部"
    case .video: return "视频"
    case .post: return "图文"
    case .article: return "长文"
    }
  }
}

enum CollectionViewMode: String {
  case grid
  case list
}

enum CollectionNoteSaveState: Equatable {
  case idle
  case saving
  case saved
  case failed
}

// MARK: - Cached Async Cover Loader (Local + Safe Remote HTTPS with Platform Referer)

private final class CollectionCoverCache {
  static let shared = CollectionCoverCache()

  private let memoryCache: NSCache<NSString, NSImage> = {
    let cache = NSCache<NSString, NSImage>()
    cache.countLimit = 400
    return cache
  }()

  private let session: URLSession = {
    let cfg = URLSessionConfiguration.default
    cfg.timeoutIntervalForRequest = 12
    cfg.timeoutIntervalForResource = 20
    cfg.urlCache = URLCache(memoryCapacity: 24 * 1024 * 1024, diskCapacity: 80 * 1024 * 1024)
    return URLSession(configuration: cfg)
  }()

  func cached(for key: String) -> NSImage? {
    memoryCache.object(forKey: key as NSString)
  }

  func load(coverPath: String?, coverUrl: String?, platform: String) async -> NSImage? {
    if let path = coverPath, !path.isEmpty, FileManager.default.fileExists(atPath: path) {
      let cacheKey = "file:\(path)"
      if let hit = cached(for: cacheKey) { return hit }
      let decoded: NSImage? = await Task.detached(priority: .utility) {
        let url = URL(fileURLWithPath: path)
        let options =
          [
            kCGImageSourceCreateThumbnailFromImageAlways: true,
            kCGImageSourceCreateThumbnailWithTransform: true,
            kCGImageSourceThumbnailMaxPixelSize: 560,
          ] as CFDictionary
        guard let source = CGImageSourceCreateWithURL(url as CFURL, nil),
          let cg = CGImageSourceCreateThumbnailAtIndex(source, 0, options)
        else { return nil }
        return NSImage(cgImage: cg, size: .zero)
      }.value
      if let decoded {
        memoryCache.setObject(decoded, forKey: cacheKey as NSString)
        return decoded
      }
    }

    guard let rawUrl = coverUrl, !rawUrl.isEmpty,
      let url = URL(string: rawUrl), url.scheme?.lowercased() == "https",
      url.user == nil, url.password == nil
    else { return nil }

    let cacheKey = "remote:\(rawUrl)"
    if let hit = cached(for: cacheKey) { return hit }

    var req = URLRequest(url: url)
    req.setValue(
      "Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0) AppleWebKit/605.1.15 (KHTML, like Gecko) \(safariUserAgent)",
      forHTTPHeaderField: "User-Agent")
    if let referer = Self.safeReferer(for: url, platform: platform) {
      req.setValue(referer, forHTTPHeaderField: "Referer")
    }

    do {
      let (data, response) = try await session.data(for: req)
      guard let http = response as? HTTPURLResponse, (200..<300).contains(http.statusCode),
        data.count > 0, data.count <= 12 * 1024 * 1024
      else { return nil }
      let decoded: NSImage? = await Task.detached(priority: .utility) {
        let options =
          [
            kCGImageSourceCreateThumbnailFromImageAlways: true,
            kCGImageSourceCreateThumbnailWithTransform: true,
            kCGImageSourceThumbnailMaxPixelSize: 560,
          ] as CFDictionary
        if let source = CGImageSourceCreateWithData(data as CFData, nil),
          let cg = CGImageSourceCreateThumbnailAtIndex(source, 0, options)
        {
          return NSImage(cgImage: cg, size: .zero)
        }
        return NSImage(data: data)
      }.value
      if let decoded {
        memoryCache.setObject(decoded, forKey: cacheKey as NSString)
        return decoded
      }
    } catch {
      return nil
    }
    return nil
  }

  private static func safeReferer(for url: URL, platform: String) -> String? {
    let host = (url.host ?? "").lowercased()
    if host.contains("hdslb.com") || host.contains("bilibili.com") || platform == "bilibili" {
      return "https://www.bilibili.com/"
    }
    if host.contains("xhscdn.com") || host.contains("xiaohongshu.com") || host.contains("sns-webpic")
      || platform == "xiaohongshu"
    {
      return "https://www.xiaohongshu.com/"
    }
    if host.contains("twimg.com") || platform == "x" {
      return "https://x.com/"
    }
    return nil
  }
}

private struct CollectionCoverView: View {
  let coverPath: String?
  let coverUrl: String?
  let platform: String
  let kind: String
  var symbolFont: Font = .title2

  @State private var image: NSImage?

  private var loadId: String {
    "\(coverPath ?? "")|\(coverUrl ?? "")"
  }

  var body: some View {
    ZStack {
      Rectangle().fill(Color.primary.opacity(0.055))
      if let image {
        Image(nsImage: image)
          .resizable()
          .scaledToFill()
      } else {
        Image(systemName: kind == "video" ? "play.rectangle" : "photo")
          .font(symbolFont)
          .foregroundStyle(.tertiary)
      }
    }
    .clipped()
    .task(id: loadId) {
      image = await CollectionCoverCache.shared.load(
        coverPath: coverPath, coverUrl: coverUrl, platform: platform)
    }
  }
}

// MARK: - Passive WebKit Network-JSON-Interception + DOM-Fallback Sync Runner

private let collectionsMessageHandlerName = "fetchyCollections"

/// Injected at `.atDocumentStart`. Passively mirrors JSON responses from Xiaohongshu collection
/// endpoints and X Bookmarks GraphQL endpoints without altering requests or making extra API calls.
private let passiveCollectionsInterceptorScript = #"""
(() => {
  if (window.__fetchyCollectionsHooked) return;
  window.__fetchyCollectionsHooked = true;

  const MAX_BODY_CHARS = 4 * 1024 * 1024;

  function matchesTarget(rawUrl) {
    if (!rawUrl || typeof rawUrl !== 'string') return false;
    try {
      const u = new URL(rawUrl, location.href);
      const host = u.hostname.replace(/^www\./, '').toLowerCase();
      const path = u.pathname || '';
      if (host.endsWith('xiaohongshu.com') || host.endsWith('rednote.com')) {
        return (
          path.includes('/api/sns/web/v2/note/collect/page') ||
          path.includes('/api/sns/web/v1/board/') ||
          path.includes('/api/sns/web/v2/note/collect')
        );
      }
      if (host === 'x.com' || host.endsWith('.x.com') || host === 'twitter.com' || host.endsWith('.twitter.com')) {
        if (!path.includes('/i/api/graphql/')) return false;
        const lower = path.toLowerCase();
        return lower.includes('bookmarks') || lower.includes('bookmarkfoldertimeline');
      }
    } catch {}
    return false;
  }

  function postPayload(payload) {
    try {
      window.webkit?.messageHandlers?.fetchyCollections?.postMessage(payload);
    } catch {}
  }

  if (typeof window.fetch === 'function') {
    const origFetch = window.fetch;
    window.fetch = function fetchyPassiveFetch(input, init) {
      let url = '';
      try {
        url = typeof input === 'string' ? input : (input && input.url) || '';
      } catch {}
      const matched = matchesTarget(url);
      const promise = origFetch.apply(this, arguments);
      if (matched && promise && typeof promise.then === 'function') {
        promise.then((res) => {
          try {
            const finalUrl = res.url || url;
            const status = typeof res.status === 'number' ? res.status : 0;
            res.clone().text().then((body) => {
              postPayload({
                type: 'response',
                url: finalUrl,
                status,
                body: typeof body === 'string' ? body.slice(0, MAX_BODY_CHARS) : '',
              });
            }).catch(() => {});
          } catch {}
        }).catch(() => {});
      }
      return promise;
    };
  }

  if (typeof XMLHttpRequest === 'function') {
    const origOpen = XMLHttpRequest.prototype.open;
    const origSend = XMLHttpRequest.prototype.send;
    XMLHttpRequest.prototype.open = function fetchyPassiveOpen(method, url) {
      try {
        this.__fetchyUrl = typeof url === 'string' ? url : String(url || '');
      } catch {
        this.__fetchyUrl = '';
      }
      return origOpen.apply(this, arguments);
    };
    XMLHttpRequest.prototype.send = function fetchyPassiveSend() {
      try {
        const targetUrl = this.__fetchyUrl || '';
        if (matchesTarget(targetUrl)) {
          this.addEventListener('load', function onPassiveLoad() {
            try {
              const body = typeof this.responseText === 'string' ? this.responseText : '';
              postPayload({
                type: 'response',
                url: this.responseURL || targetUrl,
                status: typeof this.status === 'number' ? this.status : 0,
                body: body.slice(0, MAX_BODY_CHARS),
              });
            } catch {}
          });
        }
      } catch {}
      return origSend.apply(this, arguments);
    };
  }
})();
"""#

private final class WeakCollectionsScriptHandler: NSObject, WKScriptMessageHandler {
  weak var target: WebKitCollectionSyncRunner?
  init(target: WebKitCollectionSyncRunner) {
    self.target = target
  }
  func userContentController(
    _ userContentController: WKUserContentController, didReceive message: WKScriptMessage
  ) {
    let body = message.body
    Task { @MainActor [weak target] in
      target?.handleScriptMessage(body)
    }
  }
}

private final class SilentSyncWindow: NSWindow {
  override var canBecomeKey: Bool { false }
  override var canBecomeMain: Bool { false }
}

private struct InterceptedCollectionPayload {
  let url: String
  let status: Int
  let body: String
}

private struct ParsedCollectionBatch {
  let folder: [String: Any]
  let items: [[String: Any]]
  let nextCursor: String?
  let hasMore: Bool
}

private enum SyncRunOutcome {
  case synced(added: Int, pages: Int)
  case skippedNotLoggedIn
  case tripped(reason: String, message: String)
  case cancelled
}

@MainActor
private final class WebKitCollectionSyncRunner: NSObject, WKNavigationDelegate {
  private let platform: String
  private let mode: String
  private let maxPages: Int
  private let targetFolderUrl: String?
  private let targetFolderName: String?
  private let targetFolderId: String?
  private let initialBackfillCursor: String?
  private let commands: LocalCommands

  private var webView: WKWebView?
  private var offscreenWindow: NSWindow?
  private var pendingPayloads: [InterceptedCollectionPayload] = []
  private var payloadWaiter: CheckedContinuation<InterceptedCollectionPayload?, Never>?
  private var payloadWaitToken: UUID?
  private var payloadTimeoutTask: Task<Void, Never>?
  private var navContinuation: CheckedContinuation<Result<Void, FetchyFailure>, Never>?
  private var navToken: UUID?
  private var navTimeoutTask: Task<Void, Never>?
  private var trippedRisk: (reason: String, message: String)?
  private var cleanedUp = false

  init(
    platform: String,
    mode: String,
    maxPages: Int,
    folderUrl: String? = nil,
    folderId: String? = nil,
    folderName: String? = nil,
    backfillCursor: String? = nil,
    commands: LocalCommands
  ) {
    self.platform = platform
    self.mode = mode
    self.maxPages = maxPages
    self.targetFolderUrl = folderUrl
    self.targetFolderId = folderId
    self.targetFolderName = folderName
    self.initialBackfillCursor = backfillCursor.flatMap { $0.isEmpty ? nil : $0 }
    self.commands = commands
    super.init()
  }

  deinit {
    MainActor.assumeIsolated {
      cleanup()
    }
  }

  func run() async -> SyncRunOutcome {
    defer { cleanup() }

    let isoFormatter = ISO8601DateFormatter()
    isoFormatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
    let syncStartedAt = isoFormatter.string(from: Date())

    setupOffscreenWebView()
    guard let startURL = initialURL() else {
      return .tripped(reason: "invalid_url", message: "无效的收藏页地址")
    }

    if let failure = await loadURL(startURL, timeoutSeconds: 22) {
      return await tripCircuitBreaker(reason: failure.code ?? "auth_required", message: failure.text)
    }

    if let risk = trippedRisk {
      return await tripCircuitBreaker(reason: risk.reason, message: risk.message)
    }

    if let domRisk = await checkDOMRiskSignals() {
      return await tripCircuitBreaker(reason: domRisk.reason, message: domRisk.message)
    }

    // For Xiaohongshu without an explicit board/profile URL, resolve the signed-in user's favorites URL first.
    if platform == "xiaohongshu", targetFolderUrl == nil {
      if let favUrl = await resolveXiaohongshuFavoritesURL() {
        pendingPayloads.removeAll()
        if let failure = await loadURL(favUrl, timeoutSeconds: 22) {
          return await tripCircuitBreaker(
            reason: failure.code ?? "auth_required", message: failure.text)
        }
        if let risk = trippedRisk {
          return await tripCircuitBreaker(reason: risk.reason, message: risk.message)
        }
        if let domRisk = await checkDOMRiskSignals() {
          return await tripCircuitBreaker(reason: domRisk.reason, message: domRisk.message)
        }
      } else {
        return await tripCircuitBreaker(
          reason: "login_expired", message: "未能识别小红书登录账号，请在内置浏览器登录")
      }
    }

    var totalAdded = 0
    var pagesIngested = 0
    var capturedPages = 0
    var scrollStep = 0
    var useDomFallback = false
    var seenDomKeys = Set<String>()
    let resumeBackfillCursor = (mode == "backfill") ? initialBackfillCursor : nil
    var previousCursor: String? = resumeBackfillCursor
    var passedBackfillCursor = (resumeBackfillCursor == nil)
    let maxScrollSteps = (resumeBackfillCursor != nil) ? (maxPages + 12) : maxPages

    while capturedPages < maxPages && scrollStep < maxScrollSteps {
      if Task.isCancelled { return .cancelled }
      if let risk = trippedRisk {
        return await tripCircuitBreaker(reason: risk.reason, message: risk.message)
      }

      if scrollStep > 0 {
        // Gentle random 2.0–5.0s human pacing between scrolls
        let delaySec = Double.random(in: 2.0...5.0)
        try? await Task.sleep(nanoseconds: UInt64(delaySec * 1_000_000_000))
        if Task.isCancelled { return .cancelled }
        if let risk = trippedRisk {
          return await tripCircuitBreaker(reason: risk.reason, message: risk.message)
        }
        if let domRisk = await checkDOMRiskSignals() {
          return await tripCircuitBreaker(reason: domRisk.reason, message: domRisk.message)
        }
        if let risk = trippedRisk {
          return await tripCircuitBreaker(reason: risk.reason, message: risk.message)
        }
        pendingPayloads.removeAll()
        await performGentleScroll(usePageToolsAdvance: useDomFallback)
      }

      var ingestResult: [String: Any]? = nil
      var batchHasMore = true

      if !useDomFallback {
        let waitSec: TimeInterval = scrollStep == 0 ? 9.0 : 9.0
        let deadline = Date().addingTimeInterval(waitSec)
        var didNudge = false
        while ingestResult == nil {
          let remaining = deadline.timeIntervalSinceNow
          if remaining <= 0 { break }
          let sliceTimeout = (scrollStep > 0 && !didNudge) ? min(remaining, 3.8) : remaining
          guard let intercepted = await waitForInterceptedPayload(timeoutSeconds: sliceTimeout) else {
            if scrollStep > 0 && !didNudge && deadline.timeIntervalSinceNow > 1.0 {
              didNudge = true
              if let risk = trippedRisk {
                return await tripCircuitBreaker(reason: risk.reason, message: risk.message)
              }
              await performGentleScroll(usePageToolsAdvance: false)
              continue
            }
            break
          }
          // Guard against exceeding the 512 KiB native socket frame limit.
          if intercepted.body.utf8.count > 440 * 1024 {
            useDomFallback = true
            break
          }

          var rawIngestPayload: [String: Any] = [
            "platform": platform,
            "rawBody": intercepted.body,
            "interceptedUrl": intercepted.url,
            "httpStatus": intercepted.status,
            "mode": mode,
            "pageIndex": capturedPages,
            "maxPages": maxPages,
            "syncStartedAt": syncStartedAt,
            "force": true,
          ]
          if let pageUrl = webView?.url?.absoluteString, pageUrl.hasPrefix("https://") {
            rawIngestPayload["pageUrl"] = pageUrl
          }
          if let targetFolderId, !targetFolderId.isEmpty {
            rawIngestPayload["folder"] = defaultFolderPayload()
          }
          if let prev = previousCursor { rawIngestPayload["cursor"] = prev }
          if let resume = resumeBackfillCursor, !passedBackfillCursor {
            rawIngestPayload["resumeCursor"] = resume
          }

          guard let payloadData = try? JSONSerialization.data(withJSONObject: rawIngestPayload),
            let result = try? await commands.run(
              ["collections-ingest"], bridge: true, payload: payloadData) as? [String: Any]
          else {
            break
          }

          if (result["ignored"] as? Bool) == true {
            continue
          }

          ingestResult = result
          batchHasMore = (result["nextCursor"] as? String).map { !$0.isEmpty } ?? false
        }

        if ingestResult == nil && scrollStep == 0 && !useDomFallback {
          // No intercepted JSON arrived on page 0 -> fall back cleanly to DOM capture via page-tools.js
          useDomFallback = true
        }
      }

      if useDomFallback && ingestResult == nil {
        switch await captureViaDOMFallback(seenKeys: &seenDomKeys, pageIndex: scrollStep) {
        case .success(let pageBatch):
          batchHasMore = pageBatch.hasMore
          var domIngestPayload: [String: Any] = [
            "platform": platform,
            "folder": pageBatch.folder,
            "items": pageBatch.items,
            "hasMore": pageBatch.hasMore,
            "mode": mode,
            "pageIndex": capturedPages,
            "maxPages": maxPages,
            "syncStartedAt": syncStartedAt,
            "force": true,
          ]
          if let prev = previousCursor { domIngestPayload["cursor"] = prev }
          if let resume = resumeBackfillCursor, !passedBackfillCursor {
            domIngestPayload["resumeCursor"] = resume
          }
          if let next = pageBatch.nextCursor { domIngestPayload["nextCursor"] = next }

          guard let payloadData = try? JSONSerialization.data(withJSONObject: domIngestPayload),
            let result = try? await commands.run(
              ["collections-ingest"], bridge: true, payload: payloadData) as? [String: Any]
          else {
            break
          }
          ingestResult = result
        case .failure(let failure):
          return await tripCircuitBreaker(
            reason: failure.code ?? "auth_required", message: failure.text)
        }
      }

      guard let result = ingestResult else {
        break
      }

      let ok = (result["ok"] as? Bool) ?? true
      let broken = (result["circuitBroken"] as? Bool) ?? false
      if !ok || broken {
        let reason =
          (result["anomaly"] as? String) ?? (result["reason"] as? String) ?? "auth_required"
        let msg =
          (result["message"] as? String).flatMap { $0.isEmpty ? nil : $0 }
          ?? "同步检测到风控或异常响应，已暂停同步以保护本地索引"
        return .tripped(reason: reason, message: msg)
      }

      let added = (result["added"] as? NSNumber)?.intValue ?? 0
      let updated = (result["updated"] as? NSNumber)?.intValue ?? 0
      let hitAnchor = (result["hitAnchor"] as? Bool) ?? false
      let shouldContinue = (result["shouldContinue"] as? Bool) ?? false
      let resNextCursor = (result["nextCursor"] as? String).flatMap { $0.isEmpty ? nil : $0 }
      totalAdded += added

      if let resume = resumeBackfillCursor, !passedBackfillCursor {
        if added > 0 {
          passedBackfillCursor = true
          capturedPages += 1
          pagesIngested += 1
        } else if resNextCursor == resume {
          // Reached the saved backfill cursor; next scroll will capture new historical pages.
          passedBackfillCursor = true
        } else if updated == 0 {
          capturedPages += 1
          pagesIngested += 1
        }
      } else {
        capturedPages += 1
        pagesIngested += 1
      }

      if let resNextCursor {
        previousCursor = resNextCursor
      }

      // Anchor hit or backend says stop -> stop immediately with 0 extra scrolls!
      if hitAnchor || !shouldContinue || !batchHasMore || resNextCursor == nil {
        break
      }

      scrollStep += 1
    }

    return .synced(added: totalAdded, pages: pagesIngested)
  }

  private func setupOffscreenWebView() {
    let config = WKWebViewConfiguration()
    config.websiteDataStore = sharedBrowserStore()
    config.applicationNameForUserAgent = safariUserAgent
    config.mediaTypesRequiringUserActionForPlayback = .all

    if let compatUrl = Bundle.main.url(forResource: "browser-compat", withExtension: "js"),
      let compatSource = try? String(contentsOf: compatUrl, encoding: .utf8)
    {
      config.userContentController.addUserScript(
        WKUserScript(
          source: compatSource, injectionTime: .atDocumentStart, forMainFrameOnly: false))
    }

    config.userContentController.addUserScript(
      WKUserScript(
        source: passiveCollectionsInterceptorScript,
        injectionTime: .atDocumentStart,
        forMainFrameOnly: false))
    config.userContentController.add(
      WeakCollectionsScriptHandler(target: self),
      name: collectionsMessageHandlerName)

    let frame = NSRect(x: 0, y: 0, width: 1280, height: 860)
    let view = WKWebView(frame: frame, configuration: config)
    view.navigationDelegate = self
    self.webView = view

    // Attach to a non-visible offscreen window so WebKit executes layout & intersection observers naturally.
    let container = NSView(frame: frame)
    view.translatesAutoresizingMaskIntoConstraints = false
    container.addSubview(view)
    NSLayoutConstraint.activate([
      view.leadingAnchor.constraint(equalTo: container.leadingAnchor),
      view.trailingAnchor.constraint(equalTo: container.trailingAnchor),
      view.topAnchor.constraint(equalTo: container.topAnchor),
      view.bottomAnchor.constraint(equalTo: container.bottomAnchor),
    ])
    let mainWin = NSApp.windows.first(where: { $0.isVisible && $0.frame.width > 400 })
    let visibleScreen = mainWin?.screen?.visibleFrame ?? NSScreen.main?.visibleFrame
      ?? NSRect(x: 80, y: 80, width: 1280, height: 860)
    let winFrame: NSRect
    if let mainWin {
      // Position directly behind the main Fetchy window so macOS WindowServer treats the
      // WKWebView as non-occluded (allowing IntersectionObserver & virtualized scrolling to run)
      // while remaining completely invisible and non-interactive to the user.
      winFrame = NSRect(
        x: mainWin.frame.minX + 10,
        y: mainWin.frame.minY + 10,
        width: min(1280, max(960, mainWin.frame.width - 20)),
        height: min(860, max(680, mainWin.frame.height - 20)))
    } else {
      winFrame = NSRect(
        x: visibleScreen.minX + 20,
        y: visibleScreen.minY + 20,
        width: min(1280, visibleScreen.width),
        height: min(860, visibleScreen.height))
    }
    let win = SilentSyncWindow(
      contentRect: winFrame,
      styleMask: [.borderless],
      backing: .buffered,
      defer: false)
    win.isReleasedWhenClosed = false
    win.alphaValue = 0.01
    win.backgroundColor = .clear
    win.isOpaque = false
    win.hasShadow = false
    win.ignoresMouseEvents = true
    win.isExcludedFromWindowsMenu = true
    win.collectionBehavior = [.transient, .ignoresCycle]
    win.contentView = container
    if let mainWin {
      win.order(.below, relativeTo: mainWin.windowNumber)
    } else {
      win.orderBack(nil)
    }
    self.offscreenWindow = win
  }

  private func cleanup() {
    guard !cleanedUp else { return }
    cleanedUp = true
    payloadTimeoutTask?.cancel()
    payloadTimeoutTask = nil
    payloadWaitToken = nil
    if let waiter = payloadWaiter {
      payloadWaiter = nil
      waiter.resume(returning: nil)
    }
    navTimeoutTask?.cancel()
    navTimeoutTask = nil
    navToken = nil
    if let nav = navContinuation {
      navContinuation = nil
      nav.resume(returning: .failure(FetchyFailure(text: "同步已结束", code: "cancelled")))
    }
    if let view = webView {
      view.navigationDelegate = nil
      view.stopLoading()
      view.configuration.userContentController.removeScriptMessageHandler(
        forName: collectionsMessageHandlerName)
      view.removeFromSuperview()
    }
    webView = nil
    offscreenWindow?.contentView = nil
    offscreenWindow?.close()
    offscreenWindow = nil
  }

  private func initialURL() -> URL? {
    if let custom = targetFolderUrl, let url = URL(string: custom),
      url.scheme?.lowercased() == "https"
    {
      return url
    }
    switch platform {
    case "xiaohongshu":
      return URL(string: "https://www.xiaohongshu.com/explore")
    case "x":
      return URL(string: "https://x.com/i/bookmarks")
    default:
      return nil
    }
  }

  private func loadURL(_ url: URL, timeoutSeconds: TimeInterval) async -> FetchyFailure? {
    guard let webView else { return FetchyFailure(text: "内置浏览器未就绪", code: "browser_unavailable") }
    navTimeoutTask?.cancel()
    let token = UUID()
    let result: Result<Void, FetchyFailure> = await withCheckedContinuation { continuation in
      self.navToken = token
      self.navContinuation = continuation
      webView.load(URLRequest(url: url))
      self.navTimeoutTask = Task { @MainActor [weak self] in
        try? await Task.sleep(nanoseconds: UInt64(timeoutSeconds * 1_000_000_000))
        guard !Task.isCancelled, let self, self.navToken == token,
          let pending = self.navContinuation
        else { return }
        self.navToken = nil
        self.navTimeoutTask = nil
        self.navContinuation = nil
        pending.resume(returning: .failure(FetchyFailure(text: "页面加载超时", code: "timeout")))
      }
    }
    switch result {
    case .success: return nil
    case .failure(let err): return err
    }
  }

  func handleScriptMessage(_ raw: Any) {
    guard !cleanedUp, let dict = raw as? [String: Any],
      (dict["type"] as? String) == "response",
      let url = dict["url"] as? String,
      let body = dict["body"] as? String
    else { return }
    let status = (dict["status"] as? NSNumber)?.intValue ?? 200
    let payload = InterceptedCollectionPayload(url: url, status: status, body: body)
    if status == 401 || status == 403 {
      trippedRisk = ("forbidden", "平台拒绝访问（HTTP \(status)），已暂停同步")
    } else if status == 429 {
      trippedRisk = ("rate_limited", "触发平台访问频率限制（HTTP 429），已暂停同步")
    }
    if let waiter = payloadWaiter {
      payloadTimeoutTask?.cancel()
      payloadTimeoutTask = nil
      payloadWaitToken = nil
      payloadWaiter = nil
      waiter.resume(returning: payload)
    } else {
      pendingPayloads.append(payload)
    }
  }

  private func waitForInterceptedPayload(timeoutSeconds: TimeInterval) async
    -> InterceptedCollectionPayload?
  {
    if !pendingPayloads.isEmpty {
      return pendingPayloads.removeFirst()
    }
    payloadTimeoutTask?.cancel()
    let token = UUID()
    return await withCheckedContinuation { continuation in
      self.payloadWaitToken = token
      self.payloadWaiter = continuation
      self.payloadTimeoutTask = Task { @MainActor [weak self] in
        try? await Task.sleep(nanoseconds: UInt64(timeoutSeconds * 1_000_000_000))
        guard !Task.isCancelled, let self, self.payloadWaitToken == token,
          let waiter = self.payloadWaiter
        else { return }
        self.payloadWaitToken = nil
        self.payloadTimeoutTask = nil
        self.payloadWaiter = nil
        waiter.resume(returning: nil)
      }
    }
  }

  private func tripCircuitBreaker(reason: String, message: String) async -> SyncRunOutcome {
    cleanup()
    let payload: [String: Any] = [
      "platform": platform,
      "reason": reason,
      "message": message,
    ]
    if let data = try? JSONSerialization.data(withJSONObject: payload) {
      _ = try? await commands.run(["collections-fail"], bridge: true, payload: data)
    }
    return .tripped(reason: reason, message: message)
  }

  // MARK: WKNavigationDelegate

  func webView(
    _ webView: WKWebView,
    decidePolicyFor navigationAction: WKNavigationAction,
    decisionHandler: @escaping (WKNavigationActionPolicy) -> Void
  ) {
    guard let url = navigationAction.request.url else {
      decisionHandler(.cancel)
      return
    }
    let isMain = navigationAction.targetFrame?.isMainFrame ?? true
    if isMain {
      if platform == "xiaohongshu", XiaohongshuLogin.isRednoteHost(url.host) {
        trippedRisk = ("login_expired", "小红书重定向至海外登录页，请在内置浏览器确认登录态")
        finishNavigation(
          .failure(FetchyFailure(text: "小红书登录态需验证", code: "login_expired")))
        decisionHandler(.cancel)
        return
      }
      if let risk = detectRiskRedirect(url) {
        trippedRisk = risk
        finishNavigation(.failure(FetchyFailure(text: risk.message, code: risk.reason)))
        decisionHandler(.cancel)
        return
      }
    }
    decisionHandler(.allow)
  }

  func webView(
    _ webView: WKWebView,
    decidePolicyFor navigationResponse: WKNavigationResponse,
    decisionHandler: @escaping (WKNavigationResponsePolicy) -> Void
  ) {
    if navigationResponse.isForMainFrame,
      let http = navigationResponse.response as? HTTPURLResponse
    {
      if http.statusCode == 401 || http.statusCode == 403 {
        let msg = "平台返回 HTTP \(http.statusCode)，请在浏览器确认登录状态"
        trippedRisk = ("forbidden", msg)
        finishNavigation(.failure(FetchyFailure(text: msg, code: "forbidden")))
        decisionHandler(.cancel)
        return
      }
      if http.statusCode == 429 {
        let msg = "触发访问频率限制（HTTP 429），已暂停同步"
        trippedRisk = ("rate_limited", msg)
        finishNavigation(.failure(FetchyFailure(text: msg, code: "rate_limited")))
        decisionHandler(.cancel)
        return
      }
    }
    decisionHandler(.allow)
  }

  func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
    if let url = webView.url, let risk = detectRiskRedirect(url) {
      trippedRisk = risk
      finishNavigation(.failure(FetchyFailure(text: risk.message, code: risk.reason)))
      return
    }
    finishNavigation(.success(()))
  }

  func webView(
    _ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!,
    withError error: Error
  ) {
    let ns = error as NSError
    if ns.code == NSURLErrorCancelled || (ns.domain == "WebKitErrorDomain" && ns.code == 102) {
      return
    }
    finishNavigation(.failure(FetchyFailure(text: "网络连接异常", code: "network_error")))
  }

  func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
    let ns = error as NSError
    if ns.code == NSURLErrorCancelled || (ns.domain == "WebKitErrorDomain" && ns.code == 102) {
      return
    }
    finishNavigation(.failure(FetchyFailure(text: "页面加载失败", code: "network_error")))
  }

  private func finishNavigation(_ result: Result<Void, FetchyFailure>) {
    navTimeoutTask?.cancel()
    navTimeoutTask = nil
    navToken = nil
    guard let cont = navContinuation else { return }
    navContinuation = nil
    cont.resume(returning: result)
  }

  private func detectRiskRedirect(_ url: URL) -> (reason: String, message: String)? {
    let path = url.path.lowercased()
    if path.contains("/captcha") || path.contains("/website-login/captcha")
      || path.contains("/account/access") || path.contains("/challenge")
    {
      return ("verification_required", "触发平台安全验证，请前往内置浏览器完成验证")
    }
    if path.hasPrefix("/login") || path.contains("/i/flow/login") || path.contains("/signin")
      || path.contains("/sign_in")
    {
      return ("login_expired", "登录状态已过期，请前往内置浏览器重新登录")
    }
    return nil
  }

  // MARK: DOM Checks, Scroll & Fallback

  private func checkDOMRiskSignals() async -> (reason: String, message: String)? {
    guard let webView else { return nil }
    let script = """
      (() => {
        const path = (location.pathname || '').toLowerCase();
        if (/\\/(login|signin|sign_in|i\\/flow\\/login)(\\/|$)/.test(path)) {
          return { risk: 'login_expired', message: '登录状态已过期，请前往内置浏览器重新登录' };
        }
        if (/\\/(captcha|challenge|account\\/access)/.test(path)) {
          return { risk: 'verification_required', message: '触发安全验证，请前往内置浏览器通过验证' };
        }
        const visible = (el) => {
          if (!el) return false;
          const r = el.getBoundingClientRect();
          return r.width > 0 && r.height > 0;
        };
        const pw = document.querySelector('input[type="password"]');
        if (visible(pw)) {
          return { risk: 'login_expired', message: '需要重新登录账号后再同步' };
        }
        const captchaSelectors = [
          '#captcha', '.captcha', '[class*="captcha" i]', '[id*="captcha" i]',
          'iframe[src*="arkose" i]', 'iframe[src*="captcha" i]', 'iframe[src*="funcaptcha" i]',
          '.red-captcha-modal', '.verify-container'
        ];
        for (const sel of captchaSelectors) {
          const el = document.querySelector(sel);
          if (visible(el)) {
            return { risk: 'verification_required', message: '触发人机验证，请前往内置浏览器完成验证' };
          }
        }
        return { risk: '' };
      })()
      """
    guard let result = try? await webView.evaluateJavaScript(script) as? [String: Any],
      let risk = result["risk"] as? String, !risk.isEmpty
    else { return nil }
    return (risk, result["message"] as? String ?? "需要验证")
  }

  private func resolveXiaohongshuFavoritesURL() async -> URL? {
    // Wait briefly for Vue / Pinia state hydration
    for _ in 0..<8 {
      if let res = try? await runPageTools(action: "findFavorites") as? [String: Any],
        let raw = res["url"] as? String, !raw.isEmpty, let url = URL(string: raw)
      {
        return url
      }
      try? await Task.sleep(nanoseconds: 450_000_000)
    }
    return nil
  }

  private func performGentleScroll(usePageToolsAdvance: Bool) async {
    guard let webView else { return }
    if usePageToolsAdvance {
      _ = try? await runPageTools(action: "advance", input: ["fromTop": false])
      return
    }
    // Walk up from feed items to find the real overflow-y scroll container (matching
    // extension/capture-page.mjs advanceArchivePage) and sweep incrementally so both
    // X's virtualized timeline (~5000px per 20 tweets) and Xiaohongshu's waterfall grid
    // trigger their IntersectionObserver / scroll sentinels cleanly.
    let stepScript = """
      (() => {
        const width = window.innerWidth || 1280;
        const panels = Array.from(document.querySelectorAll('.tab-content-item')).map((panel) => {
          const r = panel.getBoundingClientRect();
          return { panel, overlap: Math.max(0, Math.min(width, r.right) - Math.max(0, r.left)), height: r.height || 0 };
        });
        const visiblePanels = panels.filter((p) => p.overlap > width / 2 && p.height > 20);
        const ranked = (visiblePanels.length ? visiblePanels : panels).sort((a, b) => b.overlap - a.overlap || b.height - a.height);
        const root = ranked[0]?.overlap > width / 2 ? ranked[0].panel : document;
        const docEl = document.scrollingElement || document.documentElement || document.body;
        let scrolling = docEl;
        const seed = root.querySelector('.feeds-container,.note-item,[data-testid="primaryColumn"],article[data-testid="tweet"]') || root;
        for (let p = seed; p && p.nodeType === 1; p = p.parentElement) {
          if (p.scrollHeight > p.clientHeight + 20 && p.clientHeight > 0 && /^(?:scroll|auto|overlay)$/.test(getComputedStyle(p).overflowY)) {
            scrolling = p;
            break;
          }
        }
        const before = scrolling === docEl ? (window.scrollY || docEl.scrollTop || 0) : scrolling.scrollTop;
        const viewH = scrolling === docEl ? (window.innerHeight || 860) : scrolling.clientHeight;
        const maxTop = Math.max(0, (scrolling.scrollHeight || 0) - viewH);
        const step = Math.max(420, Math.round(viewH * 0.88));
        const nextTop = Math.min(maxTop, before + step);
        if (scrolling === docEl) {
          window.scrollTo({ top: nextTop, behavior: 'auto' });
          docEl.scrollTop = nextTop;
        } else {
          scrolling.scrollTop = nextTop;
          scrolling.dispatchEvent(new Event('scroll', { bubbles: true }));
        }
        window.dispatchEvent(new Event('scroll'));
        const atBottom = nextTop >= maxTop - 40;
        if (atBottom) {
          const cards = root.querySelectorAll('article[data-testid="tweet"], .note-item');
          const last = cards.length ? cards[cards.length - 1] : null;
          if (last && typeof last.scrollIntoView === 'function') {
            last.scrollIntoView({ block: 'end', behavior: 'auto' });
          }
          if (scrolling === docEl) {
            window.scrollBy(0, 240);
          } else {
            scrolling.scrollTop = scrolling.scrollHeight;
            scrolling.dispatchEvent(new Event('scroll', { bubbles: true }));
          }
          window.dispatchEvent(new Event('scroll'));
        }
        return { atBottom, moved: nextTop > before + 4 };
      })()
      """
    for step in 0..<10 {
      if Task.isCancelled || trippedRisk != nil || !pendingPayloads.isEmpty { break }
      let info = try? await webView.evaluateJavaScript(stepScript) as? [String: Any]
      let atBottom = (info?["atBottom"] as? Bool) ?? false
      let moved = (info?["moved"] as? Bool) ?? false
      if atBottom || (!moved && step >= 2) {
        break
      }
      try? await Task.sleep(nanoseconds: 240_000_000)
    }
  }

  private func runPageTools(action: String, input: [String: Any] = [:]) async throws -> Any {
    guard let webView,
      let file = Bundle.main.url(forResource: "page-tools", withExtension: "js"),
      let script = try? String(contentsOf: file, encoding: .utf8)
    else {
      throw FetchyFailure(text: "缺少页面解析脚本", code: "unavailable")
    }
    let raw: Any? = try await withCheckedThrowingContinuation { continuation in
      webView.callAsyncJavaScript(
        script, arguments: ["action": action, "input": input], in: nil, in: .page
      ) { result in
        switch result {
        case .success(let value): continuation.resume(returning: value)
        case .failure(let error): continuation.resume(throwing: error)
        }
      }
    }
    guard let text = raw as? String, let data = text.data(using: .utf8) else {
      throw FetchyFailure(text: "页面未返回数据", code: "unavailable")
    }
    return try JSONSerialization.jsonObject(with: data)
  }

  private func captureViaDOMFallback(seenKeys: inout Set<String>, pageIndex: Int) async -> Result<
    ParsedCollectionBatch, FetchyFailure
  > {
    guard let raw = try? await runPageTools(action: "capture") as? [String: Any] else {
      return .failure(FetchyFailure(text: "未能读取收藏页面内容", code: "source_unavailable"))
    }
    if let reason = raw["reason"] as? String {
      if ["auth_required", "login_required", "login_expired"].contains(reason) {
        return .failure(FetchyFailure(text: "需要登录后同步", code: "login_expired"))
      }
    }
    guard (raw["type"] as? String) == "collection",
      let rawItems = raw["items"] as? [[String: Any]]
    else {
      let folder = defaultFolderPayload()
      return .success(ParsedCollectionBatch(folder: folder, items: [], nextCursor: nil, hasMore: false))
    }

    let rawFolder = raw["folder"] as? [String: Any] ?? [:]
    let folderId =
      (rawFolder["id"] as? String).flatMap { $0.isEmpty ? nil : $0 }
      ?? targetFolderId
      ?? (platform == "x" ? "bookmarks" : "collected")
    let folderName =
      (rawFolder["name"] as? String).flatMap { $0.isEmpty ? nil : $0 }
      ?? targetFolderName
      ?? (platform == "x" ? "Bookmarks" : "全部收藏")
    var folder: [String: Any] = [
      "id": folderId,
      "name": folderName,
      "url": (rawFolder["url"] as? String) ?? webView?.url?.absoluteString ?? targetFolderUrl ?? "",
    ]
    if let total = raw["total"] as? NSNumber { folder["total"] = total }

    var normalized: [[String: Any]] = []
    for entry in rawItems {
      let itemId = (entry["id"] as? String) ?? ""
      let sourceUrl = (entry["url"] as? String) ?? (entry["sourceUrl"] as? String) ?? ""
      guard !itemId.isEmpty, !sourceUrl.isEmpty else { continue }
      if !seenKeys.insert(itemId).inserted { continue }
      let title = (entry["title"] as? String) ?? ""
      let body = (entry["body"] as? String) ?? (entry["summary"] as? String) ?? ""
      let author = (entry["author"] as? String) ?? ""
      let rawKind = (entry["kind"] as? String) ?? "post"
      var coverUrl: String? = (entry["coverUrl"] as? String) ?? (entry["cover"] as? String)
      if coverUrl == nil, let attachments = entry["attachments"] as? [[String: Any]] {
        coverUrl = attachments.first(where: { ($0["type"] as? String) == "image" })?["url"] as? String
      }
      var item: [String: Any] = [
        "id": itemId,
        "kind": (coverUrl == nil && platform == "x" && rawKind == "post") ? "text" : rawKind,
        "title": title,
        "author": author,
        "summary": String(body.prefix(1200)),
        "sourceUrl": sourceUrl,
      ]
      if let coverUrl, coverUrl.hasPrefix("https://") {
        item["coverUrl"] = coverUrl
      }
      if let created = entry["createdAt"] as? String, !created.isEmpty {
        item["collectedAt"] = created
      }
      normalized.append(item)
    }

    let complete = (raw["complete"] as? Bool) ?? false
    let hasMore = !complete && !normalized.isEmpty
    let syntheticCursor = hasMore ? "dom:page-\(pageIndex + 1)" : nil
    return .success(
      ParsedCollectionBatch(
        folder: folder, items: normalized, nextCursor: syntheticCursor, hasMore: hasMore))
  }

  private func defaultFolderPayload() -> [String: Any] {
    let defaultId = targetFolderId ?? (platform == "x" ? "bookmarks" : "collected")
    let defaultName = targetFolderName ?? (platform == "x" ? "Bookmarks" : "全部收藏")
    return [
      "id": defaultId,
      "name": defaultName,
      "url": webView?.url?.absoluteString ?? targetFolderUrl ?? "",
    ]
  }
}

// MARK: - CollectionsModel (State, Low-Risk Serial Sync Orchestrator & Scheduler)

@MainActor
final class CollectionsModel: ObservableObject {
  static let supportedPlatforms = ["bilibili", "xiaohongshu", "x"]
  static let sidebarPlatformOrder = ["xiaohongshu", "bilibili", "x"]

  @Published var platforms: [CollectionPlatformGroup] = []
  @Published var totalItems = 0
  @Published var recentCount = 0

  @Published var selection: CollectionSelection = .all
  @Published var searchText = ""
  @Published var kindFilter: CollectionKindFilter = .all
  @Published var viewMode: CollectionViewMode = .grid

  @Published var items: [CollectionItem] = []
  @Published var totalMatchingItems = 0
  @Published var hasLoaded = false
  @Published var loadingItems = false
  @Published var loadingMore = false

  // Right inspector state (collapsed by default!)
  @Published var selectedItemKey: String? = nil
  @Published var selectedDetail: CollectionItem? = nil
  @Published var loadingDetail = false
  @Published var noteDraft = ""
  @Published var tagsDraft: [String] = []
  @Published var noteSaveState: CollectionNoteSaveState = .idle

  // Quick preview sheet for unarchived items on Space
  @Published var quickPreviewItem: CollectionItem? = nil

  // Sync & download state
  @Published var isSyncing = false
  @Published var syncingPlatform: String? = nil
  @Published var queuingDownloadKeys: Set<String> = []

  // Callbacks wired by AppState
  var onOpenInBrowser: ((String) -> Void)?
  var onOpenVerification: ((String, String?) -> Void)?
  var onToast: ((String, ToastStyle, String?, (() -> Void)?) -> Void)?
  var onDownloadQueued: (() -> Void)?

  private let commands = LocalCommands()
  private let pageSize = 60
  private var nextQueryOffset = 0
  private var queuingDownloadURLs: [String: String] = [:]
  private var queuingDownloadStartedAt: [String: Date] = [:]
  private var started = false
  private var queryTask: Task<Void, Never>?
  private var searchDebounceTask: Task<Void, Never>?
  private var noteSaveTask: Task<Void, Never>?
  private var externalRefreshTask: Task<Void, Never>?
  private var schedulerTask: Task<Void, Never>?
  private var activeRunner: WebKitCollectionSyncRunner?
  private var isDisplayAwake = true
  private var nextScheduledSyncAt: Date?
  private var prefsCancellable: AnyCancellable?
  private var workspaceObservers: [NSObjectProtocol] = []

  var orderedPlatforms: [CollectionPlatformGroup] {
    let byId = Dictionary(platforms.map { ($0.platform, $0) }, uniquingKeysWith: { _, latest in latest })
    var ordered = Self.sidebarPlatformOrder.map {
      byId[$0] ?? CollectionPlatformGroup.placeholder(platform: $0)
    }
    for extra in platforms where !Self.sidebarPlatformOrder.contains(extra.platform) {
      ordered.append(extra)
    }
    return ordered
  }

  var activeSelectedItem: CollectionItem? {
    guard let key = selectedItemKey else { return nil }
    if let detail = selectedDetail, detail.key == key { return detail }
    return items.first(where: { $0.key == key })
  }

  var bannerPlatform: CollectionPlatformGroup? {
    if let focused = selection.selectedPlatform {
      return orderedPlatforms.first(where: { $0.platform == focused && $0.needsAttention })
    }
    return orderedPlatforms.first(where: \.needsAttention)
  }

  var canLoadMore: Bool {
    items.count < totalMatchingItems && !loadingMore && !loadingItems
  }

  // MARK: Lifecycle & Scheduler

  func start() {
    guard !started else { return }
    started = true
    installDisplayPowerObservers()
    observeSchedulePreference()

    Task {
      await loadDirectory()
      await reloadItems(reset: true)
      // Gentle startup sync after initial load (strictly serial, respects 6h cooldown & login state)
      try? await Task.sleep(nanoseconds: 4_000_000_000)
      guard !Task.isCancelled else { return }
      await syncAll(force: false, silent: true)
    }
  }

  private func installDisplayPowerObservers() {
    let nc = NSWorkspace.shared.notificationCenter
    let sleepNames: [Notification.Name] = [
      NSWorkspace.willSleepNotification,
      NSWorkspace.screensDidSleepNotification,
    ]
    let wakeNames: [Notification.Name] = [
      NSWorkspace.didWakeNotification,
      NSWorkspace.screensDidWakeNotification,
    ]
    for name in sleepNames {
      let token = nc.addObserver(forName: name, object: nil, queue: .main) { [weak self] _ in
        Task { @MainActor in self?.isDisplayAwake = false }
      }
      workspaceObservers.append(token)
    }
    for name in wakeNames {
      let token = nc.addObserver(forName: name, object: nil, queue: .main) { [weak self] _ in
        Task { @MainActor in self?.isDisplayAwake = true }
      }
      workspaceObservers.append(token)
    }
  }

  private func observeSchedulePreference() {
    prefsCancellable = FetchyPrefs.shared.$collectionsAutoSync
      .removeDuplicates()
      .sink { [weak self] mode in
        Task { @MainActor [weak self] in
          self?.reconfigureScheduler(mode: mode)
        }
      }
  }

  private func reconfigureScheduler(mode: String) {
    schedulerTask?.cancel()
    schedulerTask = nil
    nextScheduledSyncAt = nil

    guard mode == "daily1" || mode == "daily2" else { return }
    scheduleNextRunDate(mode: mode)

    schedulerTask = Task { [weak self] in
      while !Task.isCancelled {
        try? await Task.sleep(nanoseconds: 15 * 60 * 1_000_000_000)
        guard !Task.isCancelled, let self else { break }
        let currentMode = FetchyPrefs.shared.collectionsAutoSync
        guard currentMode == "daily1" || currentMode == "daily2" else { break }
        guard self.isDisplayAwake, !self.isSyncing,
          let due = self.nextScheduledSyncAt, Date() >= due
        else { continue }

        self.scheduleNextRunDate(mode: currentMode)
        await self.syncAll(force: false, silent: true)
      }
    }
  }

  private func scheduleNextRunDate(mode: String) {
    let baseHours: Double = mode == "daily2" ? 12.0 : 24.0
    let jitterMinutes = Double.random(in: 15.0...(mode == "daily2" ? 60.0 : 90.0))
    nextScheduledSyncAt = Date().addingTimeInterval(baseHours * 3600.0 + jitterMinutes * 60.0)
  }

  func handleExternalStateChange() {
    externalRefreshTask?.cancel()
    externalRefreshTask = Task { [weak self] in
      try? await Task.sleep(nanoseconds: 250_000_000)
      guard !Task.isCancelled, let self else { return }
      await self.loadDirectory()
      await self.reloadItems(reset: true, keepSelection: true)
      if let key = self.selectedItemKey {
        await self.loadDetail(for: key, preserveEdits: true)
      }
    }
  }

  // MARK: Data Loading & Filtering

  func loadDirectory() async {
    guard let res = try? await commands.run(["collections-list"], bridge: true) as? [String: Any]
    else { return }
    let rawPlatforms = res["platforms"] as? [[String: Any]] ?? []
    platforms = rawPlatforms.compactMap(CollectionPlatformGroup.init)
    totalItems = (res["totalItems"] as? NSNumber)?.intValue ?? 0
    recentCount = (res["recentCount"] as? NSNumber)?.intValue ?? 0
  }

  func selectScope(_ next: CollectionSelection) {
    guard selection != next else { return }
    selection = next
    Task { await reloadItems(reset: true) }
  }

  func selectKind(_ next: CollectionKindFilter) {
    guard kindFilter != next else { return }
    kindFilter = next
    Task { await reloadItems(reset: true) }
  }

  func onSearchTextChanged() {
    searchDebounceTask?.cancel()
    searchDebounceTask = Task { [weak self] in
      try? await Task.sleep(nanoseconds: 220_000_000)
      guard !Task.isCancelled else { return }
      await self?.reloadItems(reset: true)
    }
  }

  func clearFilters() {
    searchText = ""
    kindFilter = .all
    selection = .all
    Task { await reloadItems(reset: true) }
  }

  func reloadItems(reset: Bool, keepSelection: Bool = false) async {
    queryTask?.cancel()
    let offset = reset ? 0 : max(nextQueryOffset, items.count)
    if reset {
      nextQueryOffset = 0
      loadingItems = true
    } else {
      loadingMore = true
    }

    let task = Task { [weak self] in
      guard let self else { return }
      defer {
        self.loadingItems = false
        self.loadingMore = false
        self.hasLoaded = true
      }

      var params: [String: Any] = [
        "offset": offset,
        "limit": self.pageSize,
        "sort": "newest",
      ]
      let trimmedQuery = self.searchText.trimmingCharacters(in: .whitespacesAndNewlines)
      if !trimmedQuery.isEmpty { params["query"] = trimmedQuery }

      switch self.selection {
      case .all:
        break
      case .recent:
        params["scope"] = "recent"
      case .platform(let p):
        params["platform"] = p
      case .folder(let p, let folderKey):
        params["platform"] = p
        params["folderKey"] = folderKey
      }

      if self.kindFilter != .all {
        params["kind"] = self.kindFilter.rawValue
      }

      guard let payload = try? JSONSerialization.data(withJSONObject: params),
        let res = try? await self.commands.run(
          ["collections-query"], bridge: true, payload: payload) as? [String: Any]
      else { return }

      guard !Task.isCancelled else { return }
      let fetched = (res["items"] as? [[String: Any]] ?? []).compactMap(CollectionItem.init)
      self.totalMatchingItems = (res["total"] as? NSNumber)?.intValue ?? fetched.count
      if let nextOff = (res["nextOffset"] as? NSNumber)?.intValue {
        self.nextQueryOffset = nextOff
      } else {
        self.nextQueryOffset = offset + fetched.count
      }

      if reset {
        self.items = fetched
      } else {
        let existing = Set(self.items.map(\.key))
        let unique = fetched.filter { !existing.contains($0.key) }
        self.items.append(contentsOf: unique)
      }

      for fetchedItem in fetched where fetchedItem.archived {
        self.queuingDownloadKeys.remove(fetchedItem.key)
        self.queuingDownloadURLs.removeValue(forKey: fetchedItem.key)
        self.queuingDownloadStartedAt.removeValue(forKey: fetchedItem.key)
      }

      if !keepSelection, let currentKey = self.selectedItemKey,
        !self.items.contains(where: { $0.key == currentKey })
      {
        self.closeInspector()
      } else if let currentKey = self.selectedItemKey,
        let updated = self.items.first(where: { $0.key == currentKey }),
        updated.archived
      {
        self.queuingDownloadKeys.remove(currentKey)
        self.queuingDownloadURLs.removeValue(forKey: currentKey)
        self.queuingDownloadStartedAt.removeValue(forKey: currentKey)
      }
    }
    queryTask = task
    await task.value
  }

  func loadMoreIfNeeded(currentItem: CollectionItem) {
    guard canLoadMore, let idx = items.firstIndex(where: { $0.key == currentItem.key }),
      idx >= max(0, items.count - 8)
    else { return }
    Task { await reloadItems(reset: false, keepSelection: true) }
  }

  // MARK: Selection, Inspector & Live Notes/Tags Saving

  func selectItem(_ item: CollectionItem) {
    if selectedItemKey == item.key {
      return
    }
    flushPendingNoteSave()
    selectedItemKey = item.key
    selectedDetail = item
    noteDraft = item.userNotes
    tagsDraft = item.userTags
    noteSaveState = .idle
    Task { await loadDetail(for: item.key, preserveEdits: false) }
  }

  func closeInspector() {
    flushPendingNoteSave()
    selectedItemKey = nil
    selectedDetail = nil
    noteDraft = ""
    tagsDraft = []
    noteSaveState = .idle
  }

  func toggleInspectorFromShortcut() {
    if selectedItemKey != nil {
      closeInspector()
    } else if let first = items.first {
      selectItem(first)
    }
  }

  private func loadDetail(for key: String, preserveEdits: Bool) async {
    loadingDetail = true
    defer { loadingDetail = false }
    guard let payload = try? JSONSerialization.data(withJSONObject: ["key": key]),
      let res = try? await commands.run(["collections-get"], bridge: true, payload: payload)
        as? [String: Any],
      let detail = CollectionItem(res),
      selectedItemKey == key
    else { return }
    selectedDetail = detail
    if !preserveEdits {
      noteDraft = detail.userNotes
      tagsDraft = detail.userTags
    }
    if detail.archived {
      queuingDownloadKeys.remove(key)
    }
  }

  func onNoteDraftChanged() {
    guard let key = selectedItemKey else { return }
    let notesSnapshot = noteDraft
    let tagsSnapshot = tagsDraft
    noteSaveState = .saving
    noteSaveTask?.cancel()
    noteSaveTask = Task { [weak self] in
      try? await Task.sleep(nanoseconds: 500_000_000)
      guard !Task.isCancelled else { return }
      await self?.persistNotes(key: key, notes: notesSnapshot, tags: tagsSnapshot)
    }
  }

  func addTag(_ raw: String) {
    let parts = raw
      .replacingOccurrences(of: "，", with: ",")
      .split(separator: ",")
      .map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }
      .filter { !$0.isEmpty }
    guard !parts.isEmpty, let key = selectedItemKey else { return }
    var changed = false
    for tag in parts where !tagsDraft.contains(tag) {
      tagsDraft.append(tag)
      changed = true
    }
    guard changed else { return }
    noteSaveTask?.cancel()
    let notesSnapshot = noteDraft
    let tagsSnapshot = tagsDraft
    noteSaveState = .saving
    Task { await persistNotes(key: key, notes: notesSnapshot, tags: tagsSnapshot) }
  }

  func removeTag(_ tag: String) {
    guard let key = selectedItemKey else { return }
    tagsDraft.removeAll { $0 == tag }
    noteSaveTask?.cancel()
    let notesSnapshot = noteDraft
    let tagsSnapshot = tagsDraft
    noteSaveState = .saving
    Task { await persistNotes(key: key, notes: notesSnapshot, tags: tagsSnapshot) }
  }

  private func flushPendingNoteSave() {
    guard noteSaveState == .saving, let key = selectedItemKey else { return }
    noteSaveTask?.cancel()
    let notesSnapshot = noteDraft
    let tagsSnapshot = tagsDraft
    Task { await persistNotes(key: key, notes: notesSnapshot, tags: tagsSnapshot) }
  }

  private func persistNotes(key: String, notes: String, tags: [String]) async {
    let body: [String: Any] = [
      "key": key,
      "userNotes": notes,
      "userTags": tags,
    ]
    guard let data = try? JSONSerialization.data(withJSONObject: body) else { return }
    do {
      if let res = try await commands.run(["collections-notes"], bridge: true, payload: data)
        as? [String: Any],
        let updated = CollectionItem(res)
      {
        if let idx = items.firstIndex(where: { $0.key == key }) {
          items[idx].userNotes = updated.userNotes
          items[idx].userTags = updated.userTags
        }
        if selectedItemKey == key {
          selectedDetail?.userNotes = updated.userNotes
          selectedDetail?.userTags = updated.userTags
          noteSaveState = .saved
        }
      } else if selectedItemKey == key {
        noteSaveState = .saved
      }
    } catch {
      if selectedItemKey == key {
        noteSaveState = .failed
      }
    }
  }

  // MARK: Quick Look & Item Actions

  func handleQuickLookShortcut() {
    guard let item = activeSelectedItem ?? items.first else { return }
    if selectedItemKey == nil {
      selectItem(item)
    }
    triggerQuickLook(for: item)
  }

  func triggerQuickLook(for item: CollectionItem) {
    let urls = item.quickLookURLs
    if item.archived && !urls.isEmpty {
      quickPreviewItem = nil
      QuickLookCoordinator.shared.toggle(urls: urls)
    } else {
      if quickPreviewItem?.key == item.key {
        quickPreviewItem = nil
      } else {
        quickPreviewItem = item
      }
    }
  }

  func revealInFinder(_ item: CollectionItem) {
    let urls = item.revealURLs
    guard !urls.isEmpty else { return }
    NSWorkspace.shared.activateFileViewerSelecting(urls)
  }

  func openInBrowser(_ item: CollectionItem) {
    guard !item.sourceUrl.isEmpty else { return }
    onOpenInBrowser?(item.sourceUrl)
  }

  func openVerification(for platform: String) {
    let url: String?
    switch platform {
    case "xiaohongshu":
      url = "https://www.xiaohongshu.com/explore"
    case "bilibili":
      url = "https://space.bilibili.com/"
    case "x":
      url = "https://x.com/i/bookmarks"
    default:
      url = shortcutFor(site: platform)?.url
    }
    onOpenVerification?(platform, url)
  }

  func downloadOriginal(_ item: CollectionItem) async {
    guard !item.archived, !queuingDownloadKeys.contains(item.key) else { return }
    queuingDownloadKeys.insert(item.key)
    queuingDownloadURLs[item.key] = item.sourceUrl
    queuingDownloadStartedAt[item.key] = Date()
    do {
      let data = try JSONSerialization.data(withJSONObject: ["key": item.key])
      _ = try await commands.run(["collections-download"], bridge: true, payload: data)
      onDownloadQueued?()
      onToast?("已加入下载队列", .success, nil, nil)
    } catch {
      queuingDownloadKeys.remove(item.key)
      queuingDownloadURLs.removeValue(forKey: item.key)
      queuingDownloadStartedAt.removeValue(forKey: item.key)
      onToast?(error.localizedDescription, .error, nil, nil)
    }
  }

  func reconcileDownloads(active: [ActiveDownloadItem], failed: [FailedDownloadItem]) {
    guard !queuingDownloadKeys.isEmpty else { return }
    let activeKeys = Set(active.map(\.key))
    let activeUrls = Set(active.compactMap { $0.sourceUrl?.trimmingCharacters(in: .whitespacesAndNewlines) })
    let failedKeys = Set(failed.map(\.key))
    let failedUrls = Set(failed.compactMap { $0.sourceUrl?.trimmingCharacters(in: .whitespacesAndNewlines) })
    let now = Date()

    for key in Array(queuingDownloadKeys) {
      let item = items.first(where: { $0.key == key })
        ?? (selectedDetail?.key == key ? selectedDetail : nil)
      let url = (queuingDownloadURLs[key] ?? item?.sourceUrl ?? "")
        .trimmingCharacters(in: .whitespacesAndNewlines)
      let isArchived = item?.archived ?? false
      let isFailed = failedKeys.contains(key) || (!url.isEmpty && failedUrls.contains(url))
      let isActive = activeKeys.contains(key) || (!url.isEmpty && activeUrls.contains(url))
      let startedAt = queuingDownloadStartedAt[key]
      let expiredWithoutActive =
        !isActive && (startedAt.map { now.timeIntervalSince($0) > 2.5 } ?? true)

      if isArchived || isFailed || expiredWithoutActive {
        queuingDownloadKeys.remove(key)
        queuingDownloadURLs.removeValue(forKey: key)
        queuingDownloadStartedAt.removeValue(forKey: key)
      }
    }
  }

  // MARK: Strict Serial Low-Risk Sync Orchestrator

  func syncAll(force: Bool, silent: Bool = false) async {
    guard !isSyncing else { return }
    isSyncing = true
    defer {
      isSyncing = false
      syncingPlatform = nil
      activeRunner = nil
    }

    await loadDirectory()
    var totalAdded = 0
    var trippedCount = 0

    // Strictly serial across platforms — never concurrent across sites!
    for platform in Self.supportedPlatforms {
      if Task.isCancelled { break }
      let group = orderedPlatforms.first(where: { $0.platform == platform })
      if !force {
        if group?.circuitBroken == true || group?.inCooldown == true {
          continue
        }
      }
      let outcome = await performSinglePlatformSync(
        platform: platform, force: force, mode: "incremental", folder: nil)
      switch outcome {
      case .synced(let added, _):
        totalAdded += added
      case .tripped:
        trippedCount += 1
      case .skippedNotLoggedIn, .cancelled:
        break
      }
      await loadDirectory()
    }

    await reloadItems(reset: true, keepSelection: true)
    if !silent {
      if totalAdded > 0 {
        onToast?("收藏夹同步完成，新增 \(totalAdded) 条", .success, nil, nil)
      } else if trippedCount == 0 {
        onToast?("收藏夹已是最新", .info, nil, nil)
      }
    }
  }

  func syncPlatform(_ platform: String, force: Bool = true) async {
    guard !isSyncing else { return }
    isSyncing = true
    defer {
      isSyncing = false
      syncingPlatform = nil
      activeRunner = nil
    }

    let outcome = await performSinglePlatformSync(
      platform: platform, force: force, mode: "incremental", folder: nil)
    await loadDirectory()
    await reloadItems(reset: true, keepSelection: true)

    switch outcome {
    case .synced(let added, _):
      let label = platformName(platform)
      onToast?(
        added > 0 ? "\(label) 新增 \(added) 条收藏" : "\(label) 收藏已是最新",
        added > 0 ? .success : .info, nil, nil)
    case .tripped(_, let message):
      onToast?(message, .warning, nil, nil)
    case .skippedNotLoggedIn, .cancelled:
      break
    }
  }

  func resetAndSync(platform: String) async {
    guard !isSyncing else { return }
    if let data = try? JSONSerialization.data(withJSONObject: ["platform": platform]) {
      _ = try? await commands.run(["collections-reset"], bridge: true, payload: data)
    }
    await loadDirectory()
    await syncPlatform(platform, force: true)
  }

  func backfillFolder(platform: String, folder: CollectionFolder) async {
    guard !isSyncing else { return }
    isSyncing = true
    defer {
      isSyncing = false
      syncingPlatform = nil
      activeRunner = nil
    }

    let outcome = await performSinglePlatformSync(
      platform: platform, force: true, mode: "backfill", folder: folder)
    await loadDirectory()
    await reloadItems(reset: true, keepSelection: true)

    switch outcome {
    case .synced(let added, _):
      onToast?(
        added > 0 ? "「\(folder.name)」补录了 \(added) 条历史收藏" : "「\(folder.name)」暂无更多历史收藏",
        added > 0 ? .success : .info, nil, nil)
    case .tripped(_, let message):
      onToast?(message, .warning, nil, nil)
    case .skippedNotLoggedIn, .cancelled:
      break
    }
  }

  private func performSinglePlatformSync(
    platform: String,
    force: Bool,
    mode: String,
    folder: CollectionFolder?
  ) async -> SyncRunOutcome {
    syncingPlatform = platform

    if platform == "bilibili" {
      if !force, !(await hasSessionCookie(for: "bilibili")) {
        return .skippedNotLoggedIn
      }
      return await syncBilibiliViaRPC(force: force, mode: mode, folderId: folder?.folderId)
    }

    // Pre-flight cookie check before spinning up offscreen WebKit for Xiaohongshu / X
    let hasCookie = await hasSessionCookie(for: platform)
    if !hasCookie {
      if force {
        let payload: [String: Any] = [
          "platform": platform,
          "reason": "login_required",
          "message": "请先在内置浏览器登录 \(platformName(platform)) 后再同步",
        ]
        if let data = try? JSONSerialization.data(withJSONObject: payload) {
          _ = try? await commands.run(["collections-fail"], bridge: true, payload: data)
        }
        return .tripped(
          reason: "login_required", message: "请先在内置浏览器登录 \(platformName(platform))")
      }
      return .skippedNotLoggedIn
    }

    let maxPages = mode == "backfill" ? 8 : 8
    let runner = WebKitCollectionSyncRunner(
      platform: platform,
      mode: mode,
      maxPages: maxPages,
      folderUrl: folder?.url,
      folderId: folder?.folderId,
      folderName: folder?.name,
      backfillCursor: folder?.backfillCursor,
      commands: commands)
    activeRunner = runner
    let outcome = await runner.run()
    activeRunner = nil
    return outcome
  }

  private func syncBilibiliViaRPC(force: Bool, mode: String, folderId: String?) async
    -> SyncRunOutcome
  {
    var params: [String: Any] = [
      "force": force,
      "mode": mode,
      "maxPages": mode == "backfill" ? 5 : 5,
    ]
    if let folderId, !folderId.isEmpty { params["folderId"] = folderId }
    guard let data = try? JSONSerialization.data(withJSONObject: params) else {
      return .cancelled
    }
    do {
      guard let res = try await commands.run(
        ["collections-sync-bilibili"], bridge: true, payload: data) as? [String: Any]
      else {
        return .synced(added: 0, pages: 0)
      }
      let ok = (res["ok"] as? Bool) ?? true
      let broken = (res["circuitBroken"] as? Bool) ?? false
      if !ok || broken {
        let reason = (res["reason"] as? String) ?? "auth_required"
        let msg = (res["message"] as? String) ?? "B站同步受限，已暂停"
        return .tripped(reason: reason, message: msg)
      }
      let added = (res["added"] as? NSNumber)?.intValue ?? 0
      let pages =
        (res["pagesRead"] as? NSNumber)?.intValue
        ?? (res["pages"] as? NSNumber)?.intValue
        ?? 0
      return .synced(added: added, pages: pages)
    } catch {
      let failure = error as? FetchyFailure
      return .tripped(
        reason: failure?.code ?? "network_error",
        message: error.localizedDescription)
    }
  }

  private func hasSessionCookie(for platform: String) async -> Bool {
    let rows = await AccountStatusInspector.loadAll()
    return rows.first(where: { $0.site == platform })?.isLoggedIn ?? false
  }
}

// MARK: - Three-Column Native Collections Workspace

struct CollectionsView: View {
  @EnvironmentObject var app: AppState
  @ObservedObject var model: CollectionsModel

  @State private var expandedPlatforms: Set<String> = ["xiaohongshu", "bilibili", "x"]
  @FocusState private var searchFocused: Bool

  var body: some View {
    HStack(spacing: 0) {
      // Left Column (~220pt sidebar)
      sidebarColumn
        .frame(width: 220)
        .background(Color(nsColor: .controlBackgroundColor).opacity(0.65))

      Divider()

      // Center Column (Inspiration Stream)
      centerColumn
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(Color(nsColor: .windowBackgroundColor))

      // Right Column (On-Demand Detail Inspector — collapsed by default!)
      if let item = model.activeSelectedItem {
        Divider()
        CollectionInspectorView(
          item: item,
          model: model,
          onClose: {
            withAnimation(.snappy(duration: 0.2)) {
              model.closeInspector()
            }
          }
        )
        .frame(width: 320)
        .transition(.move(edge: .trailing).combined(with: .opacity))
      }
    }
    .animation(.snappy(duration: 0.2), value: model.selectedItemKey != nil)
    .onChange(of: app.pane) { _, next in
      if next == .collections {
        Task { await model.loadDirectory() }
      }
    }
    .onChange(of: app.downloads.revision) { _, _ in
      model.reconcileDownloads(active: app.downloads.active, failed: app.downloads.failed)
    }
    .onChange(of: app.focusSearchToken) { _, _ in
      guard app.pane == .collections else { return }
      searchFocused = true
    }
    .onChange(of: app.quickLookToken) { _, _ in
      guard app.pane == .collections else { return }
      model.handleQuickLookShortcut()
    }
    .onChange(of: app.toggleInspectorToken) { _, _ in
      guard app.pane == .collections else { return }
      withAnimation(.snappy(duration: 0.2)) {
        model.toggleInspectorFromShortcut()
      }
    }
    .sheet(item: $model.quickPreviewItem) { item in
      CollectionQuickPreviewSheet(item: item, model: model)
    }
  }

  // MARK: Left Column Sidebar

  private var sidebarColumn: some View {
    VStack(spacing: 0) {
      ScrollView {
        VStack(alignment: .leading, spacing: 14) {
          // Pinned views
          VStack(spacing: 2) {
            sidebarRow(
              title: "全部收藏",
              symbol: "tray.full",
              count: model.totalItems,
              selected: model.selection == .all
            ) {
              model.selectScope(.all)
            }

            sidebarRow(
              title: "最近新增",
              symbol: "clock",
              count: model.recentCount,
              selected: model.selection == .recent
            ) {
              model.selectScope(.recent)
            }
          }

          // Platform groups
          VStack(alignment: .leading, spacing: 6) {
            HStack {
              Text("平台收藏")
                .font(.caption.weight(.semibold))
                .foregroundStyle(.secondary)
              Spacer()
            }
            .padding(.horizontal, 8)

            VStack(spacing: 3) {
              ForEach(model.orderedPlatforms) { group in
                platformSidebarSection(group)
              }
            }
          }
        }
        .padding(.horizontal, 10)
        .padding(.vertical, 12)
      }

      Divider()

      // Subtle footer sync bar
      HStack(spacing: 8) {
        Button {
          Task { await model.syncAll(force: true) }
        } label: {
          HStack(spacing: 6) {
            if model.isSyncing {
              ProgressView().controlSize(.mini)
              Text(
                model.syncingPlatform.map { "同步 \(platformName($0))…" } ?? "同步中…"
              )
              .lineLimit(1)
            } else {
              Image(systemName: "arrow.triangle.2.circlepath")
              Text("全部同步")
            }
          }
          .font(.caption.weight(.medium))
          .frame(maxWidth: .infinity)
        }
        .buttonStyle(.bordered)
        .controlSize(.small)
        .disabled(model.isSyncing)
      }
      .padding(.horizontal, 10)
      .padding(.vertical, 9)
    }
  }

  @ViewBuilder
  private func sidebarRow(
    title: String, symbol: String, count: Int, selected: Bool, action: @escaping () -> Void
  ) -> some View {
    Button(action: action) {
      HStack(spacing: 8) {
        Image(systemName: symbol)
          .font(.callout)
          .foregroundStyle(selected ? fetchyAccent : .secondary)
          .frame(width: 18)
        Text(title)
          .font(.callout.weight(selected ? .semibold : .regular))
          .lineLimit(1)
        Spacer(minLength: 4)
        if count > 0 {
          Text("\(count)")
            .font(.caption2.monospacedDigit())
            .foregroundStyle(selected ? fetchyAccent : .secondary)
        }
      }
      .padding(.horizontal, 8)
      .padding(.vertical, 6)
      .background(
        RoundedRectangle(cornerRadius: 7, style: .continuous)
          .fill(selected ? fetchyAccent.opacity(0.12) : Color.clear)
      )
      .contentShape(Rectangle())
    }
    .buttonStyle(.plain)
  }

  @ViewBuilder
  private func platformSidebarSection(_ group: CollectionPlatformGroup) -> some View {
    let isExpanded = expandedPlatforms.contains(group.platform)
    let isSelected = model.selection == .platform(group.platform)
    let isSyncingThis = model.syncingPlatform == group.platform

    VStack(spacing: 2) {
      PlatformSidebarRow(
        group: group,
        isExpanded: isExpanded,
        isSelected: isSelected,
        isSyncingThis: isSyncingThis,
        syncDisabled: model.isSyncing,
        onToggleExpand: {
          if isExpanded {
            expandedPlatforms.remove(group.platform)
          } else {
            expandedPlatforms.insert(group.platform)
          }
        },
        onSelect: {
          model.selectScope(.platform(group.platform))
        },
        onSync: {
          Task { await model.syncPlatform(group.platform, force: true) }
        },
        onOpenBrowser: {
          model.openVerification(for: group.platform)
        },
        onResetAndSync: {
          Task { await model.resetAndSync(platform: group.platform) }
        })

      if isExpanded && !group.folders.isEmpty {
        VStack(spacing: 1) {
          ForEach(group.folders) { folder in
            let folderSelected =
              model.selection == .folder(platform: group.platform, folderKey: folder.key)
            FolderSidebarRow(
              folder: folder,
              selected: folderSelected,
              syncDisabled: model.isSyncing,
              onSelect: {
                model.selectScope(.folder(platform: group.platform, folderKey: folder.key))
              },
              onBackfill: {
                Task { await model.backfillFolder(platform: group.platform, folder: folder) }
              })
          }
        }
        .padding(.leading, 18)
      }
    }
  }

  // MARK: Center Column

  private var centerColumn: some View {
    VStack(spacing: 0) {
      // Non-intrusive slim risk/auth banner (never modal!)
      if let alertGroup = model.bannerPlatform {
        slimRiskBanner(alertGroup)
        Divider()
      }

      // Single-row top toolbar
      topToolbar
      Divider()

      // Main stream body
      if !model.hasLoaded && model.items.isEmpty {
        ProgressView("正在加载收藏夹…")
          .frame(maxWidth: .infinity, maxHeight: .infinity)
      } else if model.items.isEmpty {
        emptyStreamState
      } else {
        ScrollView {
          VStack(alignment: .leading, spacing: 14) {
            if model.viewMode == .grid {
              gridStream
            } else {
              listStream
            }

            if model.loadingMore {
              HStack(spacing: 8) {
                ProgressView().controlSize(.small)
                Text("正在加载更多…").font(.caption).foregroundStyle(.secondary)
              }
              .frame(maxWidth: .infinity)
              .padding(.vertical, 8)
            } else if model.canLoadMore {
              Button("加载更多") {
                Task { await model.reloadItems(reset: false, keepSelection: true) }
              }
              .buttonStyle(.bordered)
              .controlSize(.small)
              .frame(maxWidth: .infinity)
              .padding(.vertical, 6)
            }
          }
          .padding(18)
        }
      }
    }
  }

  private func slimRiskBanner(_ group: CollectionPlatformGroup) -> some View {
    HStack(spacing: 10) {
      Circle()
        .fill(Color.orange)
        .frame(width: 7, height: 7)
      Text(group.bannerTitle)
        .font(.caption.weight(.medium))
        .foregroundStyle(.primary)
        .lineLimit(1)
      Spacer(minLength: 8)
      Button("去浏览器验证") {
        model.openVerification(for: group.platform)
      }
      .buttonStyle(.borderedProminent)
      .tint(.orange)
      .controlSize(.mini)

      Button("重新同步") {
        Task { await model.resetAndSync(platform: group.platform) }
      }
      .buttonStyle(.bordered)
      .controlSize(.mini)
      .disabled(model.isSyncing)
    }
    .padding(.horizontal, 16)
    .padding(.vertical, 8)
    .background(Color.orange.opacity(0.11))
  }

  private var activeBackfillTarget: (platform: String, folder: CollectionFolder)? {
    switch model.selection {
    case .folder(let platform, let folderKey):
      if let group = model.platforms.first(where: { $0.platform == platform }),
        let folder = group.folders.first(where: { $0.key == folderKey }),
        folder.canBackfill
      {
        return (platform, folder)
      }
      return nil
    case .platform(let platform):
      if let group = model.platforms.first(where: { $0.platform == platform }),
        let folder = group.folders.first(where: { $0.canBackfill })
      {
        return (platform, folder)
      }
      return nil
    case .all, .recent:
      return nil
    }
  }

  private var topToolbar: some View {
    HStack(spacing: 10) {
      // Search field
      HStack(spacing: 6) {
        Image(systemName: "magnifyingglass")
          .font(.caption)
          .foregroundStyle(.secondary)
        TextField("搜索标题、正文、作者或笔记…", text: $model.searchText)
          .textFieldStyle(.plain)
          .font(.callout)
          .focused($searchFocused)
          .onChange(of: model.searchText) { _, _ in
            model.onSearchTextChanged()
          }
        if !model.searchText.isEmpty {
          Button {
            model.searchText = ""
            model.onSearchTextChanged()
          } label: {
            Image(systemName: "xmark.circle.fill")
              .font(.caption)
              .foregroundStyle(.tertiary)
          }
          .buttonStyle(.plain)
        }
      }
      .padding(.horizontal, 9)
      .padding(.vertical, 5)
      .frame(minWidth: 180, maxWidth: 280)
      .background(
        RoundedRectangle(cornerRadius: 7, style: .continuous)
          .fill(Color(nsColor: .controlBackgroundColor))
          .overlay(
            RoundedRectangle(cornerRadius: 7, style: .continuous)
              .strokeBorder(Color.primary.opacity(0.08), lineWidth: 1)
          )
      )

      // Content type capsule pills
      HStack(spacing: 4) {
        ForEach(CollectionKindFilter.allCases) { kind in
          let active = model.kindFilter == kind
          Button {
            model.selectKind(kind)
          } label: {
            Text(kind.title)
              .font(.caption.weight(active ? .semibold : .regular))
              .foregroundStyle(active ? fetchyAccent : .secondary)
              .padding(.horizontal, 9)
              .padding(.vertical, 4)
              .background(
                Capsule().fill(active ? fetchyAccent.opacity(0.13) : Color.primary.opacity(0.05))
              )
          }
          .buttonStyle(.plain)
        }
      }

      Spacer(minLength: 6)

      // View mode segmented control (Grid / List + disabled Whiteboard placeholder)
      HStack(spacing: 2) {
        viewModeButton(title: "网格", symbol: "square.grid.2x2", active: model.viewMode == .grid) {
          model.viewMode = .grid
        }
        viewModeButton(title: "列表", symbol: "list.bullet", active: model.viewMode == .list) {
          model.viewMode = .list
        }
        Button {} label: {
          HStack(spacing: 3) {
            Image(systemName: "rectangle.on.rectangle.angled")
              .font(.caption2)
            Text("白板")
              .font(.caption2)
          }
          .foregroundStyle(.tertiary)
          .padding(.horizontal, 7)
          .padding(.vertical, 4)
        }
        .buttonStyle(.plain)
        .disabled(true)
        .help("灵感白板（下一阶段）")
      }
      .padding(2)
      .background(
        RoundedRectangle(cornerRadius: 7, style: .continuous)
          .fill(Color.primary.opacity(0.055))
      )

      // Load more historical pages button when the active folder has a saved backfill cursor
      if let backfillTarget = activeBackfillTarget {
        Button {
          Task {
            await model.backfillFolder(platform: backfillTarget.platform, folder: backfillTarget.folder)
          }
        } label: {
          HStack(spacing: 4) {
            if model.isSyncing && model.syncingPlatform == backfillTarget.platform {
              ProgressView().controlSize(.mini)
            } else {
              Image(systemName: "clock.arrow.circlepath")
                .font(.caption)
            }
            Text("加载更多历史")
              .font(.caption.weight(.medium))
          }
        }
        .buttonStyle(.bordered)
        .controlSize(.small)
        .disabled(model.isSyncing)
        .help("继续补录「\(backfillTarget.folder.name)」的历史收藏")
      }

      // Sync All button
      Button {
        Task { await model.syncAll(force: true) }
      } label: {
        HStack(spacing: 5) {
          if model.isSyncing {
            ProgressView().controlSize(.mini)
          } else {
            Image(systemName: "arrow.triangle.2.circlepath")
              .font(.caption)
          }
          Text("全部同步")
            .font(.caption.weight(.medium))
        }
      }
      .buttonStyle(.bordered)
      .controlSize(.small)
      .disabled(model.isSyncing)
    }
    .padding(.horizontal, 16)
    .padding(.vertical, 10)
  }

  private func viewModeButton(
    title: String, symbol: String, active: Bool, action: @escaping () -> Void
  ) -> some View {
    Button(action: action) {
      HStack(spacing: 3) {
        Image(systemName: symbol)
          .font(.caption2.weight(active ? .semibold : .regular))
        Text(title)
          .font(.caption2.weight(active ? .semibold : .regular))
      }
      .foregroundStyle(active ? fetchyAccent : .secondary)
      .padding(.horizontal, 7)
      .padding(.vertical, 4)
      .background {
        if active {
          RoundedRectangle(cornerRadius: 5, style: .continuous)
            .fill(Color(nsColor: .controlBackgroundColor))
            .shadow(color: .black.opacity(0.06), radius: 1, y: 0.5)
        }
      }
    }
    .buttonStyle(.plain)
  }

  // MARK: Grid & List Streams

  private var gridStream: some View {
    LazyVGrid(
      columns: [GridItem(.adaptive(minimum: 220, maximum: 280), spacing: 14)],
      spacing: 14
    ) {
      ForEach(model.items) { item in
        CollectionGridCard(
          item: item,
          selected: model.selectedItemKey == item.key
        )
        .onTapGesture {
          withAnimation(.snappy(duration: 0.2)) {
            model.selectItem(item)
          }
        }
        .onAppear {
          model.loadMoreIfNeeded(currentItem: item)
        }
        .contextMenu {
          itemContextMenu(item)
        }
      }
    }
  }

  private var listStream: some View {
    LazyVStack(spacing: 7) {
      ForEach(model.items) { item in
        CollectionListRow(
          item: item,
          selected: model.selectedItemKey == item.key
        )
        .onTapGesture {
          withAnimation(.snappy(duration: 0.2)) {
            model.selectItem(item)
          }
        }
        .onAppear {
          model.loadMoreIfNeeded(currentItem: item)
        }
        .contextMenu {
          itemContextMenu(item)
        }
      }
    }
  }

  @ViewBuilder
  private func itemContextMenu(_ item: CollectionItem) -> some View {
    Button("快速查看 (Space)") {
      model.selectItem(item)
      model.triggerQuickLook(for: item)
    }
    Button("在浏览器打开原帖") {
      model.openInBrowser(item)
    }
    Divider()
    if item.archived {
      Button("在访达中显示") {
        model.revealInFinder(item)
      }
    } else {
      Button("下载原件") {
        Task { await model.downloadOriginal(item) }
      }
    }
  }

  private var emptyStreamState: some View {
    VStack(spacing: 12) {
      Image(
        systemName: model.searchText.isEmpty && model.kindFilter == .all
          ? "bookmark.square" : "magnifyingglass"
      )
      .font(.system(size: 32, weight: .light))
      .foregroundStyle(.tertiary)

      if !model.searchText.isEmpty || model.kindFilter != .all {
        Text("没有匹配的收藏")
          .font(.headline)
        Button("清除筛选") {
          model.clearFilters()
        }
        .buttonStyle(.bordered)
        .controlSize(.small)
      } else {
        Text("暂无已同步的收藏")
          .font(.headline)
        HStack(spacing: 10) {
          Button("立即同步") {
            if let focused = model.selection.selectedPlatform {
              Task { await model.syncPlatform(focused, force: true) }
            } else {
              Task { await model.syncAll(force: true) }
            }
          }
          .buttonStyle(.borderedProminent)
          .controlSize(.small)
          .disabled(model.isSyncing)

          if let focused = model.selection.selectedPlatform {
            Button("去浏览器查看") {
              model.openVerification(for: focused)
            }
            .buttonStyle(.bordered)
            .controlSize(.small)
          }
        }
      }
    }
    .frame(maxWidth: .infinity, maxHeight: .infinity)
  }
}

// MARK: - Sidebar Subviews

private struct PlatformSidebarRow: View {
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
        ProgressView()
          .controlSize(.mini)
          .scaleEffect(0.65)
          .frame(width: 9, height: 9)
      } else {
        Circle()
          .fill(statusDotColor)
          .frame(width: 7, height: 7)
          .frame(width: 9, height: 9)
      }

      Text(group.label)
        .font(.callout.weight(isSelected ? .semibold : .medium))
        .lineLimit(1)

      Spacer(minLength: 4)

      if hovering && !isSyncingThis {
        Button(action: onSync) {
          Image(systemName: "arrow.clockwise")
            .font(.caption2.weight(.medium))
            .foregroundStyle(.secondary)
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
    .padding(.vertical, 6)
    .background(
      RoundedRectangle(cornerRadius: 7, style: .continuous)
        .fill(
          isSelected
            ? fetchyAccent.opacity(0.12)
            : (hovering ? Color.primary.opacity(0.045) : Color.clear))
    )
    .contentShape(Rectangle())
    .onHover { hovering = $0 }
    .onTapGesture(perform: onSelect)
    .contextMenu {
      Button("同步 \(group.label)", action: onSync)
        .disabled(syncDisabled)
      Button("在浏览器打开收藏页", action: onOpenBrowser)
      if group.needsAttention {
        Divider()
        Button("重置状态并重新同步", action: onResetAndSync)
          .disabled(syncDisabled)
      }
    }
  }
}

private struct FolderSidebarRow: View {
  let folder: CollectionFolder
  let selected: Bool
  let syncDisabled: Bool
  let onSelect: () -> Void
  let onBackfill: () -> Void

  @State private var hovering = false

  var body: some View {
    HStack(spacing: 6) {
      Image(systemName: "folder")
        .font(.caption)
        .foregroundStyle(selected ? fetchyAccent : .secondary)
      Text(folder.name)
        .font(.caption.weight(selected ? .semibold : .regular))
        .lineLimit(1)
      Spacer(minLength: 4)
      if hovering && folder.canBackfill {
        Button("补录历史", action: onBackfill)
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
    .padding(.vertical, 5)
    .background(
      RoundedRectangle(cornerRadius: 6, style: .continuous)
        .fill(
          selected
            ? fetchyAccent.opacity(0.11)
            : (hovering ? Color.primary.opacity(0.04) : Color.clear))
    )
    .contentShape(Rectangle())
    .onHover { hovering = $0 }
    .onTapGesture(perform: onSelect)
    .contextMenu {
      if folder.canBackfill {
        Button("补录历史", action: onBackfill)
          .disabled(syncDisabled)
      }
    }
  }
}

// MARK: - Grid Cards (Media Card + Pure-Text Editorial Card)

private struct CollectionGridCard: View {
  let item: CollectionItem
  let selected: Bool
  @State private var hovering = false

  var body: some View {
    Group {
      if item.hasCover {
        mediaCard
      } else {
        editorialTextCard
      }
    }
    .contentShape(RoundedRectangle(cornerRadius: 12, style: .continuous))
    .onHover { hovering = $0 }
  }

  private var mediaCard: some View {
    VStack(alignment: .leading, spacing: 8) {
      Color.clear
        .aspectRatio(16 / 10, contentMode: .fit)
        .overlay {
          CollectionCoverView(
            coverPath: item.coverPath,
            coverUrl: item.coverUrl,
            platform: item.platform,
            kind: item.kind)
        }
        .clipShape(RoundedRectangle(cornerRadius: 8, style: .continuous))
        .overlay {
          RoundedRectangle(cornerRadius: 8, style: .continuous)
            .strokeBorder(
              selected ? fetchyAccent : Color.primary.opacity(0.08),
              lineWidth: selected ? 2 : 1)
        }
        .overlay(alignment: .topLeading) {
          Text("\(platformName(item.platform)) · \(item.kindLabel)")
            .font(.system(size: 10, weight: .semibold))
            .foregroundStyle(.white)
            .padding(.horizontal, 6)
            .padding(.vertical, 3)
            .background(Capsule().fill(Color.black.opacity(0.58)))
            .padding(6)
        }
        .overlay(alignment: .topTrailing) {
          if item.archived {
            Image(systemName: "checkmark.circle.fill")
              .symbolRenderingMode(.palette)
              .foregroundStyle(.white, .green)
              .font(.callout)
              .padding(6)
              .help("已下载离线原件")
          }
        }

      VStack(alignment: .leading, spacing: 3) {
        Text(item.displayTitle)
          .font(.callout.weight(.medium))
          .lineLimit(2, reservesSpace: true)
        HStack(spacing: 4) {
          Text(item.metaLine)
            .font(.caption)
            .foregroundStyle(.secondary)
            .lineLimit(1)
          Spacer(minLength: 2)
          if !item.userNotes.isEmpty || !item.userTags.isEmpty {
            Image(systemName: "note.text")
              .font(.caption2)
              .foregroundStyle(fetchyAccent.opacity(0.8))
          }
        }
      }
      .padding(.horizontal, 2)
    }
    .padding(7)
    .background(
      RoundedRectangle(cornerRadius: 12, style: .continuous)
        .fill(
          selected
            ? fetchyAccent.opacity(0.10)
            : (hovering ? Color.primary.opacity(0.045) : Color.clear))
    )
  }

  /// Editorial text card for pure-text X tweets / no-cover items — zero gray image placeholders.
  private var editorialTextCard: some View {
    VStack(alignment: .leading, spacing: 10) {
      HStack(spacing: 6) {
        Text("\(platformName(item.platform)) · \(item.kindLabel)")
          .font(.system(size: 10, weight: .semibold))
          .foregroundStyle(fetchyAccent)
          .padding(.horizontal, 7)
          .padding(.vertical, 2.5)
          .background(Capsule().fill(fetchyAccent.opacity(0.11)))

        Spacer()

        if item.archived {
          Image(systemName: "checkmark.circle.fill")
            .symbolRenderingMode(.palette)
            .foregroundStyle(.white, .green)
            .font(.callout)
            .help("已下载离线原件")
        }
      }

      Text(item.summary.isEmpty ? item.displayTitle : item.summary)
        .font(.callout)
        .lineSpacing(3)
        .foregroundStyle(.primary)
        .lineLimit(4)
        .multilineTextAlignment(.leading)
        .frame(maxWidth: .infinity, minHeight: 74, alignment: .topLeading)

      Spacer(minLength: 2)

      HStack(spacing: 6) {
        Text(item.metaLine)
          .font(.caption)
          .foregroundStyle(.secondary)
          .lineLimit(1)
        Spacer(minLength: 2)
        if !item.userTags.isEmpty {
          Text("#\(item.userTags[0])")
            .font(.caption2)
            .foregroundStyle(fetchyAccent)
            .lineLimit(1)
        } else if !item.userNotes.isEmpty {
          Image(systemName: "note.text")
            .font(.caption2)
            .foregroundStyle(fetchyAccent.opacity(0.8))
        }
      }
    }
    .padding(12)
    .frame(maxWidth: .infinity, minHeight: 168, alignment: .topLeading)
    .background(
      RoundedRectangle(cornerRadius: 12, style: .continuous)
        .fill(
          selected
            ? fetchyAccent.opacity(0.09)
            : Color(nsColor: .controlBackgroundColor))
        .overlay(
          RoundedRectangle(cornerRadius: 12, style: .continuous)
            .strokeBorder(
              selected
                ? fetchyAccent
                : (hovering ? Color.primary.opacity(0.16) : Color.primary.opacity(0.08)),
              lineWidth: selected ? 1.8 : 1)
        )
    )
  }
}

// MARK: - List Row

private struct CollectionListRow: View {
  let item: CollectionItem
  let selected: Bool
  @State private var hovering = false

  var body: some View {
    HStack(spacing: 12) {
      if item.hasCover {
        Color.clear
          .frame(width: 68, height: 42)
          .overlay {
            CollectionCoverView(
              coverPath: item.coverPath,
              coverUrl: item.coverUrl,
              platform: item.platform,
              kind: item.kind,
              symbolFont: .callout)
          }
          .clipShape(RoundedRectangle(cornerRadius: 6, style: .continuous))
          .overlay {
            RoundedRectangle(cornerRadius: 6, style: .continuous)
              .strokeBorder(Color.primary.opacity(0.08), lineWidth: 0.75)
          }
      } else {
        RoundedRectangle(cornerRadius: 6, style: .continuous)
          .fill(fetchyAccent.opacity(0.09))
          .frame(width: 42, height: 42)
          .overlay {
            Image(systemName: item.kind == "article" ? "doc.richtext" : "text.quote")
              .font(.callout)
              .foregroundStyle(fetchyAccent)
          }
      }

      VStack(alignment: .leading, spacing: 4) {
        HStack(spacing: 6) {
          Text(item.displayTitle)
            .font(.callout.weight(.medium))
            .lineLimit(1)
          if item.archived {
            Image(systemName: "checkmark.circle.fill")
              .font(.caption)
              .foregroundStyle(.green)
              .help("已下载离线原件")
          }
        }

        HStack(spacing: 6) {
          Text(platformName(item.platform))
            .font(.caption2.weight(.semibold))
            .foregroundStyle(fetchyAccent)
            .padding(.horizontal, 6)
            .padding(.vertical, 1)
            .background(Capsule().fill(fetchyAccent.opacity(0.12)))

          if !item.displayAuthor.isEmpty {
            Text(item.displayAuthor)
              .font(.caption)
              .foregroundStyle(.secondary)
              .lineLimit(1)
          }

          if let folder = item.folders.first {
            Text(folder.name)
              .font(.caption2)
              .foregroundStyle(.secondary)
              .padding(.horizontal, 6)
              .padding(.vertical, 1)
              .background(Capsule().fill(Color.primary.opacity(0.05)))
              .lineLimit(1)
          }

          ForEach(item.userTags.prefix(2), id: \.self) { tag in
            Text("#\(tag)")
              .font(.caption2)
              .foregroundStyle(fetchyAccent)
              .lineLimit(1)
          }
        }
      }

      Spacer(minLength: 8)

      if !item.relativeDateText.isEmpty {
        Text(item.relativeDateText)
          .font(.caption)
          .foregroundStyle(.tertiary)
          .monospacedDigit()
      }
    }
    .padding(.horizontal, 10)
    .padding(.vertical, 8)
    .background(
      RoundedRectangle(cornerRadius: 9, style: .continuous)
        .fill(
          selected
            ? fetchyAccent.opacity(0.11)
            : (hovering ? Color.primary.opacity(0.045) : Color(nsColor: .controlBackgroundColor)))
        .overlay(
          RoundedRectangle(cornerRadius: 9, style: .continuous)
            .strokeBorder(
              selected ? fetchyAccent : Color.primary.opacity(0.06),
              lineWidth: selected ? 1.5 : 1)
        )
    )
    .contentShape(RoundedRectangle(cornerRadius: 9, style: .continuous))
    .onHover { hovering = $0 }
  }
}

// MARK: - Right Column Detail Inspector (On-Demand, Live Notes & Tags, 2 Footer Actions)

private struct CollectionInspectorView: View {
  let item: CollectionItem
  @ObservedObject var model: CollectionsModel
  let onClose: () -> Void

  @State private var newTagInput = ""

  private var isQueuing: Bool {
    model.queuingDownloadKeys.contains(item.key)
  }

  var body: some View {
    VStack(spacing: 0) {
      // Header
      HStack(spacing: 8) {
        Text("详情")
          .font(.callout.weight(.semibold))
        Spacer()
        if item.archived {
          Label("已离线", systemImage: "checkmark.circle.fill")
            .font(.caption2.weight(.medium))
            .foregroundStyle(.green)
        }
        Button(action: onClose) {
          Image(systemName: "xmark")
            .font(.caption.weight(.semibold))
            .foregroundStyle(.secondary)
            .frame(width: 22, height: 22)
            .background(Circle().fill(Color.primary.opacity(0.06)))
        }
        .buttonStyle(.plain)
        .help("关闭详情 (⌘I)")
      }
      .padding(.horizontal, 14)
      .padding(.vertical, 10)

      Divider()

      // Scrollable Detail Content
      ScrollView {
        VStack(alignment: .leading, spacing: 14) {
          if item.hasCover {
            Color.clear
              .aspectRatio(16 / 10, contentMode: .fit)
              .overlay {
                CollectionCoverView(
                  coverPath: item.coverPath,
                  coverUrl: item.coverUrl,
                  platform: item.platform,
                  kind: item.kind)
              }
              .clipShape(RoundedRectangle(cornerRadius: 10, style: .continuous))
              .overlay {
                RoundedRectangle(cornerRadius: 10, style: .continuous)
                  .strokeBorder(Color.primary.opacity(0.08), lineWidth: 1)
              }
              .onTapGesture {
                model.triggerQuickLook(for: item)
              }
          }

          // Title & metadata
          VStack(alignment: .leading, spacing: 6) {
            Text(item.displayTitle)
              .font(.headline)
              .textSelection(.enabled)
              .fixedSize(horizontal: false, vertical: true)

            HStack(spacing: 6) {
              Text(platformName(item.platform))
                .font(.caption2.weight(.semibold))
                .foregroundStyle(fetchyAccent)
                .padding(.horizontal, 7)
                .padding(.vertical, 2)
                .background(Capsule().fill(fetchyAccent.opacity(0.12)))

              Text(item.kindLabel)
                .font(.caption2.weight(.medium))
                .foregroundStyle(.secondary)
                .padding(.horizontal, 7)
                .padding(.vertical, 2)
                .background(Capsule().fill(Color.primary.opacity(0.06)))

              if !item.relativeDateText.isEmpty {
                Text(item.relativeDateText)
                  .font(.caption2)
                  .foregroundStyle(.secondary)
              }
            }

            if !item.displayAuthor.isEmpty {
              Label(item.displayAuthor, systemImage: "person")
                .font(.caption)
                .foregroundStyle(.secondary)
                .textSelection(.enabled)
            }

            if !item.folders.isEmpty {
              ScrollView(.horizontal, showsIndicators: false) {
                HStack(spacing: 5) {
                  ForEach(item.folders) { folder in
                    Label(folder.name, systemImage: "folder")
                      .font(.caption2)
                      .foregroundStyle(.secondary)
                      .padding(.horizontal, 7)
                      .padding(.vertical, 2)
                      .background(Capsule().fill(Color.primary.opacity(0.055)))
                  }
                }
              }
            }
          }

          // Summary or Archived Full Body
          if !item.displayBodyText.isEmpty && item.displayBodyText != item.displayTitle {
            Divider()
            VStack(alignment: .leading, spacing: 6) {
              Text(item.archivedBody != nil ? "离线正文" : "摘要")
                .font(.caption.weight(.semibold))
                .foregroundStyle(.secondary)
              Text(item.displayBodyText)
                .font(.callout)
                .lineSpacing(3)
                .foregroundStyle(.primary.opacity(0.9))
                .textSelection(.enabled)
                .fixedSize(horizontal: false, vertical: true)
            }
          }

          Divider()

          // Minimalist Notes Editor (live debounced save to SQLite)
          VStack(alignment: .leading, spacing: 6) {
            HStack {
              Text("我的笔记")
                .font(.caption.weight(.semibold))
                .foregroundStyle(.secondary)
              Spacer()
              switch model.noteSaveState {
              case .saving:
                Text("保存中…")
                  .font(.caption2)
                  .foregroundStyle(.tertiary)
              case .saved:
                Text("已保存")
                  .font(.caption2)
                  .foregroundStyle(.green)
              case .failed:
                Text("保存失败")
                  .font(.caption2)
                  .foregroundStyle(.orange)
              case .idle:
                EmptyView()
              }
            }

            ZStack(alignment: .topLeading) {
              if model.noteDraft.isEmpty {
                Text("写下灵感、摘录或备忘…")
                  .font(.callout)
                  .foregroundStyle(.tertiary)
                  .padding(.horizontal, 8)
                  .padding(.vertical, 7)
                  .allowsHitTesting(false)
              }
              TextEditor(text: $model.noteDraft)
                .font(.callout)
                .scrollContentBackground(.hidden)
                .padding(.horizontal, 4)
                .padding(.vertical, 4)
                .frame(minHeight: 86, maxHeight: 160)
                .onChange(of: model.noteDraft) { _, _ in
                  model.onNoteDraftChanged()
                }
            }
            .background(
              RoundedRectangle(cornerRadius: 8, style: .continuous)
                .fill(Color(nsColor: .controlBackgroundColor))
                .overlay(
                  RoundedRectangle(cornerRadius: 8, style: .continuous)
                    .strokeBorder(Color.primary.opacity(0.08), lineWidth: 1)
                )
            )
          }

          // Inline Tag Chips Editor
          VStack(alignment: .leading, spacing: 8) {
            Text("标签")
              .font(.caption.weight(.semibold))
              .foregroundStyle(.secondary)

            if !model.tagsDraft.isEmpty {
              TagFlowLayout(spacing: 6) {
                ForEach(model.tagsDraft, id: \.self) { tag in
                  HStack(spacing: 4) {
                    Text("#\(tag)")
                      .font(.caption2.weight(.medium))
                    Button {
                      model.removeTag(tag)
                    } label: {
                      Image(systemName: "xmark")
                        .font(.system(size: 8, weight: .bold))
                        .foregroundStyle(.secondary)
                    }
                    .buttonStyle(.plain)
                  }
                  .foregroundStyle(fetchyAccent)
                  .padding(.horizontal, 8)
                  .padding(.vertical, 4)
                  .background(Capsule().fill(fetchyAccent.opacity(0.11)))
                }
              }
            }

            TextField("添加标签，回车确认…", text: $newTagInput)
              .textFieldStyle(.plain)
              .font(.caption)
              .padding(.horizontal, 8)
              .padding(.vertical, 6)
              .background(
                RoundedRectangle(cornerRadius: 7, style: .continuous)
                  .fill(Color(nsColor: .controlBackgroundColor))
                  .overlay(
                    RoundedRectangle(cornerRadius: 7, style: .continuous)
                      .strokeBorder(Color.primary.opacity(0.08), lineWidth: 1)
                  )
              )
              .onSubmit {
                commitTagInput()
              }
              .onChange(of: newTagInput) { _, next in
                if next.contains(",") || next.contains("，") {
                  commitTagInput()
                }
              }
          }
        }
        .padding(14)
      }

      Divider()

      // Sticky Bottom Footer — Exactly 2 Primary Actions
      VStack(spacing: 8) {
        if item.archived {
          Button {
            model.revealInFinder(item)
          } label: {
            Label("在访达中显示", systemImage: "folder")
              .frame(maxWidth: .infinity)
          }
          .buttonStyle(.borderedProminent)
          .controlSize(.regular)
        } else {
          Button {
            Task { await model.downloadOriginal(item) }
          } label: {
            HStack(spacing: 6) {
              if isQueuing {
                ProgressView().controlSize(.mini)
                Text("正在加入下载…")
              } else {
                Image(systemName: "arrow.down.circle")
                Text("下载原件")
              }
            }
            .frame(maxWidth: .infinity)
          }
          .buttonStyle(.borderedProminent)
          .controlSize(.regular)
          .disabled(isQueuing)
        }

        Button {
          model.openInBrowser(item)
        } label: {
          Label("在浏览器打开原帖", systemImage: "safari")
            .frame(maxWidth: .infinity)
        }
        .buttonStyle(.bordered)
        .controlSize(.regular)
        .disabled(item.sourceUrl.isEmpty)
      }
      .padding(12)
      .background(.bar)
    }
    .background(Color(nsColor: .windowBackgroundColor))
  }

  private func commitTagInput() {
    let raw = newTagInput
    newTagInput = ""
    model.addTag(raw)
  }
}

// MARK: - Lightweight Quick Preview Sheet (Unarchived Items on Space)

private struct CollectionQuickPreviewSheet: View {
  let item: CollectionItem
  @ObservedObject var model: CollectionsModel
  @Environment(\.dismiss) private var dismiss

  var body: some View {
    VStack(spacing: 0) {
      HStack {
        HStack(spacing: 6) {
          Text(platformName(item.platform))
            .font(.caption.weight(.semibold))
            .foregroundStyle(fetchyAccent)
            .padding(.horizontal, 7)
            .padding(.vertical, 2)
            .background(Capsule().fill(fetchyAccent.opacity(0.12)))
          Text(item.kindLabel)
            .font(.caption)
            .foregroundStyle(.secondary)
          if !item.displayAuthor.isEmpty {
            Text("· \(item.displayAuthor)")
              .font(.caption)
              .foregroundStyle(.secondary)
          }
        }
        Spacer()
        Button {
          dismiss()
        } label: {
          Image(systemName: "xmark")
            .font(.caption.weight(.semibold))
            .foregroundStyle(.secondary)
            .frame(width: 24, height: 24)
            .background(Circle().fill(Color.primary.opacity(0.07)))
        }
        .buttonStyle(.plain)
        .keyboardShortcut(.escape, modifiers: [])
      }
      .padding(.horizontal, 18)
      .padding(.vertical, 12)

      Divider()

      ScrollView {
        VStack(alignment: .leading, spacing: 14) {
          if item.hasCover {
            Color.clear
              .aspectRatio(16 / 10, contentMode: .fit)
              .overlay {
                CollectionCoverView(
                  coverPath: item.coverPath,
                  coverUrl: item.coverUrl,
                  platform: item.platform,
                  kind: item.kind)
              }
              .clipShape(RoundedRectangle(cornerRadius: 10, style: .continuous))
          }

          Text(item.displayTitle)
            .font(.title3.weight(.semibold))
            .textSelection(.enabled)

          if !item.displayBodyText.isEmpty && item.displayBodyText != item.displayTitle {
            Text(item.displayBodyText)
              .font(.body)
              .lineSpacing(4)
              .textSelection(.enabled)
          }

          if !item.userNotes.isEmpty {
            VStack(alignment: .leading, spacing: 4) {
              Text("我的笔记")
                .font(.caption.weight(.semibold))
                .foregroundStyle(.secondary)
              Text(item.userNotes)
                .font(.callout)
                .padding(10)
                .frame(maxWidth: .infinity, alignment: .leading)
                .background(
                  RoundedRectangle(cornerRadius: 8, style: .continuous)
                    .fill(Color(nsColor: .controlBackgroundColor))
                )
            }
          }
        }
        .padding(18)
      }

      Divider()

      HStack(spacing: 10) {
        Button("在浏览器打开原帖") {
          dismiss()
          model.openInBrowser(item)
        }
        .buttonStyle(.bordered)

        Spacer()

        Button("下载原件") {
          Task { await model.downloadOriginal(item) }
          dismiss()
        }
        .buttonStyle(.borderedProminent)
        .disabled(model.queuingDownloadKeys.contains(item.key))
      }
      .padding(.horizontal, 18)
      .padding(.vertical, 12)
      .background(.bar)
    }
    .frame(width: 560, height: 520)
    .tint(fetchyAccent)
  }
}

// MARK: - Native SwiftUI Wrapping Tag Layout

private struct TagFlowLayout: Layout {
  var spacing: CGFloat = 6

  func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
    let maxWidth = proposal.width ?? .infinity
    var x: CGFloat = 0
    var y: CGFloat = 0
    var rowHeight: CGFloat = 0
    for view in subviews {
      let size = view.sizeThatFits(.unspecified)
      if x + size.width > maxWidth && x > 0 {
        x = 0
        y += rowHeight + spacing
        rowHeight = 0
      }
      x += size.width + spacing
      rowHeight = max(rowHeight, size.height)
    }
    return CGSize(width: maxWidth.isFinite ? maxWidth : x, height: y + rowHeight)
  }

  func placeSubviews(
    in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()
  ) {
    var x = bounds.minX
    var y = bounds.minY
    var rowHeight: CGFloat = 0
    for view in subviews {
      let size = view.sizeThatFits(.unspecified)
      if x + size.width > bounds.maxX && x > bounds.minX {
        x = bounds.minX
        y += rowHeight + spacing
        rowHeight = 0
      }
      view.place(at: CGPoint(x: x, y: y), proposal: ProposedViewSize(size))
      x += size.width + spacing
      rowHeight = max(rowHeight, size.height)
    }
  }
}
