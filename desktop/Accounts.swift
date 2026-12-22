import CryptoKit
import SwiftUI
import WebKit

struct KnownAccountSite {
  let site: String
  let label: String
  let url: String
  let loginUrl: String
  let hosts: [String]
  let session: [String]
  let monogram: String
  let tint: Color

  init(
    site: String,
    label: String,
    url: String,
    loginUrl: String? = nil,
    hosts: [String],
    session: [String],
    monogram: String,
    tint: Color
  ) {
    self.site = site
    self.label = label
    self.url = url
    self.loginUrl = loginUrl ?? url
    self.hosts = hosts
    self.session = session
    self.monogram = monogram
    self.tint = tint
  }
}

let knownAccountSites: [KnownAccountSite] = [
  KnownAccountSite(
    site: "xiaohongshu", label: "小红书", url: "https://www.xiaohongshu.com/",
    loginUrl: XiaohongshuLogin.domesticLoginURLString,
    hosts: [
      "www.xiaohongshu.com", "xiaohongshu.com", "m.xiaohongshu.com",
      "www.rednote.com", "rednote.com", "xhslink.com",
    ],
    session: ["web_session"],
    monogram: "红",
    tint: Color(red: 0.96, green: 0.19, blue: 0.25)),
  KnownAccountSite(
    site: "douyin", label: "抖音", url: "https://www.douyin.com/",
    hosts: [
      "www.douyin.com", "douyin.com", "m.douyin.com", "v.douyin.com",
      "www.iesdouyin.com", "iesdouyin.com",
    ],
    session: ["sessionid", "sessionid_ss"],
    monogram: "抖",
    tint: Color(red: 0.16, green: 0.18, blue: 0.24)),
  KnownAccountSite(
    site: "bilibili", label: "B站", url: "https://www.bilibili.com/",
    hosts: [
      "www.bilibili.com", "bilibili.com", "space.bilibili.com",
      "m.bilibili.com", "b23.tv", "bili2233.cn",
    ],
    session: ["SESSDATA"],
    monogram: "B",
    tint: Color(red: 0.98, green: 0.45, blue: 0.60)),
  KnownAccountSite(
    site: "youtube", label: "YouTube", url: "https://www.youtube.com/",
    hosts: ["www.youtube.com", "youtube.com", "m.youtube.com", "music.youtube.com", "youtu.be"],
    session: ["SAPISID", "__Secure-3PAPISID"],
    monogram: "YT",
    tint: Color(red: 0.92, green: 0.15, blue: 0.15)),
  KnownAccountSite(
    site: "x", label: "X", url: "https://x.com/",
    hosts: ["x.com", "www.x.com", "twitter.com", "www.twitter.com", "mobile.x.com", "mobile.twitter.com"],
    session: ["auth_token"],
    monogram: "X",
    tint: Color(red: 0.14, green: 0.16, blue: 0.19)),
  KnownAccountSite(
    site: "instagram", label: "Instagram", url: "https://www.instagram.com/",
    hosts: ["www.instagram.com", "instagram.com"],
    session: ["sessionid"],
    monogram: "IG",
    tint: Color(red: 0.85, green: 0.22, blue: 0.54)),
  KnownAccountSite(
    site: "threads", label: "Threads", url: "https://www.threads.com/",
    hosts: ["www.threads.com", "threads.com", "www.threads.net", "threads.net"],
    session: ["sessionid"],
    monogram: "@",
    tint: Color(red: 0.22, green: 0.22, blue: 0.26)),
  KnownAccountSite(
    site: "zhihu", label: "知乎", url: "https://www.zhihu.com/",
    hosts: ["www.zhihu.com", "zhihu.com", "zhuanlan.zhihu.com"],
    session: ["z_c0"],
    monogram: "知",
    tint: Color(red: 0.05, green: 0.46, blue: 0.96)),
  KnownAccountSite(
    site: "tiktok", label: "TikTok", url: "https://www.tiktok.com/",
    hosts: ["www.tiktok.com", "tiktok.com", "m.tiktok.com", "vm.tiktok.com"],
    session: ["sessionid"],
    monogram: "TT",
    tint: Color(red: 0.10, green: 0.72, blue: 0.68)),
]

func loginUrlFor(site: String) -> String? {
  knownAccountSites.first(where: { $0.site == site })?.loginUrl
}

struct AccountRow: Identifiable, Equatable {
  let site: String
  let label: String
  let url: String
  let loginUrl: String
  let hosts: [String]
  let status: String
  let verified: Bool
  let monogram: String
  let tint: Color

