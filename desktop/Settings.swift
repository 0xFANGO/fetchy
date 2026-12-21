import AppKit
import KubaiIcons
import SwiftUI

enum SearchEngine: String, CaseIterable, Identifiable {
  case bing
  case baidu
  case google
  case duckduckgo

  var id: String { rawValue }

  var title: String {
    switch self {
    case .bing: return "必应 (Bing)"
    case .baidu: return "百度"
    case .google: return "Google"
    case .duckduckgo: return "DuckDuckGo"
    }
  }

  func searchURL(for query: String) -> URL? {
    let base: String
    let paramName: String
    switch self {
    case .bing:
      base = "https://www.bing.com/search"
      paramName = "q"
    case .baidu:
      base = "https://www.baidu.com/s"
      paramName = "wd"
    case .google:
      base = "https://www.google.com/search"
      paramName = "q"
    case .duckduckgo:
      base = "https://duckduckgo.com/"
      paramName = "q"
    }
    var comps = URLComponents(string: base)
    comps?.queryItems = [URLQueryItem(name: paramName, value: query)]
    return comps?.url
  }
}

/// User preferences persisted in UserDefaults.
@MainActor final class FetchyPrefs: ObservableObject {
  static let shared = FetchyPrefs()

  private let defaults: UserDefaults

  private enum Keys {
    static let searchEngine = "fetchy.prefs.searchEngine"
    static let clipboardAutoDetect = "fetchy.prefs.clipboardAutoDetect"
    static let notificationsEnabled = "fetchy.prefs.notificationsEnabled"
    static let menuBarEnabled = "fetchy.prefs.menuBarEnabled"
    static let collectionsAutoSync = "fetchy.prefs.collectionsAutoSync"
  }

  @Published var searchEngine: SearchEngine {
    didSet { defaults.set(searchEngine.rawValue, forKey: Keys.searchEngine) }
  }

  @Published var clipboardAutoDetect: Bool {
    didSet { defaults.set(clipboardAutoDetect, forKey: Keys.clipboardAutoDetect) }
  }

  @Published var notificationsEnabled: Bool {
    didSet { defaults.set(notificationsEnabled, forKey: Keys.notificationsEnabled) }
  }

  @Published var menuBarEnabled: Bool {
    didSet { defaults.set(menuBarEnabled, forKey: Keys.menuBarEnabled) }
  }

  /// Low-frequency collections incremental auto-sync schedule: "off", "daily1", "daily2".
  @Published var collectionsAutoSync: String {
    didSet {
      let normalized = Self.normalizeCollectionsAutoSync(collectionsAutoSync)
      if collectionsAutoSync != normalized {
        collectionsAutoSync = normalized
        return
      }
      defaults.set(normalized, forKey: Keys.collectionsAutoSync)
    }
  }

  private static func normalizeCollectionsAutoSync(_ raw: String?) -> String {
    switch raw {
    case "daily1", "daily2": return raw!
    default: return "off"
    }
  }

  init(defaults: UserDefaults = .standard) {
    self.defaults = defaults
    if let raw = defaults.string(forKey: Keys.searchEngine),
      let engine = SearchEngine(rawValue: raw)
    {
      searchEngine = engine
    } else {
      searchEngine = .bing
    }
    clipboardAutoDetect =
      defaults.object(forKey: Keys.clipboardAutoDetect) as? Bool ?? true
    notificationsEnabled =
      defaults.object(forKey: Keys.notificationsEnabled) as? Bool ?? true
    menuBarEnabled =
      defaults.object(forKey: Keys.menuBarEnabled) as? Bool ?? true
    collectionsAutoSync = Self.normalizeCollectionsAutoSync(
      defaults.string(forKey: Keys.collectionsAutoSync))
  }
}

struct DependencyItem: Identifiable, Equatable {
  let id: String
  let name: String
  let subtitle: String
  let ok: Bool
  let version: String?
  let path: String?
  let required: Bool
}

struct DependencyStatus: Equatable {
  let node: DependencyItem
  let ytdlp: DependencyItem
  let ffmpeg: DependencyItem
  let ffprobe: DependencyItem

