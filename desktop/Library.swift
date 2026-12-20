import AVFoundation
import AppKit
import ImageIO
import SwiftUI
import UniformTypeIdentifiers

/// Decoded covers, shared by the grid, list, and inspector so scrolling does not decode again.
let coverCache: NSCache<NSURL, NSImage> = {
  let cache = NSCache<NSURL, NSImage>()
  cache.countLimit = 400
  return cache
}()

struct CoverImage: View {
  let url: URL?
  let kind: String?
  var symbol: Font = .largeTitle
  @State private var image: NSImage?

  var body: some View {
    ZStack {
      Rectangle().fill(Color.primary.opacity(0.06))
      if let image {
        Image(nsImage: image).resizable().scaledToFill()
      } else {
        Image(systemName: kind == "video" ? "play.rectangle" : "photo.on.rectangle")
          .font(symbol).foregroundStyle(.tertiary)
      }
    }
    .clipped()
    .task(id: url) { image = await load() }
  }

  private func load() async -> NSImage? {
    guard let url else { return nil }
    if let hit = coverCache.object(forKey: url as NSURL) { return hit }
    let frame: CGImage?
    if kind == "video" {
      let asset = AVURLAsset(url: url)
      let generator = AVAssetImageGenerator(asset: asset)
      generator.appliesPreferredTrackTransform = true
      generator.maximumSize = CGSize(width: 480, height: 480)
      var targetTime = CMTime.zero
      if let duration = try? await asset.load(.duration) {
        let secs = CMTimeGetSeconds(duration)
        if secs.isFinite && secs > 0.2 {
          let offset = min(1.5, secs * 0.15)
          targetTime = CMTime(seconds: offset, preferredTimescale: 600)
        }
      }
      if let img = try? await generator.image(at: targetTime).image {
        frame = img
      } else {
        frame = try? await generator.image(at: .zero).image
      }
    } else {
      frame = await Task.detached(priority: .utility) { () -> CGImage? in
        let options =
          [
            kCGImageSourceCreateThumbnailFromImageAlways: true,
            kCGImageSourceCreateThumbnailWithTransform: true,
            kCGImageSourceThumbnailMaxPixelSize: 480,
          ] as CFDictionary
        guard let source = CGImageSourceCreateWithURL(url as CFURL, nil) else { return nil }
        return CGImageSourceCreateThumbnailAtIndex(source, 0, options)
      }.value
    }
    guard let frame else { return nil }
    let image = NSImage(cgImage: frame, size: .zero)
    coverCache.setObject(image, forKey: url as NSURL)
    return image
  }
}

struct EntryCard: View {
  let entry: LibraryEntry
  let selected: Bool
  let onReveal: () -> Void
  let onQuickLook: () -> Void
  @State private var hovering = false

  var body: some View {
    VStack(alignment: .leading, spacing: 8) {
      Color.clear
        .aspectRatio(16 / 10, contentMode: .fit)
        .overlay {
          CoverImage(
            url: entry.cover,
            kind: entry.coverKind ?? (entry.kind == "video" ? "video" : nil))
        }
        .clipShape(RoundedRectangle(cornerRadius: 8, style: .continuous))
        .overlay {
          RoundedRectangle(cornerRadius: 8, style: .continuous)
            .strokeBorder(
              selected ? fetchyAccent : Color.primary.opacity(0.08),
              lineWidth: selected ? 2.5 : 1)
        }
        .overlay(alignment: .topLeading) { kindBadge }
        .overlay(alignment: .topTrailing) {
          if selected {
            Image(systemName: "checkmark.circle.fill")
              .symbolRenderingMode(.palette)
              .foregroundStyle(.white, fetchyAccent)
              .font(.title2).padding(6)
          } else if hovering {
            HStack(spacing: 4) {
              if !entry.quickLookTargets.isEmpty {
                Button(action: onQuickLook) {
                  Image(systemName: "eye.fill")
                    .font(.caption.weight(.semibold))
                    .foregroundStyle(.white)
                    .padding(6)
                    .background(Circle().fill(Color.black.opacity(0.6)))
                }
                .buttonStyle(.plain)
                .help("快速查看 (Space)")
              }
              Button(action: onReveal) {
                Image(systemName: "folder.fill")
                  .font(.caption.weight(.semibold))
                  .foregroundStyle(.white)
                  .padding(6)
                  .background(Circle().fill(Color.black.opacity(0.6)))
              }
              .buttonStyle(.plain)
              .help("在访达中显示文件")
            }
            .padding(6)
          }
        }
      VStack(alignment: .leading, spacing: 3) {
        Text(entry.title).font(.callout.weight(.medium)).lineLimit(2, reservesSpace: true)
        HStack(spacing: 4) {
          Text(entry.meta).font(.caption).foregroundStyle(.secondary).lineLimit(1)
          if !entry.relativeDateText.isEmpty {
            Spacer(minLength: 4)
            Text(entry.relativeDateText).font(.caption2).foregroundStyle(.tertiary).lineLimit(1)
          }
        }
      }
      .padding(.horizontal, 2)
    }
    .padding(6)
    .background {
      RoundedRectangle(cornerRadius: 12, style: .continuous)
        .fill(
          selected
            ? fetchyAccent.opacity(0.12) : hovering ? Color.primary.opacity(0.05) : Color.clear)
    }
    .contentShape(RoundedRectangle(cornerRadius: 12, style: .continuous))
    .onHover { hovering = $0 }
    .help(entry.title)
  }

  @ViewBuilder var kindBadge: some View {
    if entry.kind == "video" || entry.kind == "audio" {
      Image(systemName: entry.kind == "video" ? "play.fill" : "waveform")
        .font(.caption2.weight(.bold)).foregroundStyle(.white)
        .padding(5)
        .background(Circle().fill(Color.black.opacity(0.58)))
        .padding(6)
    } else if entry.mediaCount > 1 {
      Text("\(entry.mediaCount) 张图")
        .font(.caption2.weight(.semibold)).monospacedDigit()
        .foregroundStyle(.white)
        .padding(.horizontal, 6).padding(.vertical, 3)
        .background(Capsule().fill(Color.black.opacity(0.58)))
        .padding(6)
    }
  }
}