  var id: String { site }

  var isLoggedIn: Bool { status == "logged_in" }

  var statusText: String {
    switch status {
    case "logged_in": return verified ? "已登录" : "有登录信息"
    case "expired": return "已过期"
    default: return "未登录"
    }
  }

  var statusColor: Color {
    switch status {
    case "logged_in": return .green
    case "expired": return .orange
    default: return .secondary
    }
  }
}

private let externalBrowsers: [(id: String, label: String)] = [
  ("chrome", "Chrome"),
  ("safari", "Safari"),
  ("edge", "Edge"),
  ("firefox", "Firefox"),
  ("brave", "Brave"),
]

/// Computes account sign-in states directly in-process from WebKit's shared cookie store — zero subprocesses!
@MainActor enum AccountStatusInspector {
  static func loadAll() async -> [AccountRow] {
    let cookies = await sharedBrowserStore().httpCookieStore.allCookies()
    let now = Date()
    let liveCookies = cookies.filter { $0.expiresDate.map { $0 > now } ?? true }

    // Read optional custom sites & seen states from accounts.json directly
    let accountsFile = (fetchyDataDirectory() as NSString).appendingPathComponent("accounts.json")
    let saved = (try? Data(contentsOf: URL(fileURLWithPath: accountsFile)))
      .flatMap { try? JSONSerialization.jsonObject(with: $0) as? [String: Any] } ?? [:]
    let customRows = saved["custom"] as? [[String: Any]] ?? []
    let seenMap = saved["seen"] as? [String: [String: Any]] ?? [:]

    var sites: [KnownAccountSite] = knownAccountSites
    let knownIds = Set(sites.map(\.site))
    for row in customRows {
      guard let site = row["site"] as? String, !site.isEmpty,
        let url = row["url"] as? String, !knownIds.contains(site),
        let host = URL(string: url)?.host
      else { continue }
      let label = (row["label"] as? String).flatMap { $0.isEmpty ? nil : $0 } ?? site
      let monogram = String(label.prefix(1)).uppercased()
      sites.append(
        KnownAccountSite(
          site: site, label: label, url: url, hosts: [host],
          session: row["session"] as? [String] ?? [],
          monogram: monogram.isEmpty ? "W" : monogram,
          tint: fetchyAccent))
    }

    let dataDir = fetchyDataDirectory()
    return sites.map { item in
      let matched = liveCookies.filter { cookie in
        item.hosts.contains { cookie.matches(host: $0) }
      }
      let sessionMatched: [HTTPCookie]
      if item.session.isEmpty {
        sessionMatched = matched
      } else {
        sessionMatched = matched.filter { item.session.contains($0.name) }
      }

      let profileKey = backendProfileKey(dataDir: dataDir, site: item.site, url: item.url)
      let status: String
      if item.site == "xiaohongshu" {
        let profileUUID = deterministicProfileUUID(dataDir: dataDir, scope: "https:site:xiaohongshu")
        let xhsScopes: [(stateKey: String, hosts: [String])] = [
          (profileKey + ":verified:xiaohongshu.com", item.hosts.filter { $0.contains("xiaohongshu") }),
          (profileKey + ":verified:rednote.com", item.hosts.filter { $0.contains("rednote") }),
        ]
        var scopeStatuses: [String] = []
        for scope in xhsScopes {
          let scopedCookies = sessionMatched.filter { cookie in
            scope.hosts.contains { cookie.matches(host: $0) }
              && XiaohongshuLogin.shared.mayUse(cookie, profile: profileUUID)
          }
          let digest = sessionCookieDigest(scopedCookies)
          let seen = seenMap[scope.stateKey] ?? [:]
          scopeStatuses.append(computeAccountStatus(current: digest, seen: seen))
        }
        if scopeStatuses.contains("logged_in") {
          status = "logged_in"
        } else if scopeStatuses.contains("expired") {
          status = "expired"
        } else {
          status = "logged_out"
        }
      } else {
        let digest = sessionCookieDigest(sessionMatched)
        let seen = seenMap[profileKey] ?? [:]
        status = computeAccountStatus(current: digest, seen: seen)
      }

      return AccountRow(
        site: item.site,
        label: item.label,
        url: item.url,
        loginUrl: item.loginUrl,
        hosts: item.hosts,
        status: status,
        verified: !item.session.isEmpty,
        monogram: item.monogram,
        tint: item.tint)
    }
  }

