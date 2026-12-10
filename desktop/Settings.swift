import AppKit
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
  var missingCoreNames: [String] {
    [node, ytdlp, ffmpeg].filter { !$0.ok }.map(\.name)
  }

  static func parse(_ raw: [String: Any]?, localNode: NodeRuntimeInfo?) -> DependencyStatus {
    func parseEntry(
      _ keys: [String], id: String, name: String, subtitle: String, required: Bool
    ) -> DependencyItem {
      var dict: [String: Any]?
      for key in keys {
        if let found = raw?[key] as? [String: Any] {
          dict = found
          break
        }
      }
      let ok = (dict?["ok"] as? Bool) ?? (dict?["available"] as? Bool) ?? false
      let version = (dict?["version"] as? String).flatMap { $0.isEmpty ? nil : $0 }
      let path = (dict?["path"] as? String).flatMap { $0.isEmpty ? nil : $0 }
      return DependencyItem(
        id: id, name: name, subtitle: subtitle, ok: ok, version: version, path: path,
        required: required)
    }

    var nodeItem = parseEntry(
      ["node"], id: "node", name: "Node.js 22.13+", subtitle: "核心下载引擎与本地守护进程运行时",
      required: true)
    if !nodeItem.ok, let localNode {
      nodeItem = DependencyItem(
        id: "node",
        name: "Node.js 22.13+",
        subtitle: "核心下载引擎与本地守护进程运行时",
        ok: localNode.isSupported,
        version: localNode.version,
        path: localNode.path,
        required: true)
    } else if nodeItem.path == nil, let localNode {
      nodeItem = DependencyItem(
        id: "node",
        name: "Node.js 22.13+",
        subtitle: "核心下载引擎与本地守护进程运行时",
        ok: nodeItem.ok,
        version: nodeItem.version ?? localNode.version,
        path: localNode.path,
        required: true)
    }

    let ytdlpItem = parseEntry(
      ["ytdlp", "ytDlp", "yt-dlp"], id: "ytdlp", name: "yt-dlp",
      subtitle: "解析与下载各平台高清视频流", required: true)
    let ffmpegItem = parseEntry(
      ["ffmpeg"], id: "ffmpeg", name: "FFmpeg",
      subtitle: "音视频合流与标准 MP4 转封装", required: true)
    let ffprobeItem = parseEntry(
      ["ffprobe"], id: "ffprobe", name: "ffprobe",
      subtitle: "校验视频编码与音轨完整性", required: false)

    return DependencyStatus(
      node: nodeItem, ytdlp: ytdlpItem, ffmpeg: ffmpegItem, ffprobe: ffprobeItem)
  }
}

enum SettingsTab: String, CaseIterable, Identifiable {
  case general
  case environment
  case shortcuts

  var id: String { rawValue }

  var title: String {
    switch self {
    case .general: return "通用"
    case .environment: return "环境检查"
    case .shortcuts: return "快捷键"
    }
  }

  var symbol: String {
    switch self {
    case .general: return "gearshape"
    case .environment: return "stethoscope"
    case .shortcuts: return "keyboard"
    }
  }
}

@MainActor final class SettingsNavigationModel: ObservableObject {
  @Published var tab: SettingsTab = .general
}

@MainActor final class SettingsWindowController: NSObject, NSWindowDelegate {
  static let shared = SettingsWindowController()

  private var window: NSWindow?
  private let nav = SettingsNavigationModel()

  func open(app: AppState, tab: SettingsTab = .general) {
    nav.tab = tab
    if let window {
      window.makeKeyAndOrderFront(nil)
      NSApp.activate(ignoringOtherApps: true)
      if tab == .environment {
        Task { await app.downloads.checkDependencies(force: true) }
      }
      return
    }

    let root = SettingsView(downloads: app.downloads, nav: nav)
      .environmentObject(app)
      .environmentObject(FetchyPrefs.shared)

    let host = NSHostingController(rootView: root)
    let win = NSWindow(
      contentRect: NSRect(x: 0, y: 0, width: 580, height: 480),
      styleMask: [.titled, .closable, .miniaturizable],
      backing: .buffered,
      defer: false
    )
    win.title = "Fetchy 设置"
    win.contentViewController = host
    win.isReleasedWhenClosed = false
    win.delegate = self
    win.center()
    win.makeKeyAndOrderFront(nil)
    NSApp.activate(ignoringOtherApps: true)
    window = win

    if tab == .environment {
      Task { await app.downloads.checkDependencies(force: true) }
    }
  }
}

