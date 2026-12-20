import AppKit
import WebKit

// Each explicit origin has its own WebKit store. Authentication never passes through Node.
@MainActor
final class BrowserSession: NSObject, WKNavigationDelegate, WKDownloadDelegate, NSWindowDelegate {
  let input: URL
  let hosts: Set<String>
  let destination: URL?
  let readingPost: Bool
  let extractPlatform: String?
  let extractId: String?
  let explicitRednoteInput: Bool
  let domesticXiaohongshuInput: Bool
  var extractingMedia: Bool { extractPlatform != nil && extractId != nil }
  var interactive: Bool { destination == nil && !readingPost && !extractingMedia }
  let view: WKWebView
  var window: NSWindow?
  var rednoteBanner: NSView?
  var blockedRednoteURL: URL?
  var allowRednoteOnce = false
  var allowRednoteSession = false
  var rednoteFallbackCount = 0
  var download: WKDownload?
  var title = ""
  var tries = 0
  var finished = false
  var handingOffNavigation = false
  var observation: NSKeyValueObservation?
  let limit: Int64 = 2 * 1024 * 1024 * 1024

  init(
    _ url: URL, profile: UUID, hosts: Set<String>, readingPost: Bool, destination: URL?,
    extractPlatform: String? = nil, extractId: String? = nil
  ) {
    input = url
    self.hosts = hosts
    self.readingPost = readingPost
    self.destination = destination
    self.extractPlatform = extractPlatform
    self.extractId = extractId
    self.explicitRednoteInput = XiaohongshuLogin.isRednoteHost(url.host)
    self.domesticXiaohongshuInput = XiaohongshuLogin.isDomesticHost(url.host)
    if explicitRednoteInput {
      self.allowRednoteSession = true
    }
    let configuration = WKWebViewConfiguration()
    configuration.websiteDataStore = sharedBrowserStore()
    configuration.mediaTypesRequiringUserActionForPlayback = []
    configuration.applicationNameForUserAgent = safariUserAgent
    view = WKWebView(
      frame: NSRect(x: 0, y: 0, width: 1000, height: 720), configuration: configuration)
    super.init()
    view.navigationDelegate = self
    DistributedNotificationCenter.default().addObserver(
      self, selector: #selector(endSiteSession),
      name: Notification.Name("app.fetchy.desktop.logout." + profile.uuidString), object: nil)
    // Keep even a non-visible capture view attached to a window for WebKit media loading.
    let container = NSView(frame: view.frame)
    view.translatesAutoresizingMaskIntoConstraints = false
    container.addSubview(view)
    NSLayoutConstraint.activate([
      view.leadingAnchor.constraint(equalTo: container.leadingAnchor),
      view.trailingAnchor.constraint(equalTo: container.trailingAnchor),
      view.topAnchor.constraint(equalTo: container.topAnchor),
      view.bottomAnchor.constraint(equalTo: container.bottomAnchor),
    ])
    let window = NSWindow(
      contentRect: container.frame, styleMask: [.titled, .closable, .resizable, .miniaturizable],
      backing: .buffered, defer: false)
    window.isReleasedWhenClosed = false
    window.contentView = container
    window.delegate = self
    self.window = window
    if interactive {
      window.title = "Fetchy Browser · " + (url.host ?? "")
      window.center()
      window.makeKeyAndOrderFront(nil)
      NSApp.activate(ignoringOtherApps: true)
    }
    if readingPost && Self.isXHost(url.host) && Self.xPostId(url) == nil {
      fail("identity_mismatch")
      return
    }
    view.load(URLRequest(url: url))
  }

  static func isXHost(_ host: String?) -> Bool {
    guard let host = host?.lowercased() else { return false }
    return ["x.com", "www.x.com", "twitter.com", "www.twitter.com"].contains(host)
  }