  var allItems: [DependencyItem] { [node, ytdlp, ffmpeg, ffprobe] }
  var allCoreReady: Bool { node.ok && ytdlp.ok && ffmpeg.ok }
  var allReady: Bool { node.ok && ytdlp.ok && ffmpeg.ok && ffprobe.ok }
  var missingCoreNames: [String] {
    [node, ytdlp, ffmpeg].filter { !$0.ok }.map(\.name)
  }

  static func parse(_ raw: [String: Any]?, localSnapshot: LocalRuntimeSnapshot?) -> DependencyStatus {
    func parseEntry(
      _ keys: [String], id: String, name: String, subtitle: String, required: Bool,
      fallback: DiscoveredToolInfo?
    ) -> DependencyItem {
      var dict: [String: Any]?
      for key in keys {
        if let found = raw?[key] as? [String: Any] {
          dict = found
          break
        }
      }
      var ok = (dict?["ok"] as? Bool) ?? (dict?["available"] as? Bool) ?? false
      var version = (dict?["version"] as? String).flatMap { $0.isEmpty ? nil : $0 }
      var path = (dict?["path"] as? String).flatMap { $0.isEmpty ? nil : $0 }

      if let fallback {
        if !ok && fallback.ok {
          ok = true
          version = fallback.version ?? version
          path = fallback.path ?? path
        } else {
          if version == nil { version = fallback.version }
          if path == nil { path = fallback.path }
        }
      }

      return DependencyItem(
        id: id, name: name, subtitle: subtitle, ok: ok, version: version, path: path,
        required: required)
    }

    let nodeItem = parseEntry(
      ["node"], id: "node", name: "Node.js 26 LTS（兼容 22.13+）", subtitle: "核心下载引擎与本地守护进程",
      required: true, fallback: localSnapshot?.node)
    let ytdlpItem = parseEntry(
      ["ytdlp", "ytDlp", "yt-dlp"], id: "ytdlp", name: "yt-dlp",
      subtitle: "解析与下载各平台高清视频流", required: true, fallback: localSnapshot?.ytdlp)
    let ffmpegItem = parseEntry(
      ["ffmpeg"], id: "ffmpeg", name: "FFmpeg",
      subtitle: "音视频合流与标准 MP4 转封装", required: true, fallback: localSnapshot?.ffmpeg)
    let ffprobeItem = parseEntry(
      ["ffprobe"], id: "ffprobe", name: "ffprobe",
      subtitle: "校验视频编码与音轨完整性", required: false, fallback: localSnapshot?.ffprobe)

    return DependencyStatus(
      node: nodeItem, ytdlp: ytdlpItem, ffmpeg: ffmpegItem, ffprobe: ffprobeItem)
  }
}

enum SettingsTab: String, CaseIterable, Identifiable {
  case general
  case accounts
  case environment

  var id: String { rawValue }

  var title: String {
    switch self {
    case .general: return "通用"
    case .accounts: return "账号"
    case .environment: return "环境与扩展"
    }
  }

  var symbol: String {
    switch self {
    case .general: return "gearshape"
    case .accounts: return "person.crop.circle"
    case .environment: return "wrench.and.screwdriver"
    }
  }

  var toolbarIdentifier: NSToolbarItem.Identifier {
    NSToolbarItem.Identifier("fetchy.settings.\(rawValue)")
  }
}

@MainActor final class SettingsNavigationModel: ObservableObject {
  @Published var tab: SettingsTab = .general
  @Published var accountsRefreshToken: Int = 0
}

/// Standard macOS Preferences window using real NSToolbar (.preference style) + resizable grouped Form.
@MainActor final class SettingsWindowController: NSObject, NSWindowDelegate, NSToolbarDelegate {
  static let shared = SettingsWindowController()

  private var window: NSWindow?
  private weak var appState: AppState?
  private let nav = SettingsNavigationModel()