private struct EntryListRow: View {
  let entry: LibraryEntry
  let selected: Bool
  let onOpen: () -> Void
  let onReveal: () -> Void
  let onQuickLook: () -> Void
  @State private var hovering = false

  var body: some View {
    HStack(spacing: 12) {
      Color.clear
        .frame(width: 72, height: 45)
        .overlay {
          CoverImage(
            url: entry.cover,
            kind: entry.coverKind ?? (entry.kind == "video" ? "video" : nil),
            symbol: .callout)
        }
        .clipShape(RoundedRectangle(cornerRadius: 6, style: .continuous))
        .overlay {
          RoundedRectangle(cornerRadius: 6, style: .continuous)
            .strokeBorder(Color.primary.opacity(0.08), lineWidth: 0.75)
        }

      VStack(alignment: .leading, spacing: 4) {
        Text(entry.title)
          .font(.callout.weight(.medium))
          .lineLimit(1)

        HStack(spacing: 6) {
          Text(platformName(entry.platform))
            .font(.caption2.weight(.semibold))
            .foregroundStyle(fetchyAccent)
            .padding(.horizontal, 6).padding(.vertical, 1)
            .background(Capsule().fill(fetchyAccent.opacity(0.12)))

          Text(kindDetail)
            .font(.caption)
            .foregroundStyle(.secondary)
            .lineLimit(1)

          if !entry.author.isEmpty {
            Text("· \(entry.author)")
              .font(.caption)
              .foregroundStyle(.secondary)
              .lineLimit(1)
          }
        }
      }

      Spacer(minLength: 8)

      if !entry.relativeDateText.isEmpty {
        Text(entry.relativeDateText)
          .font(.caption)
          .foregroundStyle(.tertiary)
          .monospacedDigit()
      }

      HStack(spacing: 6) {
        if !entry.quickLookTargets.isEmpty {
          Button(action: onQuickLook) {
            Image(systemName: "eye")
          }
          .buttonStyle(.borderless)
          .foregroundStyle(.secondary)
          .help("快速查看 (Space)")
        }
        Button("打开", action: onOpen).controlSize(.small)
        Button(action: onReveal) {
          Image(systemName: "folder")
        }
        .buttonStyle(.borderless)
        .foregroundStyle(.secondary)
        .help("在访达中显示")
      }
    }
    .padding(.horizontal, 10).padding(.vertical, 7)
    .background {
      RoundedRectangle(cornerRadius: 9, style: .continuous)
        .fill(
          selected
            ? fetchyAccent.opacity(0.12)
            : (hovering ? Color.primary.opacity(0.045) : Color(nsColor: .controlBackgroundColor)))
        .overlay {
          RoundedRectangle(cornerRadius: 9, style: .continuous)
            .strokeBorder(
              selected ? fetchyAccent : Color.primary.opacity(0.06), lineWidth: 1)
        }
    }
    .contentShape(RoundedRectangle(cornerRadius: 9, style: .continuous))
    .onHover { hovering = $0 }
  }

  private var kindDetail: String {
    if entry.mediaCount > 1 {
      return "\(entry.kindName) · \(entry.mediaCount) 个文件"
    }
    return entry.kindName
  }
}

enum LibraryFilter: String, CaseIterable, Identifiable {
  case all, video, post, failed
  var id: String { rawValue }
  var title: String {
    switch self {
    case .all: return "全部"
    case .video: return "视频"
    case .post: return "图文"
    case .failed: return "失败"
    }
  }
}

enum LibrarySort: String, CaseIterable, Identifiable {
  case newest
  case oldest
  case title
  case platform

  var id: String { rawValue }

  var title: String {
    switch self {
    case .newest: return "最新下载"
    case .oldest: return "最早下载"
    case .title: return "按标题"
    case .platform: return "按平台"
    }
  }
}

/// Flat single-page Downloads & Library workspace with drag-and-drop, Quick Look, Inspector, and smart capture.
struct DownloadsHomePane: View {
  @EnvironmentObject var app: AppState
  @ObservedObject var downloads: DownloadsModel
  @ObservedObject private var prefs = FetchyPrefs.shared
  @ObservedObject private var runtimeManager = RuntimeManager.shared
  @AppStorage("library.view") private var viewMode = "grid"
  @AppStorage("library.sort") private var sortRaw = LibrarySort.newest.rawValue
  @State private var filter: LibraryFilter = .all
  @State private var platformFilter = ""
  @State private var text = ""
  @State private var entries: [LibraryEntry] = []
  @State private var loaded = false
  @State private var loadError: String?
  @State private var more = false
  @State private var loadingMore = false
  @State private var totalCount: Int?
  @State private var scopeKey = ""
  @State private var selection: Set<String> = []
  @State private var anchor: String?
  @State private var showInspector = false
  @State private var renaming: LibraryEntry?
  @State private var newTitle = ""
  @State private var deleting: [LibraryEntry] = []
  @State private var submittingUrl = false
  @State private var preview: ManifestPreview?
  @State private var isDropTargeted = false
  @State private var dismissedDepBanner = false

  // Smart Clipboard Pill state
  @State private var lastCheckedPasteboardCount = -1
  @State private var clipboardCandidate: (url: String, platform: String)?
  @State private var dismissedClipboardURLs: Set<String> = []

  @FocusState private var gridFocused: Bool
  @FocusState private var omniboxFocused: Bool
  private let commands = LocalCommands()

  private var sort: LibrarySort {
    LibrarySort(rawValue: sortRaw) ?? .newest
  }

  /// Detect pasted links (with or without https://) even when wrapped in share copy or across multiple lines.
  private var detectedLinks: [String] {
    extractDownloadableURLs(from: text)
  }

  private var detectedLink: String? { detectedLinks.first }

  private var query: String { detectedLink == nil ? text.trimmingCharacters(in: .whitespaces) : "" }
  private var selected: [LibraryEntry] { entries.filter { selection.contains($0.id) } }

  private var inspectedEntry: LibraryEntry? {
    if let firstSelected = selected.first { return firstSelected }
    return entries.first
  }

  private var kindParam: String {
    switch filter {
    case .video: return "video"
    case .post: return "post"
    default: return ""
    }
  }

  private var scope: [String] { [platformFilter, "", kindParam, sort.rawValue] }