  static func xPostId(_ url: URL?) -> String? {
    guard let url, url.scheme == "https", url.port == nil, url.user == nil, url.password == nil,
      isXHost(url.host)
    else { return nil }
    let path = url.path
    let patterns = [
      "^/(?:[A-Za-z0-9_]{1,15}|i/web)/status/([1-9][0-9]{0,19})/?$",
      "^/(?:[A-Za-z0-9_]{1,15}|i(?:/web)?)/articles?/([1-9][0-9]{0,19})/?$",
    ]
    let range = NSRange(path.startIndex..<path.endIndex, in: path)
    for pattern in patterns {
      if let regex = try? NSRegularExpression(pattern: pattern),
        let match = regex.firstMatch(in: path, range: range),
        match.numberOfRanges > 1,
        let idRange = Range(match.range(at: 1), in: path)
      {
        return String(path[idRange])
      }
    }
    return nil
  }

  static func respond(_ value: [String: Any], _ code: Int32 = 0) -> Never {
    if let json = try? JSONSerialization.data(withJSONObject: value) {
      FileHandle.standardOutput.write(json)
    }
    exit(code)
  }

  func fail(_ code: String) {
    guard !finished, !interactive else { return }
    finished = true
    Self.respond(["ok": false, "error": code], 1)
  }

  @objc func endSiteSession() {
    if !interactive { fail("auth_required") } else { NSApp.terminate(nil) }
  }

  func sameSite(_ url: URL?) -> Bool {
    guard let url else { return false }
    let port: (URL) -> Int? = { $0.port ?? ($0.scheme == "https" ? 443 : 80) }
    return url.scheme == input.scheme && (url.host.map { hosts.contains($0.lowercased()) } ?? false)
      && port(url) == port(input) && url.password == nil && url.user == nil
  }

  func windowWillClose(_ notification: Notification) { NSApp.terminate(nil) }

  private func shouldInterceptRednoteRedirect(_ targetUrl: URL?, isMainFrame: Bool) -> Bool {
    guard isMainFrame, let targetUrl, XiaohongshuLogin.isRednoteHost(targetUrl.host) else {
      return false
    }
    if allowRednoteOnce {
      allowRednoteOnce = false
      allowRednoteSession = true
      return false
    }
    if explicitRednoteInput || allowRednoteSession {
      return false
    }
    return domesticXiaohongshuInput || XiaohongshuLogin.isDomesticHost(view.url?.host)
  }

  private func interceptRednoteRedirect(_ targetUrl: URL) {
    blockedRednoteURL = targetUrl
    if interactive {
      presentRednoteBlockedBanner()
      if !XiaohongshuLogin.isDomesticLoginURL(view.url) && rednoteFallbackCount < 1 {
        rednoteFallbackCount += 1
        handingOffNavigation = true
        DispatchQueue.main.async { [weak self] in
          guard let self, !self.allowRednoteSession else { return }
          self.handingOffNavigation = false
          self.view.load(URLRequest(url: XiaohongshuLogin.domesticLoginURL))
        }
      } else {
        handingOffNavigation = true
        DispatchQueue.main.async { [weak self] in self?.handingOffNavigation = false }
      }
    } else {
      fail("auth_required")
    }
  }