  func open(app: AppState, tab: SettingsTab = .general) {
    appState = app
    selectTab(tab)

    if let window {
      window.makeKeyAndOrderFront(nil)
      NSApp.activate(ignoringOtherApps: true)
      return
    }

    let root = SettingsView(downloads: app.downloads, nav: nav)
      .environmentObject(app)
      .environmentObject(FetchyPrefs.shared)

    let host = NSHostingController(rootView: root)
    let win = NSWindow(
      contentRect: NSRect(x: 0, y: 0, width: 660, height: 580),
      styleMask: [.titled, .closable, .miniaturizable, .resizable],
      backing: .buffered,
      defer: false
    )
    win.minSize = NSSize(width: 560, height: 480)
    win.title = tab.title
    win.contentViewController = host
    win.isReleasedWhenClosed = false
    win.delegate = self

    let toolbar = NSToolbar(identifier: "FetchySettingsToolbar")
    toolbar.delegate = self
    toolbar.allowsUserCustomization = false
    toolbar.displayMode = .iconAndLabel
    toolbar.selectedItemIdentifier = tab.toolbarIdentifier
    win.toolbar = toolbar
    win.toolbarStyle = .preference

    win.center()
    win.makeKeyAndOrderFront(nil)
    NSApp.activate(ignoringOtherApps: true)
    window = win
  }

  private func selectTab(_ tab: SettingsTab) {
    nav.tab = tab
    window?.title = tab.title
    window?.toolbar?.selectedItemIdentifier = tab.toolbarIdentifier
    if tab == .accounts {
      nav.accountsRefreshToken += 1
    } else if tab == .environment, let app = appState {
      Task {
        await app.downloads.checkDependencies(force: true)
        await RuntimeManager.shared.refreshIntegrationStatus()
      }
    }
  }

  @objc private func toolbarTabClicked(_ sender: NSToolbarItem) {
    if let tab = SettingsTab.allCases.first(where: { $0.toolbarIdentifier == sender.itemIdentifier }) {
      selectTab(tab)
    }
  }

  // MARK: - NSToolbarDelegate

  nonisolated func toolbarAllowedItemIdentifiers(_ toolbar: NSToolbar) -> [NSToolbarItem.Identifier] {
    SettingsTab.allCases.map(\.toolbarIdentifier)
  }

  nonisolated func toolbarDefaultItemIdentifiers(_ toolbar: NSToolbar) -> [NSToolbarItem.Identifier] {
    SettingsTab.allCases.map(\.toolbarIdentifier)
  }

  nonisolated func toolbarSelectableItemIdentifiers(_ toolbar: NSToolbar) -> [NSToolbarItem.Identifier] {
    SettingsTab.allCases.map(\.toolbarIdentifier)
  }

  nonisolated func toolbar(
    _ toolbar: NSToolbar,
    itemForItemIdentifier itemIdentifier: NSToolbarItem.Identifier,
    willBeInsertedIntoToolbar flag: Bool
  ) -> NSToolbarItem? {
    MainActor.assumeIsolated {
      guard let tab = SettingsTab.allCases.first(where: { $0.toolbarIdentifier == itemIdentifier })
      else { return nil }
      let item = NSToolbarItem(itemIdentifier: itemIdentifier)
      item.label = tab.title
      item.image = NSImage(systemSymbolName: tab.symbol, accessibilityDescription: tab.title)
      item.target = self
      item.action = #selector(toolbarTabClicked(_:))
      return item
    }
  }
}

struct SettingsView: View {
  @EnvironmentObject var app: AppState
  @EnvironmentObject var prefs: FetchyPrefs
  @ObservedObject var downloads: DownloadsModel
  @ObservedObject var nav: SettingsNavigationModel
  @ObservedObject private var runtimeManager = RuntimeManager.shared
  @State private var copiedPathCmd = false
  @State private var savingDir = false
  @State private var dirStatusMessage = ""
  @State private var pendingDirChange: (target: URL, inspection: OutputDirInspection)?
  @State private var showShortcuts = false

  private let pathExportCommand = #"export PATH="$HOME/.local/bin:$PATH""#