struct SettingsView: View {
  @EnvironmentObject var app: AppState
  @EnvironmentObject var prefs: FetchyPrefs
  @ObservedObject var downloads: DownloadsModel
  @ObservedObject var nav: SettingsNavigationModel
  @State private var copiedInstallCmd = false
  @State private var savingDir = false
  @State private var dirStatusMessage = ""

  private let brewCommand = "brew install node yt-dlp ffmpeg"

  var body: some View {
    VStack(spacing: 0) {
      // Native tab strip
      HStack(spacing: 6) {
        ForEach(SettingsTab.allCases) { tab in
          let active = nav.tab == tab
          Button {
            nav.tab = tab
            if tab == .environment && downloads.dependencies == nil {
              Task { await downloads.checkDependencies(force: true) }
            }
          } label: {
            VStack(spacing: 4) {
              Image(systemName: tab.symbol)
                .font(.system(size: 16, weight: active ? .semibold : .regular))
              Text(tab.title)
                .font(.caption.weight(active ? .semibold : .regular))
            }
            .foregroundStyle(active ? fetchyAccent : .secondary)
            .frame(width: 84, height: 46)
            .background {
              RoundedRectangle(cornerRadius: 8, style: .continuous)
                .fill(active ? fetchyAccent.opacity(0.12) : Color.clear)
            }
          }
          .buttonStyle(.plain)
        }
      }
      .padding(.vertical, 10)
      .frame(maxWidth: .infinity)
      .background(.bar)

      Divider()

      Group {
        switch nav.tab {
        case .general:
          generalTab
        case .environment:
          environmentTab
        case .shortcuts:
          shortcutsTab
        }
      }
      .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
    }
    .frame(width: 580, height: 480)
    .tint(fetchyAccent)
    .task {
      await downloads.loadOutputDirFromSettings()
      if downloads.dependencies == nil {
        await downloads.checkDependencies(force: false)
      }
    }
  }

  // MARK: - General Tab

  private var generalTab: some View {
    ScrollView {
      VStack(alignment: .leading, spacing: 18) {
        // Download directory
        VStack(alignment: .leading, spacing: 8) {
          Text("下载位置").font(.headline)
          HStack(spacing: 10) {
            Image(systemName: "folder.fill")
              .foregroundStyle(fetchyAccent)
              .font(.title3)
            VStack(alignment: .leading, spacing: 2) {
              Text(abbreviateHomePath(downloads.effectiveDownloadsDir.path))
                .font(.callout.weight(.medium))
                .lineLimit(1)
                .truncationMode(.middle)
              Text("下载的视频、图片与 Markdown 笔记都会直接保存在此目录中。")
                .font(.caption)
                .foregroundStyle(.secondary)
            }
            Spacer(minLength: 8)
            Button(savingDir ? "保存中…" : "更改目录…") {
              chooseOutputDirectory()
            }
            .disabled(savingDir)
            Button("在访达中打开") {
              downloads.openDownloadsFolder()
            }
          }
          .padding(12)
          .background(
            RoundedRectangle(cornerRadius: 10, style: .continuous)
              .fill(Color(nsColor: .controlBackgroundColor))
              .overlay(
                RoundedRectangle(cornerRadius: 10, style: .continuous)
                  .strokeBorder(Color.primary.opacity(0.07), lineWidth: 1)
              )
          )

          if !dirStatusMessage.isEmpty {
            Text(dirStatusMessage)
              .font(.caption)
              .foregroundStyle(.secondary)
          }
        }

        // Browser Search Engine
        VStack(alignment: .leading, spacing: 8) {
          Text("内置浏览器").font(.headline)
          HStack {
            VStack(alignment: .leading, spacing: 2) {
              Text("默认搜索引擎").font(.callout.weight(.medium))
              Text("在浏览器地址栏输入关键词时使用的搜索引擎。")
                .font(.caption).foregroundStyle(.secondary)
            }
            Spacer()
            Picker("", selection: $prefs.searchEngine) {
              ForEach(SearchEngine.allCases) { engine in
                Text(engine.title).tag(engine)
              }
            }
            .labelsHidden()
            .frame(width: 170)
          }
          .padding(12)
          .background(
            RoundedRectangle(cornerRadius: 10, style: .continuous)
              .fill(Color(nsColor: .controlBackgroundColor))
              .overlay(
                RoundedRectangle(cornerRadius: 10, style: .continuous)
                  .strokeBorder(Color.primary.opacity(0.07), lineWidth: 1)
              )
          )
        }

        // System integration toggles
        VStack(alignment: .leading, spacing: 8) {
          Text("桌面体验").font(.headline)
          VStack(spacing: 0) {
            prefToggleRow(
              title: "智能剪贴板识别",
              subtitle: "切回 Fetchy 窗口时，自动检测剪贴板里的支持平台链接并提示一键下载。",
              isOn: $prefs.clipboardAutoDetect)
            Divider().padding(.leading, 12)
            prefToggleRow(
              title: "后台完成通知",
              subtitle: "当 Fetchy 在后台运行时，下载完成或失败通过系统通知横幅提醒。",
              isOn: $prefs.notificationsEnabled)
            Divider().padding(.leading, 12)
            prefToggleRow(
              title: "菜单栏常驻图标",
              subtitle: "在 macOS 顶部菜单栏显示快捷图标，随时粘贴下载或查看进度。",
              isOn: $prefs.menuBarEnabled)
          }
          .background(
            RoundedRectangle(cornerRadius: 10, style: .continuous)
              .fill(Color(nsColor: .controlBackgroundColor))
              .overlay(
                RoundedRectangle(cornerRadius: 10, style: .continuous)
                  .strokeBorder(Color.primary.opacity(0.07), lineWidth: 1)
              )
          )
        }
      }
      .padding(20)
    }
  }