  private func presentRednoteBlockedBanner() {
    guard rednoteBanner == nil, let container = window?.contentView else { return }
    let bar = NSVisualEffectView()
    bar.material = .headerView
    bar.blendingMode = .withinWindow
    bar.state = .active
    bar.translatesAutoresizingMaskIntoConstraints = false

    let label = NSTextField(labelWithString: XiaohongshuLogin.rednoteBlockedBannerText)
    label.font = .systemFont(ofSize: 12, weight: .medium)
    label.lineBreakMode = .byTruncatingTail

    let visitBtn = NSButton(
      title: XiaohongshuLogin.visitRednoteButtonTitle,
      target: self,
      action: #selector(visitRednoteAnyway))
    visitBtn.bezelStyle = .rounded
    visitBtn.controlSize = .small

    let closeBtn = NSButton(
      title: "✕",
      target: self,
      action: #selector(dismissRednoteBanner))
    closeBtn.isBordered = false
    closeBtn.controlSize = .small

    let stack = NSStackView(views: [label, NSView(), visitBtn, closeBtn])
    stack.orientation = .horizontal
    stack.spacing = 8
    stack.edgeInsets = NSEdgeInsets(top: 6, left: 12, bottom: 6, right: 12)
    stack.translatesAutoresizingMaskIntoConstraints = false
    bar.addSubview(stack)
    container.addSubview(bar)

    NSLayoutConstraint.activate([
      bar.topAnchor.constraint(equalTo: container.topAnchor),
      bar.leadingAnchor.constraint(equalTo: container.leadingAnchor),
      bar.trailingAnchor.constraint(equalTo: container.trailingAnchor),
      stack.topAnchor.constraint(equalTo: bar.topAnchor),
      stack.bottomAnchor.constraint(equalTo: bar.bottomAnchor),
      stack.leadingAnchor.constraint(equalTo: bar.leadingAnchor),
      stack.trailingAnchor.constraint(equalTo: bar.trailingAnchor),
    ])
    rednoteBanner = bar
  }

  @objc private func visitRednoteAnyway() {
    let target = blockedRednoteURL ?? URL(string: "https://www.rednote.com/")!
    allowRednoteOnce = true
    allowRednoteSession = true
    dismissRednoteBanner()
    view.load(URLRequest(url: target))
  }

  @objc private func dismissRednoteBanner() {
    rednoteBanner?.removeFromSuperview()
    rednoteBanner = nil
  }

  func webView(
    _ webView: WKWebView, decidePolicyFor action: WKNavigationAction,
    decisionHandler: @escaping (WKNavigationActionPolicy) -> Void
  ) {
    guard let url = action.request.url,
      ["http", "https", "about", "blob"].contains(url.scheme ?? "")
    else {
      decisionHandler(.cancel)
      return
    }
    if url.scheme == "http" && !["localhost", "127.0.0.1", "::1", "[::1]"].contains(url.host ?? "")
    {
      decisionHandler(.cancel)
      fail("unavailable")
      return
    }
    let isMain = action.targetFrame == nil || action.targetFrame?.isMainFrame == true
    if shouldInterceptRednoteRedirect(url, isMainFrame: isMain) {
      decisionHandler(.cancel)
      interceptRednoteRedirect(url)
      return
    }
    if !interactive && isMain && !sameSite(url) {
      decisionHandler(.cancel)
      fail("auth_required")
      return
    }
    // Login providers may open a new window. Keep the user's sign-in within this profile.
    if interactive && action.targetFrame == nil
      && ["http", "https"].contains(url.scheme ?? "")
    {
      decisionHandler(.cancel)
      webView.load(action.request)
      return
    }
    decisionHandler(.allow)
  }

  func webView(
    _ webView: WKWebView, decidePolicyFor response: WKNavigationResponse,
    decisionHandler: @escaping (WKNavigationResponsePolicy) -> Void
  ) {
    if shouldInterceptRednoteRedirect(response.response.url, isMainFrame: response.isForMainFrame) {
      decisionHandler(.cancel)
      if let target = response.response.url {
        interceptRednoteRedirect(target)
      }
      return
    }
    guard !interactive, response.isForMainFrame else {
      decisionHandler(.allow)
      return
    }
    let code = (response.response as? HTTPURLResponse)?.statusCode ?? 200
    if !sameSite(response.response.url) || code == 401 || code == 403 {
      decisionHandler(.cancel)
      fail("auth_required")
      return
    }
    if code >= 400 {
      decisionHandler(.cancel)
      fail("unavailable")
      return
    }
    let mime = response.response.mimeType?.lowercased() ?? ""
    if (readingPost || extractingMedia) && !["text/html", "application/xhtml+xml"].contains(mime) {
      decisionHandler(.cancel)
      fail("no_formats")
      return
    }
    if mime == "video/mp4" || mime == "video/webm" || mime == "application/octet-stream" {
      handingOffNavigation = true
      decisionHandler(.download)
    } else {
      decisionHandler(.allow)
    }
  }

  func webView(
    _ webView: WKWebView, navigationResponse: WKNavigationResponse, didBecome download: WKDownload
  ) { attach(download) }

  func webView(_ webView: WKWebView, didCommit navigation: WKNavigation!) {
    if readingPost && tries == 0 {
      tries = 1
      inspectPost()
    } else if extractingMedia && tries == 0 {
      tries = 1
      inspectMedia()
    }
  }

  func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
    if interactive {
      window?.title = "Fetchy Browser · " + (webView.url?.host ?? "")
    } else if !readingPost && !extractingMedia {
      inspectPage()
    }
  }

  private func isIgnorableCancelError(_ error: Error) -> Bool {
    let nsError = error as NSError
    return nsError.code == NSURLErrorCancelled
      || (nsError.domain == "WebKitErrorDomain" && nsError.code == 102)
  }

  func webView(
    _ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!,
    withError error: Error
  ) {
    if !handingOffNavigation && !isIgnorableCancelError(error) {
      fail("network_error")
    }
  }

  func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
    if !handingOffNavigation && !isIgnorableCancelError(error) && download == nil {
      fail("network_error")
    }
  }