  private var sortedPlatforms: [(key: String, value: Int)] {
    downloads.stats.platforms.sorted { $0.value > $1.value }
  }

  private var showMissingDepBanner: Bool {
    guard !dismissedDepBanner, let deps = downloads.dependencies else { return false }
    return !deps.ytdlp.ok || !deps.ffmpeg.ok || !deps.node.ok
  }

  var body: some View {
    HStack(spacing: 0) {
      ZStack {
        VStack(spacing: 0) {
          if showMissingDepBanner {
            dependencyBanner
            Divider()
          }

          if let clip = clipboardCandidate {
            clipboardPillBanner(clip)
            Divider()
          }

          omniboxBar
          Divider()

          ScrollView {
            VStack(alignment: .leading, spacing: 18) {
              if !downloads.active.isEmpty {
                ActiveDownloadsSection(downloads: downloads)
              }

              if filter != .failed && !downloads.failed.isEmpty {
                InlineFailedDownloadsSection(downloads: downloads) {
                  filter = .failed
                }
              }

              filterBar

              if filter == .failed {
                FailedDownloadsSection(downloads: downloads)
              } else if !loaded {
                ProgressView("正在加载下载列表…")
                  .frame(maxWidth: .infinity, minHeight: 240)
              } else if let loadError, entries.isEmpty {
                errorRecoveryState(loadError)
              } else if entries.isEmpty {
                emptyState
              } else if viewMode == "list" {
                listView
              } else {
                gridView
              }

              if loadingMore {
                HStack(spacing: 8) {
                  ProgressView().controlSize(.small)
                  Text("正在加载更多…").font(.caption).foregroundStyle(.secondary)
                }
                .frame(maxWidth: .infinity)
                .padding(.vertical, 8)
              }
            }
            .padding(20)
            .frame(maxWidth: .infinity, alignment: .top)
          }

          bottomBar
        }

        // Translucent dashed drop overlay when dragging links or manifest JSON over window
        if isDropTargeted {
          dropOverlay
            .transition(.opacity)
            .zIndex(50)
        }
      }
      .onDrop(of: [.fileURL, .url, .plainText], isTargeted: $isDropTargeted) { providers in
        handleDrop(providers)
      }

      if showInspector, let entry = inspectedEntry {
        Divider()
        EntryInspectorView(
          entry: entry,
          onClose: { withAnimation(.snappy(duration: 0.2)) { showInspector = false } },
          onOpen: { open([entry]) },
          onReveal: { reveal([entry]) },
          onRename: { startRename(entry) },
          onDelete: { deleting = [entry] },
          onOpenSource: { app.open($0) },
          onCopySource: { copyString($0, label: "已复制原帖链接") },
          onQuickLook: { urls, idx in QuickLookCoordinator.shared.preview(urls: urls, startIndex: idx) }
        )
        .transition(.move(edge: .trailing))
      }
    }
    .navigationTitle("Fetchy")
    .task {
      await downloads.checkDependencies(force: false)
      checkClipboardForSmartPill(force: false)
    }
    .task(id: ([query] + scope).joined(separator: "\u{1f}")) {
      if !query.isEmpty { try? await Task.sleep(nanoseconds: 180_000_000) }
      guard !Task.isCancelled else { return }
      await reload()
    }
    .onReceive(NotificationCenter.default.publisher(for: NSApplication.didBecomeActiveNotification)) { _ in
      checkClipboardForSmartPill(force: false)
    }
    .onChange(of: downloads.revision) { _, _ in Task { await reload() } }
    .onChange(of: downloads.notice) { _, newNotice in
      if !newNotice.isEmpty {
        let code = downloads.noticeCode
        downloads.notice = ""
        downloads.noticeCode = nil
        app.showFailureToast(newNotice, code: code)
      }
    }
    .onChange(of: filter) { _, _ in selection.removeAll() }
    .onChange(of: selection) { _, _ in
      if let first = selected.first {
        QuickLookCoordinator.shared.updateIfVisible(urls: first.quickLookTargets)
      }
    }
    .onChange(of: app.openImportManifestToken) { _, _ in
      selectManifest()
    }
    .onChange(of: app.focusSearchToken) { _, _ in
      guard app.pane == .downloads else { return }
      omniboxFocused = true
    }
    .onChange(of: app.toggleInspectorToken) { _, _ in
      guard app.pane == .downloads else { return }
      withAnimation(.snappy(duration: 0.2)) {
        if showInspector {
          showInspector = false
        } else {
          if selection.isEmpty, let first = entries.first {
            selection = [first.id]
          }
          if inspectedEntry != nil { showInspector = true }
        }
      }
    }
    .onChange(of: app.quickLookToken) { _, _ in
      guard app.pane == .downloads else { return }
      triggerQuickLook()
    }
    .sheet(item: $preview) { item in
      SelectionSheet(item) { selectedKeys in
        Task {
          do {
            let data = try JSONSerialization.data(withJSONObject: selectedKeys)
            _ = try await commands.run(["import", item.source.path], bridge: true, payload: data)
            app.showToast("已将 \(selectedKeys.count) 项加入下载队列", style: .success)
            await downloads.refresh()
          } catch {
            app.showToast(error.localizedDescription, style: .error)
          }
        }
      }
    }
    .sheet(item: $renaming) { entry in
      VStack(alignment: .leading, spacing: 12) {
        Text("重命名").font(.headline)
        TextField("标题", text: $newTitle)
          .textFieldStyle(.roundedBorder)
          .onSubmit {
            rename(entry)
            renaming = nil
          }
        Text("将同步更新已下载文件的文件名。留空则恢复原标题。")
          .font(.caption).foregroundStyle(.secondary)
        HStack {
          Spacer()
          Button("取消") { renaming = nil }
          Button("保存") {
            rename(entry)
            renaming = nil
          }
          .buttonStyle(.borderedProminent)
        }
      }
      .padding(20).frame(width: 420)
    }
    .confirmationDialog(
      deleting.count == 1 ? "将「\(deleting[0].title)」移到废纸篓？" : "将选中的 \(deleting.count) 项移到废纸篓？",
      isPresented: Binding(get: { !deleting.isEmpty }, set: { if !$0 { deleting = [] } }),
      titleVisibility: .visible
    ) {
      Button("移到废纸篓", role: .destructive) {
        let items = deleting
        deleting = []
        remove(items)
      }
      Button("取消", role: .cancel) { deleting = [] }
    } message: {
      Text("已下载的视频和图片原文件也会一并移到废纸篓，可从废纸篓恢复。")
    }
  }