  private func prefToggleRow(title: String, subtitle: String, isOn: Binding<Bool>) -> some View {
    Toggle(isOn: isOn) {
      VStack(alignment: .leading, spacing: 2) {
        Text(title).font(.callout.weight(.medium))
        Text(subtitle).font(.caption).foregroundStyle(.secondary)
      }
    }
    .toggleStyle(.switch)
    .padding(12)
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
        try await downloads.saveOutputDir(selected)
        dirStatusMessage = "已更新下载目录：\(abbreviateHomePath(selected.path))"
        app.showToast("已更新下载目录", style: .success)
      } catch {
        dirStatusMessage = error.localizedDescription
      }
    }
  }

  // MARK: - Environment Health Tab

  private var environmentTab: some View {
    ScrollView {
      VStack(alignment: .leading, spacing: 14) {
        HStack {
          VStack(alignment: .leading, spacing: 3) {
            Text("本机下载依赖").font(.headline)
            Text("Fetchy 通过 Node.js、yt-dlp 与 FFmpeg 完成解析、高速下载与音视频合流。")
              .font(.caption)
              .foregroundStyle(.secondary)
          }
          Spacer()
          Button {
            Task {
              NodeRuntimeResolver.shared.invalidate()
              await downloads.checkDependencies(force: true)
            }
          } label: {
            if downloads.checkingDependencies {
              HStack(spacing: 6) {
                ProgressView().controlSize(.small)
                Text("检测中…")
              }
            } else {
              Label("重新检测", systemImage: "arrow.clockwise")
            }
          }
          .disabled(downloads.checkingDependencies)
        }

        if let status = downloads.dependencies {
          VStack(spacing: 8) {
            ForEach(status.allItems) { item in
              HStack(spacing: 12) {
                Image(
                  systemName: item.ok
                    ? "checkmark.circle.fill"
                    : (item.required ? "exclamationmark.triangle.fill" : "info.circle.fill")
                )
                .font(.title3)
                .foregroundStyle(item.ok ? Color.green : (item.required ? Color.orange : Color.secondary))

                VStack(alignment: .leading, spacing: 2) {
                  HStack(spacing: 6) {
                    Text(item.name).font(.callout.weight(.semibold))
                    if let ver = item.version {
                      Text(ver)
                        .font(.caption2.monospaced())
                        .foregroundStyle(.secondary)
                        .padding(.horizontal, 6).padding(.vertical, 1)
                        .background(Capsule().fill(Color.primary.opacity(0.06)))
                    }
                  }
                  Text(item.path ?? item.subtitle)
                    .font(.caption)
                    .foregroundStyle(.secondary)
                    .lineLimit(1)
                    .truncationMode(.middle)
                }

                Spacer()

                Text(item.ok ? "正常" : (item.required ? "未找到" : "可选"))
                  .font(.caption.weight(.medium))
                  .foregroundStyle(item.ok ? Color.green : (item.required ? Color.orange : Color.secondary))
              }
              .padding(.horizontal, 12).padding(.vertical, 10)
              .background(
                RoundedRectangle(cornerRadius: 10, style: .continuous)
                  .fill(Color(nsColor: .controlBackgroundColor))
                  .overlay(
                    RoundedRectangle(cornerRadius: 10, style: .continuous)
                      .strokeBorder(
                        item.ok
                          ? Color.primary.opacity(0.06)
                          : (item.required ? Color.orange.opacity(0.35) : Color.primary.opacity(0.06)),
                        lineWidth: 1)
                  )
              )
            }
          }
        } else {
          HStack(spacing: 10) {
            ProgressView().controlSize(.small)
            Text("正在检测本机环境…").font(.callout).foregroundStyle(.secondary)
          }
          .frame(maxWidth: .infinity, minHeight: 140)
        }

        // Homebrew install helper card
        VStack(alignment: .leading, spacing: 8) {
          Text("一键安装 / 更新依赖").font(.callout.weight(.semibold))
          HStack(spacing: 10) {
            Text(brewCommand)
              .font(.system(.caption, design: .monospaced))
              .textSelection(.enabled)
              .padding(.horizontal, 10).padding(.vertical, 7)
              .frame(maxWidth: .infinity, alignment: .leading)
              .background(
                RoundedRectangle(cornerRadius: 7, style: .continuous)
                  .fill(Color(nsColor: .textBackgroundColor))
              )
            Button {
              NSPasteboard.general.clearContents()
              NSPasteboard.general.setString(brewCommand, forType: .string)
              copiedInstallCmd = true
              DispatchQueue.main.asyncAfter(deadline: .now() + 2.0) {
                copiedInstallCmd = false
              }
            } label: {
              Label(
                copiedInstallCmd ? "已复制命令" : "复制 Homebrew 安装命令",
                systemImage: copiedInstallCmd ? "checkmark" : "doc.on.doc")
            }
            .buttonStyle(.borderedProminent)
            .controlSize(.small)
          }
          Text("在「终端」粘贴运行后，点击上方「重新检测」即可立即生效。")
            .font(.caption)
            .foregroundStyle(.secondary)
        }
        .padding(12)
        .background(
          RoundedRectangle(cornerRadius: 10, style: .continuous)
            .fill(Color.primary.opacity(0.035))
            .overlay(
              RoundedRectangle(cornerRadius: 10, style: .continuous)
                .strokeBorder(Color.primary.opacity(0.07), lineWidth: 1)
            )
        )
      }
      .padding(20)
    }
  }

  // MARK: - Shortcuts Tab

  private var shortcutsTab: some View {
    let items: [(key: String, desc: String)] = [
      ("⌘1 / ⌘2 / ⌘3", "切换 下载 / 浏览器 / 账号"),
      ("⌘V", "在下载页直接粘贴剪贴板链接并加入下载"),
      ("Space", "快速查看选中的视频、图片或网页"),
      ("⌘I", "显示 / 隐藏右侧详情检查器"),
      ("⌘F", "搜索已下载内容 / 浏览器页内查找"),
      ("⌘,", "打开 Fetchy 设置"),
      ("⌘O", "导入收藏清单 (JSON)"),
      ("⌘L", "聚焦浏览器地址栏"),
      ("⌘R", "重新加载当前网页"),
      ("⌘\\", "展开 / 收起浏览器右侧媒体嗅探栏"),
      ("⌘[ / ⌘]", "浏览器后退 / 前进"),
      ("⌘+ / ⌘- / ⌘0", "放大 / 缩小 / 重置网页缩放"),
      ("⇧⌘H", "回到浏览器起始页"),
      ("Delete", "将选中的下载条目移到废纸篓"),
    ]

    return ScrollView {
      VStack(spacing: 0) {
        ForEach(Array(items.enumerated()), id: \.offset) { index, row in
          HStack {
            Text(row.desc)
              .font(.callout)
            Spacer()
            Text(row.key)
              .font(.system(.caption, design: .monospaced).weight(.semibold))
              .foregroundStyle(.secondary)
              .padding(.horizontal, 8).padding(.vertical, 3)
              .background(
                RoundedRectangle(cornerRadius: 5, style: .continuous)
                  .fill(Color.primary.opacity(0.07))
              )
          }
          .padding(.horizontal, 14).padding(.vertical, 9)
          if index + 1 < items.count {
            Divider().padding(.leading, 14)
          }
        }
      }
      .background(
        RoundedRectangle(cornerRadius: 10, style: .continuous)
          .fill(Color(nsColor: .controlBackgroundColor))
          .overlay(
            RoundedRectangle(cornerRadius: 10, style: .continuous)
              .strokeBorder(Color.primary.opacity(0.07), lineWidth: 1)
          )
      )
      .padding(20)
    }
  }
}

func abbreviateHomePath(_ path: String) -> String {
  let home = FileManager.default.homeDirectoryForCurrentUser.path
  return path.hasPrefix(home) ? "~" + path.dropFirst(home.count) : path
}