  func inspectPost() {
    guard !finished, sameSite(view.url),
      let file = Bundle.main.url(forResource: "capture-post", withExtension: "js"),
      let script = try? String(contentsOf: file, encoding: .utf8)
    else {
      fail("unavailable")
      return
    }
    // The XiaoHongShu adapter reads the selected note from the page's own state.
    // The remote view has no native script-message handlers or privileged callbacks.
    view.callAsyncJavaScript(script, arguments: [:], in: nil, in: .page) { [weak self] result in
      guard let self, !self.finished, self.sameSite(self.view.url) else { return }
      if case .success(let value) = result, let info = value as? [String: Any] {
        if info["reason"] as? String == "auth_required" {
          self.fail("auth_required")
          return
        }
        if info["type"] as? String == "post", let entry = info["entry"] as? [String: Any],
          let observed = self.view.url?.absoluteString
        {
          if let expectedXId = Self.xPostId(self.input) {
            let observedId = Self.xPostId(self.view.url)
            let entryId = entry["id"] as? String
            let entryPlatform = entry["platform"] as? String
            if observedId != expectedXId || entryPlatform != "x" || entryId != expectedXId {
              self.fail("identity_mismatch")
              return
            }
          }
          self.finished = true
          Self.respond(["ok": true, "entry": entry, "observed": observed])
        }
        if ["identity_mismatch", "unsupported_page", "too_large"].contains(
          info["reason"] as? String ?? "")
        {
          self.fail("no_formats")
          return
        }
      }
      self.tries += 1
      if self.tries >= 60 {
        self.fail("no_formats")
        return
      }
      DispatchQueue.main.asyncAfter(deadline: .now() + 0.4) { self.inspectPost() }
    }
  }

  func inspectMedia() {
    guard !finished, sameSite(view.url),
      let platform = extractPlatform, let expectedId = extractId,
      let file = Bundle.main.url(forResource: "extract-media", withExtension: "js"),
      let script = try? String(contentsOf: file, encoding: .utf8)
    else {
      fail("unavailable")
      return
    }
    view.callAsyncJavaScript(
      script, arguments: ["platform": platform, "expectedId": expectedId], in: nil, in: .page
    ) { [weak self] result in
      guard let self, !self.finished, self.sameSite(self.view.url) else { return }
      if case .success(let value) = result, let info = value as? [String: Any] {
        if info["ok"] as? Bool == true, let media = info["media"] as? [String: Any],
          let observed = self.view.url?.absoluteString
        {
          self.finished = true
          Self.respond([
            "ok": true,
            "resolvedUrl": observed,
            "media": media,
            "userAgent": info["userAgent"] as? String ?? "",
          ])
        }
        let shouldRetry = info["retry"] as? Bool ?? false
        if !shouldRetry, let err = info["error"] as? String, !err.isEmpty {
          self.fail(err)
          return
        }
      }
      self.tries += 1
      if self.tries >= 45 {
        self.fail("no_formats")
        return
      }
      DispatchQueue.main.asyncAfter(deadline: .now() + 0.4) { self.inspectMedia() }
    }
  }