  var body: some View {
    Group {
      switch nav.tab {
      case .general:
        generalTab
      case .accounts:
        AccountsSettingsForm(refreshToken: nav.accountsRefreshToken)
      case .environment:
        environmentTab
      }
    }
    .frame(minWidth: 560, minHeight: 480)
    .tint(fetchyAccent)
    .sheet(
      isPresented: Binding(
        get: { pendingDirChange != nil },
        set: { if !$0 { pendingDirChange = nil } })
    ) {
      if let pending = pendingDirChange {
        OutputDirChangeSheet(
          inspection: pending.inspection,
          busy: savingDir,
          onCancel: { pendingDirChange = nil },
          onChooseMode: { mode in
            applyOutputDirChange(pending.target, mode: mode)
          }
        )
      }
    }
    .sheet(isPresented: $showShortcuts) {
      KeyboardShortcutsSheet()
    }
    .task {
      await downloads.loadOutputDirFromSettings()
      if downloads.dependencies == nil {
        await downloads.checkDependencies(force: false)
      }
      await runtimeManager.refreshIntegrationStatus()
    }
  }

  // MARK: - General Tab (Native macOS Grouped Form)

  private var generalTab: some View {
    Form {
      Section {
        LabeledContent("保存目录") {
          HStack(spacing: 8) {
            Text(abbreviateHomePath(downloads.effectiveDownloadsDir.path))
              .font(.callout)
              .foregroundStyle(.secondary)
              .lineLimit(1)
              .truncationMode(.middle)
            Button(savingDir ? "处理中…" : "更改…") {
              chooseOutputDirectory()
            }
            .disabled(savingDir)
            Button("在访达中打开") {
              downloads.openDownloadsFolder()
            }
          }
        }
        if !dirStatusMessage.isEmpty {
          Text(dirStatusMessage)
            .font(.caption)
            .foregroundStyle(.secondary)
        }
      } header: {
        Text("下载位置")
      } footer: {
        Text("下载的视频、图片与 Markdown 笔记都会直接保存在此目录及子文件夹中。")
      }

      Section("内置浏览器与同步") {
        Picker("默认搜索引擎", selection: $prefs.searchEngine) {
          ForEach(SearchEngine.allCases) { engine in
            Text(engine.title).tag(engine)
          }
        }

        Picker("收藏夹低频定时同步", selection: $prefs.collectionsAutoSync) {
          Text("关闭 · 仅手动与启动顺手").tag("off")
          Text("每天 1 次").tag("daily1")
          Text("每天 2 次").tag("daily2")
        }
      }

      Section("桌面体验") {
        Toggle("智能剪贴板识别", isOn: $prefs.clipboardAutoDetect)
        Toggle("后台完成通知", isOn: $prefs.notificationsEnabled)
        Toggle("菜单栏常驻图标", isOn: $prefs.menuBarEnabled)
      }

      Section("帮助") {
        LabeledContent("快捷键") {
          Button("查看全部快捷键 (⌘/)") {
            showShortcuts = true
          }
        }
      }
    }
    .formStyle(.grouped)
  }

  private func chooseOutputDirectory() {
    let panel = NSOpenPanel()
    panel.canChooseFiles = false
    panel.canChooseDirectories = true
    panel.canCreateDirectories = true
    panel.allowsMultipleSelection = false
    panel.prompt = "选择下载文件夹"
    panel.directoryURL = downloads.effectiveDownloadsDir
    guard panel.runModal() == .OK, let selected = panel.url else { return }

    savingDir = true
    dirStatusMessage = ""
    Task {
      defer { savingDir = false }
      do {
        let inspection = try await downloads.inspectOutputDir(selected)
        if inspection.sameDir {
          dirStatusMessage = "当前已使用此下载目录。"
          return
        }
        if inspection.isEmpty {
          _ = try await downloads.changeOutputDir(selected, mode: "keep")
          dirStatusMessage = "已更新下载目录：\(abbreviateHomePath(selected.path))"
          app.showToast("已更新下载目录", style: .success)
        } else {
          pendingDirChange = (selected, inspection)
        }
      } catch {
        dirStatusMessage = error.localizedDescription
        app.showToast(error.localizedDescription, style: .error)
      }
    }
  }