  private static func deterministicProfileUUID(dataDir: String, scope: String) -> UUID {
    let hex = SHA256.hash(data: Data((dataDir + "\0" + scope).utf8))
      .prefix(16).map { String(format: "%02x", $0) }.joined()
    let chars = Array(hex)
    let raw =
      "\(String(chars[0..<8]))-\(String(chars[8..<12]))-\(String(chars[12..<16]))-\(String(chars[16..<20]))-\(String(chars[20..<32]))"
    return UUID(uuidString: raw) ?? UUID()
  }

  private static func backendProfileKey(dataDir: String, site: String, url: String) -> String {
    let scope: String
    if knownAccountSites.contains(where: { $0.site == site }) {
      scope = "https:site:" + site
    } else if let host = URL(string: url)?.host?.lowercased() {
      let cleanHost = host.hasPrefix("www.") ? String(host.dropFirst(4)) : host
      scope = "https:" + cleanHost
    } else {
      scope = "https:site:" + site
    }
    return deterministicProfileUUID(dataDir: dataDir, scope: scope).uuidString.lowercased()
  }

  private static func sessionCookieDigest(_ cookies: [HTTPCookie]) -> String? {
    guard !cookies.isEmpty else { return nil }
    let joined = cookies.map { "\($0.name)=\($0.value)" }.sorted().joined(separator: "\n")
    return SHA256.hash(data: Data(joined.utf8)).map { String(format: "%02x", $0) }.joined()
  }

  private static func computeAccountStatus(current: String?, seen: [String: Any]) -> String {
    let rejected = seen["rejected"] as? String
    let loggedIn = seen["loggedIn"] as? String
    if let current, !current.isEmpty, current != rejected {
      return "logged_in"
    }
    if (current != nil && !(current?.isEmpty ?? true)) || (loggedIn != nil && !(loggedIn?.isEmpty ?? true)) {
      return "expired"
    }
    return "logged_out"
  }
}

/// Native grouped-form Accounts settings panel (Settings → 账号).
struct AccountsSettingsForm: View {
  @EnvironmentObject var app: AppState
  var refreshToken: Int = 0
  private let commands = LocalCommands()
  @State private var rows: [AccountRow] = []
  @State private var loading = true
  @State private var newSite = ""
  @State private var busy = false

  private var signedInRows: [AccountRow] { rows.filter(\.isLoggedIn) }
  private var availableRows: [AccountRow] { rows.filter { !$0.isLoggedIn } }

  var body: some View {
    Form {
      Section {
        HStack {
          VStack(alignment: .leading, spacing: 2) {
            Text("站点登录态共享")
              .font(.callout.weight(.medium))
            Text("登录一次，桌面端、浏览器扩展和命令行共用同一份会话，也可从 Chrome / Safari 一键导入。")
              .font(.caption)
              .foregroundStyle(.secondary)
          }
          Spacer()
          Button {
            Task { await refresh() }
          } label: {
            if loading {
              HStack(spacing: 5) {
                ProgressView().controlSize(.small)
                Text("检查中…")
              }
            } else {
              Text("刷新状态")
            }
          }
          .disabled(busy || loading)
        }
      }

      if loading && rows.isEmpty {
        Section {
          HStack(spacing: 8) {
            ProgressView().controlSize(.small)
            Text("正在读取本地登录状态…").foregroundStyle(.secondary)
          }
        }
      } else {
        if !signedInRows.isEmpty {
          Section("已登录 (\(signedInRows.count))") {
            ForEach(signedInRows) { row in
              accountRowView(row)
            }
          }
        }

        if !availableRows.isEmpty {
          Section("未登录 / 可连接") {
            ForEach(availableRows) { row in
              accountRowView(row)
            }
          }
        }
      }

      Section("添加其他网站") {
        HStack(spacing: 8) {
          TextField("例如 https://forum.example.org", text: $newSite)
            .textFieldStyle(.roundedBorder)
            .onSubmit { Task { await add() } }
          Button("添加网站") { Task { await add() } }
            .disabled(busy || newSite.trimmingCharacters(in: .whitespaces).isEmpty)
        }
      }
    }
    .formStyle(.grouped)
    .task { await refresh() }
    .onChange(of: refreshToken) { _, _ in
      Task { await refresh() }
    }
  }