  // MARK: - First-Run Dependency Banner & Smart Clipboard Pill

  private var dependencyBanner: some View {
    let missing = downloads.dependencies?.missingCoreNames.joined(separator: "、") ?? "yt-dlp / FFmpeg"
    return HStack(spacing: 10) {
      Image(
        systemName: runtimeManager.isInstalling
          ? "arrow.down.circle.fill" : "exclamationmark.triangle.fill"
      )
      .foregroundStyle(runtimeManager.isInstalling ? fetchyAccent : .orange)

      if runtimeManager.isInstalling {
        Text(runtimeManager.statusText.isEmpty ? "正在自动配置运行组件…" : runtimeManager.statusText)
          .font(.callout)
          .lineLimit(1)
        ProgressView(value: runtimeManager.overallProgress)
          .progressViewStyle(.linear)
          .tint(fetchyAccent)
          .frame(maxWidth: 180)
        Spacer()
        Button("取消") {
          runtimeManager.cancelInstall()
        }
        .controlSize(.small)
      } else {
        VStack(alignment: .leading, spacing: 1) {
          Text("未检测到运行组件（\(missing)），点击右侧即可一键自动安装。")
            .font(.callout)
            .lineLimit(1)
          if let err = runtimeManager.lastError, !err.isEmpty {
            Text(err)
              .font(.caption2)
              .foregroundStyle(.orange)
              .lineLimit(1)
          }
        }
        Spacer()
        Button(runtimeManager.lastError != nil ? "重试安装" : "一键安装组件") {
          runtimeManager.installMissingRuntime(
            currentStatus: downloads.dependencies,
            forceAll: false
          ) {
            await downloads.checkDependencies(force: true)
            await runtimeManager.refreshIntegrationStatus()
            app.showToast("运行组件已安装就绪", style: .success)
          }
        }
        .buttonStyle(.borderedProminent)
        .controlSize(.small)

        Button("打开环境设置") {
          app.openSettings(tab: .environment)
        }
        .controlSize(.small)

        Button {
          withAnimation(.snappy(duration: 0.2)) { dismissedDepBanner = true }
        } label: {
          Image(systemName: "xmark").font(.caption).foregroundStyle(.secondary)
        }
        .buttonStyle(.plain)
      }
    }
    .padding(.horizontal, 20).padding(.vertical, 8)
    .background((runtimeManager.isInstalling ? fetchyAccent : Color.orange).opacity(0.1))
  }

  private func clipboardPillBanner(_ clip: (url: String, platform: String)) -> some View {
    HStack(spacing: 10) {
      Image(systemName: "doc.on.clipboard.fill")
        .foregroundStyle(fetchyAccent)
      Text("剪贴板检测到 \(clip.platform) 链接")
        .font(.callout.weight(.medium))
      Text(clip.url)
        .font(.caption)
        .foregroundStyle(.secondary)
        .lineLimit(1)
        .truncationMode(.middle)
      Spacer(minLength: 8)
      Button("一键下载") {
        let target = clip.url
        dismissedClipboardURLs.insert(target)
        withAnimation(.snappy(duration: 0.2)) { clipboardCandidate = nil }
        app.queueURLs([target])
      }
      .buttonStyle(.borderedProminent)
      .controlSize(.small)
      Button("忽略") {
        dismissedClipboardURLs.insert(clip.url)
        withAnimation(.snappy(duration: 0.2)) { clipboardCandidate = nil }
      }
      .controlSize(.small)
    }
    .padding(.horizontal, 20).padding(.vertical, 8)
    .background(fetchyAccent.opacity(0.08))
    .transition(.move(edge: .top).combined(with: .opacity))
  }

  private var dropOverlay: some View {
    ZStack {
      Color(nsColor: .windowBackgroundColor).opacity(0.84)
      RoundedRectangle(cornerRadius: 16, style: .continuous)
        .strokeBorder(fetchyAccent, style: StrokeStyle(lineWidth: 2.5, dash: [9, 6]))
        .background(
          RoundedRectangle(cornerRadius: 16, style: .continuous)
            .fill(fetchyAccent.opacity(0.07))
        )
        .padding(18)
      VStack(spacing: 10) {
        Image(systemName: "arrow.down.doc.fill")
          .font(.system(size: 38))
          .foregroundStyle(fetchyAccent)
        Text("松开即可下载链接或导入清单")
          .font(.title3.weight(.semibold))
        Text("支持拖入浏览器地址栏链接、多行文本链接或 .json 收藏清单")
          .font(.callout)
          .foregroundStyle(.secondary)
      }
    }
  }

  // MARK: - Top Omnibox

  var omniboxBar: some View {
    HStack(spacing: 10) {
      HStack(spacing: 8) {
        Image(systemName: detectedLink != nil ? "link" : "magnifyingglass")
          .foregroundStyle(detectedLink != nil ? fetchyAccent : .secondary)
        TextField("粘贴视频或帖子链接以下载，或搜索已下载内容 (⌘F)", text: $text)
          .textFieldStyle(.plain)
          .focused($omniboxFocused)
          .onSubmit {
            if detectedLink != nil { startLinkDownload() }
          }
        if !text.isEmpty {
          Button {
            text = ""
          } label: {
            Image(systemName: "xmark.circle.fill").foregroundStyle(.secondary)
          }
          .buttonStyle(.plain)
        }
      }
      .padding(.horizontal, 12).padding(.vertical, 8)
      .background {
        RoundedRectangle(cornerRadius: 9, style: .continuous)
          .fill(Color(nsColor: .controlBackgroundColor))
          .overlay {
            RoundedRectangle(cornerRadius: 9, style: .continuous)
              .strokeBorder(
                detectedLink != nil ? fetchyAccent.opacity(0.65) : Color.primary.opacity(0.1),
                lineWidth: 1)
          }
      }

      if !detectedLinks.isEmpty {
        Button {
          startLinkDownload()
        } label: {
          Label(
            submittingUrl
              ? "正在加入…"
              : (detectedLinks.count > 1 ? "下载 \(detectedLinks.count) 条" : "下载"),
            systemImage: "arrow.down.circle.fill")
        }
        .buttonStyle(.borderedProminent)
        .disabled(submittingUrl)
      }

      Button {
        selectManifest()
      } label: {
        Image(systemName: "square.and.arrow.down")
      }
      .buttonStyle(.bordered)
      .help("导入收藏清单 (JSON)… (⌘O)")

      Button {
        withAnimation(.snappy(duration: 0.2)) {
          if showInspector {
            showInspector = false
          } else {
            if selection.isEmpty, let first = entries.first { selection = [first.id] }
            if inspectedEntry != nil { showInspector = true }
          }
        }
      } label: {
        Image(systemName: "sidebar.right")
          .foregroundStyle(showInspector ? fetchyAccent : .primary)
      }
      .buttonStyle(.bordered)
      .disabled(entries.isEmpty && !showInspector)
      .help(showInspector ? "隐藏详情检查器 (⌘I)" : "显示详情检查器 (⌘I)")
    }
    .padding(.horizontal, 20).padding(.vertical, 12)
  }