  func inspectPage() {
    guard !finished, download == nil, destination != nil else { return }
    let script = """
      (() => {
        const password = document.querySelector('input[type=password]');
        const login = Boolean(password && password.getClientRects().length) || /\\/(login|signin|sign_in)(\\/|$)/i.test(location.pathname);
        const players = [...document.querySelectorAll('video')];
        if(players.length === 1 && players[0].paused) { players[0].muted=true; players[0].play().catch(()=>{}); }
        const preferred = document.querySelector('meta[property="og:video:secure_url"],meta[property="og:video:url"],meta[property="og:video"]')?.content;
        const sources = [...new Set(players.map(v=>v.currentSrc || v.src || v.querySelector('source')?.src).filter(Boolean))];
        const network = [...new Set(performance.getEntriesByType('resource').filter(entry => {
          try {
            const u = new URL(entry.name);
            return u.origin === location.origin && /[.](?:mp4|webm)$/i.test(u.pathname)
              && ['video','fetch','xmlhttprequest'].includes(entry.initiatorType);
          } catch { return false; }
        }).map(entry => entry.name))];
        let raw = sources.length === 1 ? sources[0] : sources.length === 0 ? preferred : null;
        if ((!raw || raw.startsWith('blob:')) && players.length === 1 && network.length === 1) raw = network[0];
        let media = ''; try { if(raw)media=new URL(raw,location.href).href; }catch{}
        return {login,media,title:document.title.slice(0,240)};
      })()
      """
    view.evaluateJavaScript(script, in: nil, in: .defaultClient) { [weak self] result in
      guard let self, !self.finished, self.download == nil else { return }
      if case .success(let value) = result, let info = value as? [String: Any] {
        if info["login"] as? Bool == true {
          self.fail("auth_required")
          return
        }
        if let raw = info["media"] as? String, let media = URL(string: raw), self.sameSite(media) {
          self.title = info["title"] as? String ?? ""
          self.view.startDownload(using: URLRequest(url: media)) { self.attach($0) }
          return
        }
      }
      self.tries += 1
      if self.tries >= 20 {
        self.fail("no_formats")
        return
      }
      DispatchQueue.main.asyncAfter(deadline: .now() + 0.35) { self.inspectPage() }
    }
  }

  func attach(_ transfer: WKDownload) {
    guard download == nil else { return }
    download = transfer
    transfer.delegate = self
    observation = transfer.progress.observe(\.completedUnitCount) { [weak self] progress, _ in
      let bytes = progress.completedUnitCount
      DispatchQueue.main.async { if let self, bytes > self.limit { self.fail("size_limit") } }
    }
  }

  func download(
    _ download: WKDownload, willPerformHTTPRedirection response: HTTPURLResponse,
    newRequest request: URLRequest, decisionHandler: @escaping (WKDownload.RedirectPolicy) -> Void
  ) {
    if sameSite(request.url) {
      decisionHandler(.allow)
    } else {
      decisionHandler(.cancel)
      fail("no_formats")
    }
  }

  func download(
    _ download: WKDownload, decideDestinationUsing response: URLResponse, suggestedFilename: String,
    completionHandler: @escaping (URL?) -> Void
  ) {
    guard sameSite(response.url), let destination else {
      completionHandler(nil)
      fail("no_formats")
      return
    }
    let status = (response as? HTTPURLResponse)?.statusCode ?? 200
    if status == 401 || status == 403 {
      completionHandler(nil)
      fail("auth_required")
      return
    }
    if !(200..<300).contains(status) {
      completionHandler(nil)
      fail("unavailable")
      return
    }
    if response.expectedContentLength > limit {
      completionHandler(nil)
      fail("size_limit")
      return
    }
    if response.mimeType == "text/html" {
      completionHandler(nil)
      fail("auth_required")
      return
    }
    if title.isEmpty { title = (suggestedFilename as NSString).deletingPathExtension }
    completionHandler(destination)
  }

  func downloadDidFinish(_ download: WKDownload) {
    guard let path = destination?.path,
      let attrs = try? FileManager.default.attributesOfItem(atPath: path),
      let size = attrs[.size] as? NSNumber, size.int64Value > 0
    else {
      fail("output_invalid")
      return
    }
    if size.int64Value > limit {
      fail("size_limit")
      return
    }
    finished = true
    Self.respond(["ok": true, "title": String(title.prefix(240))])
  }

  func download(_ download: WKDownload, didFailWithError error: Error, resumeData: Data?) {
    fail("network_error")
  }
}