  private func applyOutputDirChange(_ target: URL, mode: String) {
    savingDir = true
    dirStatusMessage = ""
    Task {
      defer {
        savingDir = false
        pendingDirChange = nil
      }
      do {
        let migratedWorks = try await downloads.changeOutputDir(target, mode: mode)
        if mode == "migrate" {
          dirStatusMessage =
            "已迁移至 \(abbreviateHomePath(target.path))（更新 \(migratedWorks) 条索引）"
          app.showToast("已迁移下载目录并同步更新索引", style: .success)
        } else {
          dirStatusMessage =
            "已切换新下载目录至 \(abbreviateHomePath(target.path))（旧文件保留原位）"
          app.showToast("已更新下载目录，旧文件保留原位不断链", style: .success)
        }
      } catch {
        dirStatusMessage = error.localizedDescription
        app.showToast(error.localizedDescription, style: .error)
      }
    }
  }

  // MARK: - Environment & Extensions Tab (Native macOS Grouped Form)

  private var environmentTab: some View {
    Form {
      Section {
        if let status = downloads.dependencies {
          ForEach(status.allItems) { item in
            LabeledContent {
              HStack(spacing: 8) {
                if let ver = item.version {
                  Text(ver)
                    .font(.caption.monospaced())
                    .foregroundStyle(.secondary)
                }
                Text(item.ok ? "正常" : (item.required ? "未找到" : "可选"))
                  .font(.caption.weight(.medium))
                  .foregroundStyle(
                    item.ok ? Color.green : (item.required ? Color.orange : Color.secondary))
              }
            } label: {
              HStack(spacing: 8) {
                Circle()
                  .fill(item.ok ? Color.green : (item.required ? Color.orange : Color.secondary.opacity(0.4)))
                  .frame(width: 7, height: 7)
                VStack(alignment: .leading, spacing: 1) {
                  Text(item.name)
                  Text(item.path ?? item.subtitle)
                    .font(.caption)
                    .foregroundStyle(.secondary)
                    .lineLimit(1)
                    .truncationMode(.middle)
                }
              }
            }
          }
        } else {
          HStack(spacing: 8) {
            ProgressView().controlSize(.small)
            Text("正在检测本机组件…").foregroundStyle(.secondary)
          }
        }

        HStack {
          if runtimeManager.isInstalling {
            VStack(alignment: .leading, spacing: 4) {
              Text(runtimeManager.statusText.isEmpty ? "正在配置运行组件…" : runtimeManager.statusText)
                .font(.caption)
                .foregroundStyle(.secondary)
              ProgressView(value: runtimeManager.overallProgress)
                .progressViewStyle(.linear)
            }
            Button("取消") { runtimeManager.cancelInstall() }
          } else {
            if let err = runtimeManager.lastError, !err.isEmpty {
              Text(err).font(.caption).foregroundStyle(.orange).lineLimit(2)
            } else if downloads.dependencies?.allReady == true {
              Text("所有下载与音视频合流组件均已就绪").font(.caption).foregroundStyle(.secondary)
            } else {
              Text("自动下载经 SHA-256 校验的 Apple Silicon 原生组件").font(.caption).foregroundStyle(.secondary)
            }
            Spacer()
            Button(downloads.checkingDependencies ? "检测中…" : "重新检测") {
              Task {
                runtimeManager.invalidateCache()
                await downloads.checkDependencies(force: true)
                await runtimeManager.refreshIntegrationStatus()
              }
            }
            .disabled(downloads.checkingDependencies || runtimeManager.isInstalling)

            if downloads.dependencies?.allReady == true {
              Button("重新安装运行时") { triggerRuntimeInstall(forceAll: true) }
            } else {
              Button("一键安装缺失组件") { triggerRuntimeInstall(forceAll: false) }
                .buttonStyle(.borderedProminent)
            }
          }
        }
      } header: {
        Text("下载运行组件")
      }

      Section {
        LabeledContent {
          HStack(spacing: 8) {
            statusText(
              ok: runtimeManager.cliStatus.installed, okText: "已安装", pendingText: "未安装")
            Button(
              runtimeManager.cliStatus.pointsToCurrentBundle ? "重新安装" : "安装命令行工具"
            ) {
              Task { await runtimeManager.installCLISymlink() }
            }
            .disabled(runtimeManager.busyIntegration)
          }
        } label: {
          VStack(alignment: .leading, spacing: 1) {
            Text("fetchy 命令行工具")
            Text(
              runtimeManager.cliStatus.installed
                ? "~/.local/bin/fetchy 已链接至当前应用"
                : "创建 ~/.local/bin/fetchy 软链接，与桌面端共享资料库与登录态"
            )
            .font(.caption)
            .foregroundStyle(.secondary)
          }
        }

        if runtimeManager.cliStatus.installed && !runtimeManager.cliStatus.inLoginPath {
          VStack(alignment: .leading, spacing: 6) {
            Text("当前登录终端 PATH 尚未包含 ~/.local/bin，可将下面一行加入 ~/.zshrc：")
              .font(.caption)
              .foregroundStyle(.secondary)
            HStack(spacing: 8) {
              Text(pathExportCommand)
                .font(.system(.caption, design: .monospaced))
                .textSelection(.enabled)
              Spacer()
              Button(copiedPathCmd ? "已复制" : "复制") {
                NSPasteboard.general.clearContents()
                NSPasteboard.general.setString(pathExportCommand, forType: .string)
                copiedPathCmd = true
                DispatchQueue.main.asyncAfter(deadline: .now() + 2.0) {
                  copiedPathCmd = false
                }
              }
              .controlSize(.small)
            }
          }
        }
      } header: {
        Text("命令行工具")
      }

      Section {
        LabeledContent("Chrome 扩展") {
          HStack(spacing: 8) {
            statusText(
              ok: runtimeManager.extensionStatus.chromeConnected,
              okText: "已连接",
              pendingText: "未连接")
            Button("连接 Chrome") {
              Task { await runtimeManager.connectBrowserExtension(browser: "chrome") }
            }
            .disabled(runtimeManager.busyIntegration || downloads.dependencies?.node.ok == false)
          }
        }

        LabeledContent("Ego Lite 扩展") {
          HStack(spacing: 8) {
            statusText(
              ok: runtimeManager.extensionStatus.egoConnected,
              okText: "已连接",
              pendingText: "未连接")
            Button("连接 Ego Lite") {
              Task { await runtimeManager.connectBrowserExtension(browser: "ego") }
            }
            .disabled(runtimeManager.busyIntegration || downloads.dependencies?.node.ok == false)
          }
        }

        if !runtimeManager.extensionStatus.chromeConnected
          || !runtimeManager.extensionStatus.egoConnected
        {
          HStack {
            Text("一键注册本地通信服务，在外部浏览器侧边栏直接调用本机引擎。")
              .font(.caption)
              .foregroundStyle(.secondary)
            Spacer()
            Button("一键全部连接") {
              Task { await runtimeManager.connectBrowserExtension(browser: "all") }
            }
            .buttonStyle(.borderedProminent)
            .disabled(runtimeManager.busyIntegration || downloads.dependencies?.node.ok == false)
          }
        }

        if !runtimeManager.integrationFeedback.isEmpty {
          Text(runtimeManager.integrationFeedback)
            .font(.caption)
            .foregroundStyle(.secondary)
        }
      } header: {
        Text("浏览器扩展")
      }
    }
    .formStyle(.grouped)
  }