  // MARK: - Filter, Sort & View Controls

  var filterBar: some View {
    HStack(spacing: 8) {
      Text("已下载").font(.headline).padding(.trailing, 4)

      ForEach(LibraryFilter.allCases) { item in
        filterPill(item)
      }

      if sortedPlatforms.count > 1 && filter != .failed {
        Menu {
          Button("全部平台") { platformFilter = "" }
          Divider()
          ForEach(sortedPlatforms, id: \.key) { item in
            Button("\(platformName(item.key)) (\(item.value))") {
              platformFilter = item.key
            }
          }
        } label: {
          HStack(spacing: 4) {
            Text(platformFilter.isEmpty ? "全部平台" : platformName(platformFilter))
            Image(systemName: "chevron.down").font(.caption2)
          }
          .font(.callout)
          .padding(.horizontal, 10).padding(.vertical, 5)
          .background(Capsule().fill(Color.primary.opacity(0.06)))
        }
        .buttonStyle(.plain)
      }

      Spacer()

      if filter != .failed {
        Menu {
          ForEach(LibrarySort.allCases) { option in
            Button {
              sortRaw = option.rawValue
            } label: {
              if option == sort {
                Label(option.title, systemImage: "checkmark")
              } else {
                Text(option.title)
              }
            }
          }
        } label: {
          HStack(spacing: 4) {
            Image(systemName: "arrow.up.arrow.down").font(.caption2)
            Text(sort.title)
          }
          .font(.caption)
          .foregroundStyle(.secondary)
          .padding(.horizontal, 9).padding(.vertical, 5)
          .background(Capsule().fill(Color.primary.opacity(0.055)))
        }
        .buttonStyle(.plain)
        .help("排序方式")

        Picker("视图", selection: $viewMode) {
          Image(systemName: "square.grid.2x2").tag("grid")
          Image(systemName: "list.bullet").tag("list")
        }
        .pickerStyle(.segmented).labelsHidden().frame(width: 68)
      }
    }
  }

  @ViewBuilder private func filterPill(_ item: LibraryFilter) -> some View {
    let active = filter == item
    let count = countFor(item)
    Button {
      filter = item
    } label: {
      HStack(spacing: 5) {
        Text(item.title)
        if count > 0 {
          Text("\(count)")
            .font(.caption2.weight(.semibold)).monospacedDigit()
            .foregroundStyle(
              active ? .white : (item == .failed ? .white : .secondary)
            )
            .padding(.horizontal, 5).padding(.vertical, 1)
            .background(
              Capsule().fill(
                active
                  ? Color.white.opacity(0.25)
                  : (item == .failed ? Color.red.opacity(0.85) : Color.primary.opacity(0.08))
              )
            )
        }
      }
      .font(.callout.weight(active ? .medium : .regular))
      .foregroundStyle(active ? .white : .primary)
      .padding(.horizontal, 11).padding(.vertical, 5)
      .background(
        Capsule().fill(active ? fetchyAccent : Color.primary.opacity(0.06))
      )
    }
    .buttonStyle(.plain)
  }

  private func countFor(_ item: LibraryFilter) -> Int {
    switch item {
    case .all: return downloads.stats.total
    case .video: return (downloads.stats.kinds["video"] ?? 0) + (downloads.stats.kinds["audio"] ?? 0)
    case .post: return (downloads.stats.kinds["post"] ?? 0) + (downloads.stats.kinds["article"] ?? 0)
    case .failed: return downloads.failed.count
    }
  }

  // MARK: - Downloaded Content (Recovery / Empty / Grid / List)

  private func errorRecoveryState(_ errorText: String) -> some View {
    ContentUnavailableView {
      Label("无法连接到本地下载服务", systemImage: "exclamationmark.triangle")
    } description: {
      Text(errorText)
    } actions: {
      Button("重新检测") {
        NodeRuntimeResolver.shared.invalidate()
        loaded = false
        loadError = nil
        Task {
          await downloads.checkDependencies(force: true)
          await downloads.refresh()
          await reload()
        }
      }
      .buttonStyle(.borderedProminent)

      Button("打开环境检查") {
        app.openSettings(tab: .environment)
      }
    }
    .frame(maxWidth: .infinity, minHeight: 280)
  }

  @ViewBuilder var emptyState: some View {
    ContentUnavailableView {
      Label(
        query.isEmpty ? "还没有已下载的内容" : "没有找到匹配项",
        systemImage: query.isEmpty ? "arrow.down.doc" : "magnifyingglass")
    } description: {
      Text(
        query.isEmpty
          ? "在上方粘贴视频或帖子链接、拖入链接到这里，或打开内置浏览器直达各平台收藏夹一键批量下载。"
          : "试试其他关键词或切换筛选条件。")
    } actions: {
      if query.isEmpty {
        Button("粘贴剪贴板链接") { app.pasteAndDownloadFromClipboard() }
          .buttonStyle(.borderedProminent)
        Button("打开浏览器") { app.pane = .browser }
        if !platformFilter.isEmpty || filter != .all {
          Button("查看全部") {
            platformFilter = ""
            filter = .all
          }
        }
      } else {
        Button("清空搜索") { text = "" }
      }
    }
    .frame(maxWidth: .infinity, minHeight: 280)
  }