  private func accountRowView(_ row: AccountRow) -> some View {
    HStack(spacing: 10) {
      ZStack {
        RoundedRectangle(cornerRadius: 8, style: .continuous)
          .fill(row.tint.opacity(0.16))
        Text(row.monogram)
          .font(.system(size: 12, weight: .bold, design: .rounded))
          .foregroundStyle(row.tint)
      }
      .frame(width: 30, height: 30)

      VStack(alignment: .leading, spacing: 1) {
        HStack(spacing: 6) {
          Text(row.label).font(.callout.weight(.medium))
          Circle()
            .fill(row.isLoggedIn ? Color.green : (row.status == "expired" ? Color.orange : Color.secondary.opacity(0.35)))
            .frame(width: 6, height: 6)
          Text(row.statusText)
            .font(.caption2)
            .foregroundStyle(row.statusColor)
        }
        Text(row.url)
          .font(.caption)
          .foregroundStyle(.secondary)
          .lineLimit(1)
      }

      Spacer(minLength: 8)

      HStack(spacing: 6) {
        if row.isLoggedIn {
          if let shortcut = shortcutFor(site: row.site) {
            Button("打开\(shortcut.favoritesLabel)") {
              app.openFavorites(shortcut)
            }
            .controlSize(.small)
          } else {
            Button("打开网站") {
              app.open(row.url, signingIn: true)
            }
            .controlSize(.small)
          }
        } else {
          Button("去登录") {
            app.open(row.loginUrl, signingIn: true)
          }
          .buttonStyle(.borderedProminent)
          .controlSize(.small)
        }

        Menu("导入") {
          ForEach(externalBrowsers, id: \.id) { browser in
            Button("从 \(browser.label) 导入") {
              Task { await importFromBrowser(row, browser: browser.id, label: browser.label) }
            }
          }
        }
        .controlSize(.small)
        .fixedSize()
        .disabled(busy)

        if row.status != "logged_out" {
          Button("退出") {
            Task { await logout(row) }
          }
          .controlSize(.small)
          .disabled(busy)
        }
      }
    }
  }

  private func refresh() async {
    loading = true
    defer { loading = false }
    let loadedRows = await AccountStatusInspector.loadAll()
    rows = loadedRows
    app.signedInSites = Set(loadedRows.filter(\.isLoggedIn).map(\.site))
  }

  private func importFromBrowser(_ row: AccountRow, browser: String, label: String) async {
    busy = true
    defer { busy = false }
    app.showToast("正在从 \(label) 读取 \(row.label) 登录态…", style: .info)
    do {
      let result =
        try await commands.run(["import-cookies", row.site, browser, "--inline"], bridge: true)
        as? [String: Any]
      var count = result?["count"] as? Int ?? 0
      if let rawProfile = result?["profile"] as? String,
        let profile = UUID(uuidString: rawProfile),
        let hosts = result?["hosts"] as? [String],
        let cookieRows = result?["cookies"] as? [[String: Any]]
      {
        count = await applyImportedCookies(cookieRows, profile: profile, hosts: Set(hosts))
      }
      if let info = try? await app.browser.siteInfo(row.url),
        app.browser.isViewing(hosts: Set(info.hosts))
      {
        app.browser.reload()
        app.browser.refreshSignIn()
      }
      await refresh()
      app.showToast("已从 \(label) 导入 \(row.label) 登录态（\(count) 条 Cookie）", style: .success)
    } catch {
      app.showToast(error.localizedDescription, style: .error)
    }
  }

  private func logout(_ row: AccountRow) async {
    busy = true
    defer { busy = false }
    let hostSet: Set<String>
    let legacyProfile: UUID?
    if let info = try? await app.browser.siteInfo(row.url) {
      hostSet = Set(info.hosts)
      legacyProfile = info.profile
    } else {
      hostSet = Set(row.hosts)
      legacyProfile = nil
    }
    await clearSiteData(hosts: hostSet, legacyProfile: legacyProfile)
    _ = try? await commands.run(["logout", row.site])
    if app.browser.isViewing(hosts: hostSet) {
      app.browser.reload()
      app.browser.refreshSignIn()
    }
    await refresh()
    app.showToast("已退出 \(row.label)，其他站点登录态不受影响", style: .success)
  }

  private func add() async {
    var raw = newSite.trimmingCharacters(in: .whitespacesAndNewlines)
    guard !raw.isEmpty else { return }
    if !raw.contains("://") { raw = "https://" + raw }
    busy = true
    defer { busy = false }
    do {
      guard let row = try await commands.run(["account-add", raw], bridge: true) as? [String: Any],
        let site = row["site"] as? String
      else { throw FetchyFailure(text: "无法添加这个网站。") }
      newSite = ""
      await refresh()
      app.focusedSite = site
      app.showToast("已添加站点 \(site)", style: .success)
    } catch {
      app.showToast(error.localizedDescription, style: .error)
    }
  }
}