  @ViewBuilder
  private func statusText(ok: Bool, okText: String, pendingText: String) -> some View {
    Text(ok ? okText : pendingText)
      .font(.caption.weight(.medium))
      .foregroundStyle(ok ? Color.green : Color.secondary)
  }

  private func triggerRuntimeInstall(forceAll: Bool) {
    runtimeManager.installMissingRuntime(
      currentStatus: downloads.dependencies,
      forceAll: forceAll
    ) {
      await downloads.checkDependencies(force: true)
      await runtimeManager.refreshIntegrationStatus()
      app.showToast("运行组件已安装就绪", style: .success)
    }
  }
}

// MARK: - Two-Path Output Directory Change Confirmation Sheet

private struct OutputDirChangeSheet: View {
  let inspection: OutputDirInspection
  let busy: Bool
  let onCancel: () -> Void
  let onChooseMode: (String) -> Void

  private var migrateDisabledReason: String? {
    if inspection.hasActiveDownloads {
      return "当前有进行中的下载任务，无法整库迁移。"
    }
    if inspection.isNested {
      return "新旧目录存在嵌套包含关系，无法整库迁移。"
    }
    return nil
  }

  var body: some View {
    VStack(alignment: .leading, spacing: 16) {
      HStack(spacing: 12) {
        FetchyDuotoneIcon(name: .folderOpen, size: 28, color: fetchyAccent)
        VStack(alignment: .leading, spacing: 3) {
          Text("更改默认下载目录").font(.headline)
          Text(
            "原目录包含 \(inspection.fileCount) 个文件、\(inspection.subfolderCount) 个子文件夹（索引 \(inspection.indexedWorkCount) 项）。请选择如何处理现有内容："
          )
          .font(.callout)
          .foregroundStyle(.secondary)
          .fixedSize(horizontal: false, vertical: true)
        }
      }

      VStack(alignment: .leading, spacing: 6) {
        HStack {
          Text("原目录").font(.caption).foregroundStyle(.secondary).frame(width: 48, alignment: .leading)
          Text(abbreviateHomePath(inspection.currentDir))
            .font(.caption.monospaced())
            .lineLimit(1)
            .truncationMode(.middle)
        }
        HStack {
          Text("新目录").font(.caption).foregroundStyle(.secondary).frame(width: 48, alignment: .leading)
          Text(abbreviateHomePath(inspection.targetDir))
            .font(.caption.monospaced())
            .foregroundStyle(fetchyAccent)
            .lineLimit(1)
            .truncationMode(.middle)
        }
      }
      .padding(10)
      .frame(maxWidth: .infinity, alignment: .leading)
      .background(
        RoundedRectangle(cornerRadius: 8, style: .continuous)
          .fill(FetchyTheme.subtleSurface)
      )

      VStack(alignment: .leading, spacing: 10) {
        VStack(alignment: .leading, spacing: 4) {
          Text("仅对新下载生效（推荐）").font(.callout.weight(.semibold))
          Text("旧文件保留在原目录不动，仍可在「全部下载」中搜索、快速查看和在访达中定位；侧栏子文件夹树切换为展示新目录。")
            .font(.caption)
            .foregroundStyle(.secondary)
            .fixedSize(horizontal: false, vertical: true)
        }

        Divider()

        VStack(alignment: .leading, spacing: 4) {
          Text("迁移现有文件与子文件夹到新目录").font(.callout.weight(.semibold))
          if let reason = migrateDisabledReason {
            Text(reason)
              .font(.caption)
              .foregroundStyle(.orange)
          } else {
            Text("同卷原子移动、跨卷校验复制，并在数据库事务内同步更新所有作品路径。")
              .font(.caption)
              .foregroundStyle(.secondary)
              .fixedSize(horizontal: false, vertical: true)
          }
        }
      }

      HStack {
        Button("取消", action: onCancel)
          .keyboardShortcut(.cancelAction)
          .disabled(busy)
        Spacer()
        Button("迁移全部文件并切换") {
          onChooseMode("migrate")
        }
        .disabled(busy || migrateDisabledReason != nil)
        Button("仅对新下载生效") {
          onChooseMode("keep")
        }
        .buttonStyle(.borderedProminent)
        .keyboardShortcut(.defaultAction)
        .disabled(busy)
      }
    }
    .padding(22)
    .frame(width: 500)
  }
}

func abbreviateHomePath(_ path: String) -> String {
  let home = FileManager.default.homeDirectoryForCurrentUser.path
  return path.hasPrefix(home) ? "~" + path.dropFirst(home.count) : path
}