  var gridView: some View {
    LazyVGrid(columns: [GridItem(.adaptive(minimum: 196, maximum: 260), spacing: 14)], spacing: 16) {
      ForEach(entries) { entry in
        EntryCard(
          entry: entry,
          selected: selection.contains(entry.id),
          onReveal: { reveal([entry]) },
          onQuickLook: {
            QuickLookCoordinator.shared.toggle(urls: entry.quickLookTargets)
          }
        )
        .onTapGesture {
          if NSApp.currentEvent?.clickCount == 2 { open([entry]) } else { click(entry.id) }
        }
        .onDrag { dragProvider(for: entry) }
        .contextMenu { menu(for: targets(entry)) }
        .onAppear {
          if entry.id == entries.last?.id, more, !loadingMore {
            Task { await loadMore() }
          }
        }
      }
    }
    .frame(maxWidth: .infinity, alignment: .top)
    .contentShape(Rectangle())
    .onTapGesture { selection.removeAll() }
    .focusable()
    .focusEffectDisabled()
    .focused($gridFocused)
    .onCommand(#selector(NSText.selectAll(_:))) { selectAll() }
    .onDeleteCommand { if !selection.isEmpty { deleting = selected } }
  }

  var listView: some View {
    LazyVStack(spacing: 6) {
      ForEach(entries) { entry in
        EntryListRow(
          entry: entry,
          selected: selection.contains(entry.id),
          onOpen: { open([entry]) },
          onReveal: { reveal([entry]) },
          onQuickLook: { QuickLookCoordinator.shared.toggle(urls: entry.quickLookTargets) }
        )
        .onTapGesture {
          if NSApp.currentEvent?.clickCount == 2 { open([entry]) } else { click(entry.id) }
        }
        .onDrag { dragProvider(for: entry) }
        .contextMenu { menu(for: targets(entry)) }
        .onAppear {
          if entry.id == entries.last?.id, more, !loadingMore {
            Task { await loadMore() }
          }
        }
      }
    }
    .focusable()
    .focusEffectDisabled()
    .focused($gridFocused)
    .onCommand(#selector(NSText.selectAll(_:))) { selectAll() }
    .onDeleteCommand { if !selection.isEmpty { deleting = selected } }
  }

  @ViewBuilder var bottomBar: some View {
    if !selection.isEmpty {
      VStack(spacing: 0) {
        Divider()
        HStack(spacing: 10) {
          Text("已选 \(selection.count) 项").font(.callout.weight(.medium)).monospacedDigit()
          if selection.count < entries.count {
            Button("全选") { selectAll() }
          }
          Spacer()
          if selection.count == 1, let only = selected.first, !only.quickLookTargets.isEmpty {
            Button("快速查看") {
              QuickLookCoordinator.shared.toggle(urls: only.quickLookTargets)
            }
          }
          Button("打开") { open(selected) }
          Button("在访达中显示") { reveal(selected) }
          if selection.count == 1, let only = selected.first {
            Button("重命名…") { startRename(only) }
          }
          Button("移到废纸篓…", role: .destructive) { deleting = selected }
          Button("取消选择") { selection.removeAll() }
        }
        .padding(.horizontal, 20).padding(.vertical, 10)
      }
      .background(.bar)
    } else if more && filter != .failed {
      VStack(spacing: 0) {
        Divider()
        HStack {
          Text(
            totalCount.map { "已显示 \(entries.count) / 共 \($0) 项" } ?? "已显示 \(entries.count) 项"
          )
          .font(.callout).foregroundStyle(.secondary).monospacedDigit()
          Spacer()
          Button(loadingMore ? "加载中…" : "加载更多") { Task { await loadMore() } }
            .disabled(loadingMore)
        }
        .padding(.horizontal, 20).padding(.vertical, 8)
      }
      .background(.bar)
    }
  }

  @ViewBuilder func menu(for items: [LibraryEntry]) -> some View {
    if !items.isEmpty {
      if items.count == 1, let entry = items.first {
        if !entry.quickLookTargets.isEmpty {
          Button("快速查看 (Space)") {
            QuickLookCoordinator.shared.toggle(urls: entry.quickLookTargets)
          }
        }
        Button(showInspector ? "在检查器中查看" : "显示详情检查器 (⌘I)") {
          selection = [entry.id]
          withAnimation(.snappy(duration: 0.2)) { showInspector = true }
        }
        Divider()
      }
      Button(items.count == 1 ? "打开文件" : "打开 \(items.count) 个文件") { open(items) }
      Button("在访达中显示") { reveal(items) }
      Button("拷贝文件") { copyFiles(items) }
      Button("分享…") { shareFiles(items) }
      if items.count == 1, let entry = items.first {
        if let source = entry.sourceUrl {
          Divider()
          Button("在内置浏览器打开原帖") { app.open(source) }
          Button("拷贝原帖链接") { copyString(source, label: "已复制原帖链接") }
        }
        Divider()
        Button("重命名…") { startRename(entry) }
      }
      Divider()
      Button(items.count == 1 ? "移到废纸篓…" : "将 \(items.count) 项移到废纸篓…", role: .destructive) {
        deleting = items
      }
    }
  }

  // MARK: - Actions & Ergonomics

  private func dragProvider(for entry: LibraryEntry) -> NSItemProvider {
    if let target = entry.openTarget, FileManager.default.fileExists(atPath: target.path),
      let provider = NSItemProvider(contentsOf: target)
    {
      provider.suggestedName = target.lastPathComponent
      return provider
    }
    if let source = entry.sourceUrl, let url = URL(string: source) {
      return NSItemProvider(object: url as NSURL)
    }
    return NSItemProvider(object: entry.title as NSString)
  }

  private func handleDrop(_ providers: [NSItemProvider]) -> Bool {
    guard !providers.isEmpty else { return false }
    Task { @MainActor in
      var droppedURLs: [String] = []
      var manifestFile: URL?

      for provider in providers {
        if provider.hasItemConformingToTypeIdentifier(UTType.fileURL.identifier) {
          if let url = await loadFileURL(from: provider) {
            if url.pathExtension.lowercased() == "json" {
              manifestFile = url
            }
          }
        } else if provider.hasItemConformingToTypeIdentifier(UTType.url.identifier) {
          if let url = await loadWebURL(from: provider) {
            droppedURLs.append(url.absoluteString)
          }
        } else if provider.hasItemConformingToTypeIdentifier(UTType.plainText.identifier) {
          if let text = await loadPlainText(from: provider) {
            droppedURLs.append(contentsOf: extractDownloadableURLs(from: text))
          }
        }
      }

      if let manifestFile {
        await openManifestPreview(manifestFile)
      }
      let unique = Array(NSOrderedSet(array: droppedURLs).compactMap { $0 as? String })
      if !unique.isEmpty {
        app.queueURLs(unique)
      } else if manifestFile == nil {
        app.showToast("未识别到可下载的链接或 JSON 清单", style: .warning)
      }
    }
    return true
  }

  private func loadFileURL(from provider: NSItemProvider) async -> URL? {
    await withCheckedContinuation { continuation in
      provider.loadItem(forTypeIdentifier: UTType.fileURL.identifier, options: nil) { item, _ in
        if let data = item as? Data,
          let url = URL(dataRepresentation: data, relativeTo: nil)
        {
          continuation.resume(returning: url)
        } else if let url = item as? URL {
          continuation.resume(returning: url)
        } else {
          continuation.resume(returning: nil)
        }
      }
    }
  }

  private func loadWebURL(from provider: NSItemProvider) async -> URL? {
    await withCheckedContinuation { continuation in
      provider.loadItem(forTypeIdentifier: UTType.url.identifier, options: nil) { item, _ in
        if let data = item as? Data,
          let url = URL(dataRepresentation: data, relativeTo: nil),
          ["http", "https"].contains(url.scheme?.lowercased() ?? "")
        {
          continuation.resume(returning: url)
        } else if let url = item as? URL,
          ["http", "https"].contains(url.scheme?.lowercased() ?? "")
        {
          continuation.resume(returning: url)
        } else {
          continuation.resume(returning: nil)
        }
      }
    }
  }

  private func loadPlainText(from provider: NSItemProvider) async -> String? {
    await withCheckedContinuation { continuation in
      provider.loadItem(forTypeIdentifier: UTType.plainText.identifier, options: nil) { item, _ in
        if let str = item as? String {
          continuation.resume(returning: str)
        } else if let data = item as? Data {
          continuation.resume(returning: String(decoding: data, as: UTF8.self))
        } else {
          continuation.resume(returning: nil)
        }
      }
    }
  }

  private func checkClipboardForSmartPill(force: Bool) {
    guard prefs.clipboardAutoDetect else {
      if clipboardCandidate != nil {
        withAnimation(.snappy(duration: 0.2)) { clipboardCandidate = nil }
      }
      return
    }
    let pb = NSPasteboard.general
    if !force && pb.changeCount == lastCheckedPasteboardCount { return }
    lastCheckedPasteboardCount = pb.changeCount

    guard let raw = pb.string(forType: .string) else { return }
    let urls = extractDownloadableURLs(from: raw)
    guard let first = urls.first,
      !dismissedClipboardURLs.contains(first),
      let platform = detectPlatformLabel(for: first),
      !entries.contains(where: { $0.sourceUrl == first }),
      !downloads.active.contains(where: { $0.sourceUrl == first })
    else { return }

    withAnimation(.snappy(duration: 0.22)) {
      clipboardCandidate = (first, platform)
    }
  }

  private func triggerQuickLook() {
    if let first = selected.first {
      QuickLookCoordinator.shared.toggle(urls: first.quickLookTargets)
    } else if let first = entries.first {
      selection = [first.id]
      QuickLookCoordinator.shared.toggle(urls: first.quickLookTargets)
    }
  }

  private func targets(_ entry: LibraryEntry) -> [LibraryEntry] {
    selection.contains(entry.id) ? selected : [entry]
  }

  private func click(_ id: String) {
    gridFocused = true
    let flags = NSApp.currentEvent?.modifierFlags ?? NSEvent.modifierFlags
    if flags.contains(.command) {
      if selection.contains(id) { selection.remove(id) } else { selection.insert(id) }
      anchor = id
    } else if flags.contains(.shift), let anchor,
      let from = entries.firstIndex(where: { $0.id == anchor }),
      let to = entries.firstIndex(where: { $0.id == id })
    {
      selection.formUnion(entries[min(from, to)...max(from, to)].map(\.id))
    } else {
      selection = [id]
      anchor = id
    }
  }

  private func selectAll() { selection = Set(entries.map(\.id)) }

  private func open(_ items: [LibraryEntry]) {
    for entry in items.prefix(20) {
      if let target = entry.openTarget { NSWorkspace.shared.open(target) }
    }
  }

  private func reveal(_ items: [LibraryEntry]) {
    let urls = items.flatMap(\.revealTargets)
    if !urls.isEmpty { NSWorkspace.shared.activateFileViewerSelecting(urls) }
  }

  private func copyFiles(_ items: [LibraryEntry]) {
    let urls = items.compactMap(\.openTarget).filter {
      FileManager.default.fileExists(atPath: $0.path)
    }
    guard !urls.isEmpty else {
      app.showToast("没有可拷贝的本地文件", style: .warning)
      return
    }
    let pb = NSPasteboard.general
    pb.clearContents()
    pb.writeObjects(urls as [NSURL])
    app.showToast(urls.count == 1 ? "已拷贝文件到剪贴板" : "已拷贝 \(urls.count) 个文件到剪贴板", style: .success)
  }

  private func shareFiles(_ items: [LibraryEntry]) {
    let urls = items.compactMap(\.openTarget).filter {
      FileManager.default.fileExists(atPath: $0.path)
    }
    guard !urls.isEmpty, let window = NSApp.keyWindow, let view = window.contentView else {
      app.showToast("没有可分享的本地文件", style: .warning)
      return
    }
    let mouseInWindow = window.mouseLocationOutsideOfEventStream
    let pointInView = view.convert(mouseInWindow, from: nil)
    let rect = NSRect(x: pointInView.x, y: pointInView.y, width: 1, height: 1)
    let picker = NSSharingServicePicker(items: urls)
    picker.show(relativeTo: rect, of: view, preferredEdge: .minY)
  }

  private func copyString(_ value: String, label: String) {
    NSPasteboard.general.clearContents()
    NSPasteboard.general.setString(value, forType: .string)
    app.showToast(label, style: .success)
  }

  private func startRename(_ entry: LibraryEntry) {
    newTitle = entry.title
    renaming = entry
  }

  private func rename(_ entry: LibraryEntry) {
    let title = newTitle
    Task {
      do {
        _ = try await commands.run(["rename", entry.id], bridge: true, payload: Data(title.utf8))
        app.showToast("已更新标题", style: .success)
        await reload()
      } catch {
        app.showToast(error.localizedDescription, style: .error)
      }
    }
  }

  private func remove(_ items: [LibraryEntry]) {
    let keys = items.map(\.id)
    Task {
      do {
        let data = try JSONSerialization.data(withJSONObject: keys)
        let result = try await commands.run(["remove"], bridge: true, payload: data) as? [String: Any]
        let files = (result?["files"] as? [String] ?? []).map { URL(fileURLWithPath: $0) }
          .filter { FileManager.default.fileExists(atPath: $0.path) }
        let count = (result?["removed"] as? [String])?.count ?? keys.count
        selection.subtract(keys)
        app.showToast("已将 \(count) 项移到废纸篓", style: .success)
        if !files.isEmpty {
          NSWorkspace.shared.recycle(files) { _, error in
            guard error != nil else { return }
            Task { @MainActor in
              app.showToast("已从列表删除 \(count) 项，部分文件未能自动移到废纸篓。", style: .warning)
            }
          }
        }
        await downloads.refresh()
        await reload()
      } catch {
        app.showToast(error.localizedDescription, style: .error)
      }
    }
  }

  private func startLinkDownload() {
    let urls = detectedLinks
    guard !urls.isEmpty, !submittingUrl else { return }
    submittingUrl = true
    Task {
      defer { submittingUrl = false }
      var okCount = 0
      for url in urls.prefix(20) {
        if await downloads.startUrlDownload(url) {
          okCount += 1
        }
      }
      if okCount > 0 {
        text = ""
        app.showToast(
          okCount == 1 ? "已加入下载队列" : "已将 \(okCount) 个链接加入下载队列",
          style: .success)
      }
    }
  }

  // MARK: - Search, Sort & Pagination

  private struct SearchPage {
    let items: [LibraryEntry]
    let hasMore: Bool
    let total: Int?
  }

  private func search(offset: Int, limit: Int = 60) async throws -> SearchPage {
    let raw = try await commands.run(
      [
        "search", query, platformFilter, "", "", String(offset), kindParam, String(limit),
        sort.rawValue,
      ],
      bridge: true)

    let rows: [[String: Any]]
    let hasMore: Bool
    let total: Int?

    if let dict = raw as? [String: Any], let items = dict["items"] as? [[String: Any]] {
      rows = items
      total = dict["total"] as? Int
      if let explicitMore = dict["hasMore"] as? Bool {
        hasMore = explicitMore
      } else if let total {
        hasMore = offset + rows.count < total
      } else {
        hasMore = rows.count >= limit
      }
    } else if let array = raw as? [[String: Any]] {
      rows = array
      total = nil
      hasMore = rows.count >= limit
    } else {
      rows = []
      total = nil
      hasMore = false
    }

    return SearchPage(items: rows.compactMap(LibraryEntry.init), hasMore: hasMore, total: total)
  }

  private func applyLocalSort(_ items: [LibraryEntry]) -> [LibraryEntry] {
    switch sort {
    case .newest:
      return items
    case .oldest:
      if items.allSatisfy({ $0.createdAt != nil }) {
        return items.sorted { ($0.createdAt ?? .distantPast) < ($1.createdAt ?? .distantPast) }
      }
      return items.reversed()
    case .title:
      return items.sorted { $0.title.localizedStandardCompare($1.title) == .orderedAscending }
    case .platform:
      return items.sorted {
        let lp = platformName($0.platform)
        let rp = platformName($1.platform)
        if lp != rp { return lp.localizedStandardCompare(rp) == .orderedAscending }
        return $0.title.localizedStandardCompare($1.title) == .orderedAscending
      }
    }
  }

  private func reload() async {
    let key = ([query] + scope).joined(separator: "\u{1f}")
    let keep = key == scopeKey ? max(entries.count, 1) : 1
    do {
      var rows: [LibraryEntry] = []
      var hasMore = false
      var total: Int?
      repeat {
        let page = try await search(offset: rows.count)
        rows += page.items
        hasMore = page.hasMore
        total = page.total
        if page.items.isEmpty { break }
      } while hasMore && rows.count < keep
      entries = applyLocalSort(rows)
      more = hasMore
      totalCount = total
      scopeKey = key
      loadError = nil
      loaded = true
      selection.formIntersection(rows.map(\.id))
    } catch {
      loaded = true
      loadError = error.localizedDescription
    }
  }

  private func loadMore() async {
    guard !loadingMore, more else { return }
    loadingMore = true
    defer { loadingMore = false }
    do {
      let page = try await search(offset: entries.count)
      let existing = Set(entries.map(\.id))
      let appended = page.items.filter { !existing.contains($0.id) }
      entries = applyLocalSort(entries + appended)
      more = page.hasMore && !appended.isEmpty
      if let total = page.total { totalCount = total }
    } catch {
      app.showToast(error.localizedDescription, style: .error)
    }
  }

  private func selectManifest() {
    let panel = NSOpenPanel()
    panel.allowedContentTypes = [.json]
    panel.canChooseDirectories = false
    guard panel.runModal() == .OK, let url = panel.url else { return }
    Task { await openManifestPreview(url) }
  }

  private func openManifestPreview(_ url: URL) async {
    do {
      let rows =
        try await commands.run(["preview", url.path], bridge: true) as? [[String: String]] ?? []
      let options = rows.compactMap { row -> ManifestItem? in
        guard let key = row["key"], let title = row["title"], let platform = row["platform"]
        else { return nil }
        return ManifestItem(id: key, title: title, platform: platform)
      }
      guard !options.isEmpty else { throw FetchyFailure(text: "清单没有可下载的条目。") }
      preview = ManifestPreview(source: url, items: options)
    } catch {
      app.showToast(error.localizedDescription, style: .error)
    }
  }
}
