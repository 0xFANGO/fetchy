import AVFoundation
import AppKit
import ImageIO
import KubaiIcons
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
      Rectangle().fill(FetchyTheme.subtleSurface)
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

/// Apple Photos / Finder inspired grid card: clean cover, zero hover action clutter.
struct EntryCard: View {
  let entry: LibraryEntry
  let selected: Bool
  let showFolderTag: Bool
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
              selected ? fetchyAccent : FetchyTheme.hairline,
              lineWidth: selected ? 2.5 : 0.5)
        }
        .overlay(alignment: .topLeading) { kindBadge }
        .overlay(alignment: .topTrailing) {
          if selected {
            Image(systemName: "checkmark.circle.fill")
              .symbolRenderingMode(.palette)
              .foregroundStyle(.white, fetchyAccent)
              .font(.title3)
              .shadow(color: .black.opacity(0.22), radius: 3, y: 1)
              .padding(6)
          }
        }

      VStack(alignment: .leading, spacing: 3) {
        Text(entry.title)
          .font(.callout.weight(.medium))
          .lineLimit(2, reservesSpace: true)
        HStack(spacing: 4) {
          Text(entry.meta)
            .font(.caption)
            .foregroundStyle(.secondary)
            .lineLimit(1)
          if showFolderTag, let folder = entry.localFolder, !folder.isEmpty {
            Text("· \(folder.split(separator: "/").last.map(String.init) ?? folder)")
              .font(.caption2)
              .foregroundStyle(.tertiary)
              .lineLimit(1)
          }
          if !entry.relativeDateText.isEmpty {
            Spacer(minLength: 4)
            Text(entry.relativeDateText)
              .font(.caption2)
              .foregroundStyle(.tertiary)
              .lineLimit(1)
          }
        }
      }
      .padding(.horizontal, 2)
    }
    .padding(6)
    .background {
      RoundedRectangle(cornerRadius: FetchyTheme.cardCornerRadius, style: .continuous)
        .fill(
          selected
            ? FetchyTheme.selectionFill
            : (hovering ? FetchyTheme.hoverSurface : Color.clear))
    }
    .contentShape(RoundedRectangle(cornerRadius: FetchyTheme.cardCornerRadius, style: .continuous))
    .onHover { hovering = $0 }
    .help(entry.title)
  }

  @ViewBuilder var kindBadge: some View {
    if entry.kind == "video" || entry.kind == "audio" {
      Image(systemName: entry.kind == "video" ? "play.fill" : "waveform")
        .font(.system(size: 10, weight: .bold))
        .foregroundStyle(.white)
        .padding(5)
        .background(Circle().fill(Color.black.opacity(0.55)))
        .padding(6)
    } else if entry.mediaCount > 1 {
      Text("\(entry.mediaCount) 图")
        .font(.system(size: 10, weight: .semibold)).monospacedDigit()
        .foregroundStyle(.white)
        .padding(.horizontal, 6).padding(.vertical, 2.5)
        .background(Capsule().fill(Color.black.opacity(0.55)))
        .padding(6)
    }
  }
}

/// Finder-clean list row: zero permanent trailing action buttons.
private struct EntryListRow: View {
  let entry: LibraryEntry
  let selected: Bool
  let showFolderTag: Bool
  @State private var hovering = false

  var body: some View {
    HStack(spacing: 12) {
      Color.clear
        .frame(width: 68, height: 42)
        .overlay {
          CoverImage(
            url: entry.cover,
            kind: entry.coverKind ?? (entry.kind == "video" ? "video" : nil),
            symbol: .callout)
        }
        .clipShape(RoundedRectangle(cornerRadius: 6, style: .continuous))
        .overlay {
          RoundedRectangle(cornerRadius: 6, style: .continuous)
            .strokeBorder(FetchyTheme.hairline, lineWidth: 0.5)
        }

      VStack(alignment: .leading, spacing: 3) {
        Text(entry.title)
          .font(.callout.weight(.medium))
          .lineLimit(1)

        HStack(spacing: 6) {
          Text(platformName(entry.platform))
            .font(.caption.weight(.medium))
            .foregroundStyle(.secondary)

          Text("· \(kindDetail)")
            .font(.caption)
            .foregroundStyle(.secondary)
            .lineLimit(1)

          if !entry.author.isEmpty {
            Text("· \(entry.author)")
              .font(.caption)
              .foregroundStyle(.secondary)
              .lineLimit(1)
          }

          if showFolderTag, let folder = entry.localFolder, !folder.isEmpty {
            Label(
              folder.split(separator: "/").last.map(String.init) ?? folder,
              systemImage: "folder"
            )
            .font(.caption2)
            .foregroundStyle(.tertiary)
            .lineLimit(1)
          }
        }
      }

      Spacer(minLength: 12)

      if !entry.relativeDateText.isEmpty {
        Text(entry.relativeDateText)
          .font(.caption)
          .foregroundStyle(.tertiary)
          .monospacedDigit()
      }
    }
    .padding(.horizontal, 10)
    .padding(.vertical, 7)
    .background {
      RoundedRectangle(cornerRadius: FetchyTheme.listRowCornerRadius, style: .continuous)
        .fill(
          selected
            ? FetchyTheme.selectionFill
            : (hovering ? FetchyTheme.hoverSurface : Color.clear))
    }
    .contentShape(RoundedRectangle(cornerRadius: FetchyTheme.listRowCornerRadius, style: .continuous))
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
  case all, video, post
  var id: String { rawValue }
  var title: String {
    switch self {
    case .all: return "全部"
    case .video: return "视频"
    case .post: return "图文"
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

/// Apple-native Downloads & Library workspace with subfolder filtering, drag-to-archive,
/// restrained multi-select floating pill, and full macOS keyboard navigation.
struct DownloadsHomePane: View {
  @EnvironmentObject var app: AppState
  @ObservedObject var downloads: DownloadsModel
  @ObservedObject private var prefs = FetchyPrefs.shared
  @ObservedObject private var runtimeManager = RuntimeManager.shared
  @AppStorage("library.view") private var viewMode = "grid"
  @AppStorage("library.sort") private var sortRaw = LibrarySort.newest.rawValue
  @State private var filter: LibraryFilter = .all
  @State private var platformFilter = ""
  @State private var entries: [LibraryEntry] = []
  @State private var loaded = false
  @State private var loadError: String?
  @State private var more = false
  @State private var loadingMore = false
  @State private var totalCount: Int?
  @State private var scopeKey = ""
  @State private var selection: Set<String> = []
  @State private var anchor: String?
  @State private var rangeOrigin: String?
  @State private var reloadGeneration = 0
  @State private var showInspector = false
  @State private var renaming: LibraryEntry?
  @State private var newTitle = ""
  @State private var deleting: [LibraryEntry] = []
  @State private var preview: ManifestPreview?
  @State private var isDropTargeted = false
  @State private var dismissedDepBanner = false
  @State private var gridColumnsCount = 3

  // Smart Clipboard Pill state
  @State private var lastCheckedPasteboardCount = -1
  @State private var clipboardCandidate: (url: String, platform: String)?
  @State private var dismissedClipboardURLs: Set<String> = []

  @FocusState private var gridFocused: Bool
  private let commands = LocalCommands()

  private var sort: LibrarySort {
    LibrarySort(rawValue: sortRaw) ?? .newest
  }

  private var query: String {
    let raw = app.downloadsSearchText.trimmingCharacters(in: .whitespaces)
    if !extractDownloadableURLs(from: raw).isEmpty { return "" }
    return raw
  }

  private var selected: [LibraryEntry] { entries.filter { selection.contains($0.id) } }

  private var inspectedEntry: LibraryEntry? {
    if let anchor, let hit = entries.first(where: { $0.id == anchor && selection.contains($0.id) }) {
      return hit
    }
    if let firstSelected = selected.first { return firstSelected }
    return entries.first
  }

  private var kindParam: String {
    switch filter {
    case .video: return "video"
    case .post: return "post"
    case .all: return ""
    }
  }

  private var localFolderParam: String {
    downloads.activeScope.localFolderFilterParam
  }

  private var scope: [String] {
    [platformFilter, localFolderParam, kindParam, sort.rawValue]
  }

  private var sortedPlatforms: [(key: String, value: Int)] {
    downloads.stats.platforms.sorted { $0.value > $1.value }
  }

  private var showMissingDepBanner: Bool {
    guard !dismissedDepBanner, let deps = downloads.dependencies else { return false }
    return !deps.ytdlp.ok || !deps.ffmpeg.ok || !deps.node.ok
  }

  private var isShowingFailedScope: Bool {
    downloads.activeScope == .failed
  }

  @ViewBuilder
  private var primaryListBody: some View {
    if isShowingFailedScope {
      FailedDownloadsSection(downloads: downloads)
    } else if !loaded {
      ProgressView("正在加载下载列表…")
        .frame(maxWidth: .infinity, minHeight: 260)
    } else if let loadError, entries.isEmpty {
      errorRecoveryState(loadError)
    } else if entries.isEmpty {
      emptyState
    } else if viewMode == "list" {
      listView
    } else {
      gridView
    }
  }

  @ViewBuilder
  private var paginationFooter: some View {
    if loadingMore {
      HStack(spacing: 8) {
        ProgressView().controlSize(.small)
        Text("正在加载更多…").font(.caption).foregroundStyle(.secondary)
      }
      .frame(maxWidth: .infinity)
      .padding(.vertical, 8)
    } else if more && !isShowingFailedScope && !entries.isEmpty {
      HStack {
        Text(
          totalCount.map { "已显示 \(entries.count) / 共 \($0) 项" }
            ?? "已显示 \(entries.count) 项"
        )
        .font(.caption).foregroundStyle(.secondary).monospacedDigit()
        Spacer()
        Button("加载更多") { Task { await loadMore() } }
          .buttonStyle(.bordered)
          .controlSize(.small)
      }
      .padding(.top, 4)
    }
  }

  private var mainCanvasView: some View {
    ZStack(alignment: .bottom) {
      VStack(spacing: 0) {
        if showMissingDepBanner {
          dependencyBanner
          Divider().opacity(0.6)
        }

        if let clip = clipboardCandidate {
          clipboardPillBanner(clip)
          Divider().opacity(0.6)
        }

        if !isShowingFailedScope {
          filterHeaderBar
          Divider().opacity(0.6)
        }

        ScrollViewReader { scrollProxy in
          ScrollView {
            VStack(alignment: .leading, spacing: 18) {
              if !downloads.active.isEmpty && !isShowingFailedScope {
                ActiveDownloadsSection(downloads: downloads)
              }

              if !isShowingFailedScope && !downloads.failed.isEmpty {
                InlineFailedDownloadsSection(downloads: downloads) {
                  downloads.activeScope = .failed
                }
              }

              primaryListBody
              paginationFooter
            }
            .padding(.horizontal, 20)
            .padding(.top, 16)
            .padding(.bottom, selection.count >= 2 ? 78 : 24)
            .frame(maxWidth: .infinity, alignment: .top)
          }
          .background {
            // Clicking blank canvas in either Grid or List clears selection cleanly.
            Color.clear
              .contentShape(Rectangle())
              .onTapGesture {
                if !selection.isEmpty { selection.removeAll() }
              }
          }
          .onChange(of: anchor) { _, targetId in
            if let targetId {
              withAnimation(.easeOut(duration: 0.14)) {
                scrollProxy.scrollTo(targetId)
              }
            }
          }
        }
      }

      // Restrained floating batch capsule — ONLY shown when 2+ items are selected!
      if selection.count >= 2 && !isShowingFailedScope {
        floatingBatchCapsule
          .padding(.bottom, 18)
          .transition(.move(edge: .bottom).combined(with: .opacity))
          .zIndex(40)
      }

      if isDropTargeted {
        dropOverlay
          .transition(.opacity)
          .zIndex(50)
      }
    }
    .background(Color(nsColor: .windowBackgroundColor))
    .background {
      GeometryReader { geo in
        Color.clear
          .onAppear { updateGridColumns(for: geo.size.width) }
          .onChange(of: geo.size.width) { _, w in updateGridColumns(for: w) }
      }
    }
    .onDrop(of: [.fileURL, .url, .plainText], isTargeted: $isDropTargeted) { providers in
      handleDrop(providers)
    }
  }

  private var baseLayout: some View {
    HStack(spacing: 0) {
      mainCanvasView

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
    .animation(.snappy(duration: 0.2), value: selection.count >= 2)
  }

  private var lifecycleBoundLayout: some View {
    baseLayout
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
        Task { await downloads.refreshFolders() }
      }
      .onChange(of: downloads.revision) { _, _ in Task { await reload() } }
      .onChange(of: downloads.activeScope) { _, _ in
        selection.removeAll()
        anchor = nil
      }
      .onChange(of: downloads.notice) { _, newNotice in
        if !newNotice.isEmpty {
          let code = downloads.noticeCode
          downloads.notice = ""
          downloads.noticeCode = nil
          app.showFailureToast(newNotice, code: code)
        }
      }
  }

  private var commandBoundLayout: some View {
    lifecycleBoundLayout
      .onChange(of: filter) { _, _ in selection.removeAll() }
      .onChange(of: showInspector) { _, visible in
        app.downloadsInspectorVisible = visible
      }
      .onChange(of: selection) { _, next in
        app.hasFloatingSelectionBar = (app.pane == .downloads && next.count >= 2 && !isShowingFailedScope)
        if let first = selected.first {
          QuickLookCoordinator.shared.updateIfVisible(urls: first.quickLookTargets)
        }
      }
      .onChange(of: app.pane) { _, pane in
        app.hasFloatingSelectionBar = (pane == .downloads && selection.count >= 2 && !isShowingFailedScope)
      }
      .onChange(of: app.openImportManifestToken) { _, _ in
        selectManifest()
      }
      .onChange(of: app.toggleInspectorToken) { _, _ in
        guard app.pane == .downloads else { return }
        withAnimation(.snappy(duration: 0.2)) {
          if showInspector {
            showInspector = false
          } else {
            if selection.isEmpty, let first = entries.first {
              selection = [first.id]
              anchor = first.id
            }
            if inspectedEntry != nil { showInspector = true }
          }
        }
      }
      .onChange(of: app.quickLookToken) { _, _ in
        guard app.pane == .downloads else { return }
        triggerQuickLook()
      }
      .onChange(of: app.keyCommandToken) { _, _ in
        guard app.pane == .downloads, let cmd = app.lastKeyCommand else { return }
        handleKeyCommand(cmd)
      }
  }

  var body: some View {
    commandBoundLayout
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
            .keyboardShortcut(.cancelAction)
          Button("保存") {
            rename(entry)
            renaming = nil
          }
          .buttonStyle(.borderedProminent)
          .keyboardShortcut(.defaultAction)
        }
      }
      .padding(20).frame(width: 420)
    }
    .confirmationDialog(
      deleting.count == 1
        ? "将「\(deleting[0].title)」移到废纸篓？" : "将选中的 \(deleting.count) 项移到废纸篓？",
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

  private func updateGridColumns(for width: CGFloat) {
    let available = max(200, width - 40)
    let spacing: CGFloat = 14
    let minItem: CGFloat = 196
    let cols = max(1, Int((available + spacing) / (minItem + spacing)))
    if cols != gridColumnsCount {
      gridColumnsCount = cols
    }
  }

  // MARK: - Subdued Filter & Folder Scope Header Bar

  private var filterHeaderBar: some View {
    HStack(spacing: 10) {
      // Segmented type filter (Apple standard)
      HStack(spacing: 3) {
        ForEach(LibraryFilter.allCases) { item in
          let active = filter == item
          Button {
            filter = item
          } label: {
            Text(item.title)
              .font(.caption.weight(active ? .semibold : .regular))
              .foregroundStyle(active ? Color.primary : .secondary)
              .padding(.horizontal, 10)
              .padding(.vertical, 4.5)
              .background(
                Capsule().fill(active ? FetchyTheme.elevatedSurface : Color.clear)
              )
              .overlay {
                if active {
                  Capsule().strokeBorder(FetchyTheme.hairline, lineWidth: 0.5)
                }
              }
          }
          .buttonStyle(.plain)
          .focusEffectDisabled()
        }
      }
      .padding(2)
      .background(Capsule().fill(FetchyTheme.subtleSurface))

      if sortedPlatforms.count > 1 {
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
            Image(systemName: "chevron.down").font(.system(size: 9, weight: .semibold))
          }
          .font(.caption)
          .foregroundStyle(platformFilter.isEmpty ? .secondary : fetchyAccent)
          .padding(.horizontal, 9)
          .padding(.vertical, 4.5)
          .background(Capsule().fill(FetchyTheme.subtleSurface))
        }
        .buttonStyle(.plain)
      }

      if case .folder(let rel) = downloads.activeScope {
        HStack(spacing: 5) {
          FetchyLineIcon(name: .folderDown, size: 12, strokeWidth: 1.75, color: fetchyAccent)
          Text("新下载将存入「\(rel)」")
            .font(.caption)
            .foregroundStyle(.secondary)
            .lineLimit(1)
        }
        .padding(.leading, 4)
      }

      Spacer(minLength: 8)

      if let total = totalCount, total > 0 {
        Text("\(total) 项")
          .font(.caption)
          .foregroundStyle(.tertiary)
          .monospacedDigit()
      }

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
          FetchyLineIcon(name: .arrowUpDown, size: 12, strokeWidth: 1.75, color: .secondary)
          Text(sort.title)
        }
        .font(.caption)
        .foregroundStyle(.secondary)
        .padding(.horizontal, 8)
        .padding(.vertical, 4)
        .background(Capsule().fill(FetchyTheme.subtleSurface))
      }
      .buttonStyle(.plain)
      .help("排序方式")

      if case .folder(let rel) = downloads.activeScope {
        Button {
          downloads.openSubfolderInFinder(rel)
        } label: {
          FetchyLineIcon(name: .externalLink, size: 13, strokeWidth: 1.75, color: .secondary)
        }
        .buttonStyle(.plain)
        .help("在访达中打开此子文件夹")
      }
    }
    .padding(.horizontal, 20)
    .padding(.vertical, 8)
  }

  // MARK: - Restrained Multi-Select Floating Batch Capsule (2+ Items Only)

  private var floatingBatchCapsule: some View {
    HStack(spacing: 10) {
      Text("已选 \(selection.count) 项")
        .font(.callout.weight(.semibold))
        .monospacedDigit()
        .padding(.leading, 4)

      Divider()
        .frame(height: 16)

      Menu {
        moveSubmenuItems(for: selected)
      } label: {
        HStack(spacing: 5) {
          FetchyLineIcon(name: .folder, size: 13, strokeWidth: 1.75, color: .primary)
          Text("移动到…")
            .font(.callout.weight(.medium))
        }
      }
      .menuStyle(.borderlessButton)
      .fixedSize()

      Button {
        deleting = selected
      } label: {
        HStack(spacing: 4) {
          FetchyLineIcon(name: .trash, size: 13, strokeWidth: 1.75, color: .red)
          Text("移到废纸篓")
            .font(.callout.weight(.medium))
            .foregroundStyle(.red)
        }
      }
      .buttonStyle(.plain)

      Divider()
        .frame(height: 16)

      Button {
        selection.removeAll()
        anchor = nil
      } label: {
        Image(systemName: "xmark")
          .font(.caption.weight(.semibold))
          .foregroundStyle(.secondary)
          .frame(width: 22, height: 22)
          .contentShape(Circle())
      }
      .buttonStyle(.plain)
      .help("取消选择 (Esc)")
    }
    .padding(.horizontal, 14)
    .padding(.vertical, 9)
    .background(.regularMaterial, in: Capsule())
    .overlay {
      Capsule().strokeBorder(FetchyTheme.hairline, lineWidth: 0.75)
    }
    .shadow(color: .black.opacity(0.16), radius: 14, y: 5)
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
        Button("取消") { runtimeManager.cancelInstall() }
          .controlSize(.small)
      } else {
        VStack(alignment: .leading, spacing: 1) {
          Text("未检测到运行组件（\(missing)），点击右侧即可一键自动安装。")
            .font(.callout)
            .lineLimit(1)
          if let err = runtimeManager.lastError, !err.isEmpty {
            Text(err).font(.caption2).foregroundStyle(.orange).lineLimit(1)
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
    .background((runtimeManager.isInstalling ? fetchyAccent : Color.orange).opacity(0.09))
  }

  private func clipboardPillBanner(_ clip: (url: String, platform: String)) -> some View {
    HStack(spacing: 10) {
      FetchyLineIcon(name: .clipboardPaste, size: 15, strokeWidth: 1.8, color: fetchyAccent)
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
      Color(nsColor: .windowBackgroundColor).opacity(0.86)
      RoundedRectangle(cornerRadius: 16, style: .continuous)
        .strokeBorder(fetchyAccent, style: StrokeStyle(lineWidth: 2, dash: [8, 6]))
        .background(
          RoundedRectangle(cornerRadius: 16, style: .continuous)
            .fill(fetchyAccent.opacity(0.06))
        )
        .padding(18)
      VStack(spacing: 12) {
        FetchyLayeredIcon(name: .download, size: 52, color: fetchyAccent, isActive: true)
        Text(
          downloads.activeScope.activeSubfolderTarget.map { "松开即可下载到「\($0)」" }
            ?? "松开即可下载链接或导入清单"
        )
        .font(.title3.weight(.semibold))
        Text("支持拖入浏览器地址栏链接、多行文本链接或 .json 收藏清单")
          .font(.callout)
          .foregroundStyle(.secondary)
      }
    }
  }

  // MARK: - Empty, Error, Grid & List Views

  private func errorRecoveryState(_ errorText: String) -> some View {
    VStack(spacing: 14) {
      FetchyLayeredIcon(name: .triangleAlert, size: 48, color: .orange)
      Text("无法连接到本地下载服务").font(.headline)
      Text(errorText).font(.callout).foregroundStyle(.secondary).multilineTextAlignment(.center)
      HStack(spacing: 10) {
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
        Button("打开环境设置") { app.openSettings(tab: .environment) }
      }
    }
    .frame(maxWidth: .infinity, minHeight: 300)
  }

  private var emptyState: some View {
    VStack(spacing: 14) {
      FetchyLayeredIcon(
        name: !query.isEmpty
          ? .search
          : (downloads.activeScope.activeSubfolderTarget != nil ? .folder : .download),
        size: 52,
        color: fetchyAccent
      )
      Text(
        !query.isEmpty
          ? "没有找到匹配项"
          : (downloads.activeScope.activeSubfolderTarget.map { "「\($0)」还是空的" }
            ?? "还没有已下载的内容")
      )
      .font(.headline)
      Text(
        !query.isEmpty
          ? "试试其他关键词或切换筛选条件。"
          : (downloads.activeScope.activeSubfolderTarget != nil
            ? "拖拽已有卡片到左侧此文件夹，或直接按 ⌘V 粘贴链接下载到这里。"
            : "按 ⌘V 粘贴视频或帖子链接、拖入链接，或切换到内置浏览器批量下载。")
      )
      .font(.callout)
      .foregroundStyle(.secondary)
      .multilineTextAlignment(.center)
      .frame(maxWidth: 420)

      HStack(spacing: 10) {
        if query.isEmpty {
          Button("粘贴链接下载 (⌘V)") { app.pasteAndDownloadFromClipboard() }
            .buttonStyle(.borderedProminent)
          Button("打开浏览器") { app.pane = .browser }
          if !platformFilter.isEmpty || filter != .all {
            Button("查看全部") {
              platformFilter = ""
              filter = .all
            }
          }
        } else {
          Button("清空搜索") { app.downloadsSearchText = "" }
        }
      }
    }
    .frame(maxWidth: .infinity, minHeight: 300)
  }

  var gridView: some View {
    LazyVGrid(columns: [GridItem(.adaptive(minimum: 196, maximum: 260), spacing: 14)], spacing: 16) {
      ForEach(entries) { entry in
        EntryCard(
          entry: entry,
          selected: selection.contains(entry.id),
          showFolderTag: downloads.activeScope == .all
        )
        .id(entry.id)
        .onTapGesture {
          if NSApp.currentEvent?.clickCount == 2 { open([entry]) } else { click(entry.id) }
        }
        .onDrag { FetchyDrag.makeProvider(for: entry, selectedEntries: selected) }
        .contextMenu { menu(for: targets(entry)) }
        .onAppear {
          if entry.id == entries.last?.id, more, !loadingMore {
            Task { await loadMore() }
          }
        }
      }
    }
    .frame(maxWidth: .infinity, alignment: .top)
    .focusable()
    .focusEffectDisabled()
    .focused($gridFocused)
    .onCommand(#selector(NSText.selectAll(_:))) { selectAll() }
    .onDeleteCommand { if !selection.isEmpty { deleting = selected } }
  }

  var listView: some View {
    LazyVStack(spacing: 2) {
      ForEach(entries) { entry in
        EntryListRow(
          entry: entry,
          selected: selection.contains(entry.id),
          showFolderTag: downloads.activeScope == .all
        )
        .id(entry.id)
        .onTapGesture {
          if NSApp.currentEvent?.clickCount == 2 { open([entry]) } else { click(entry.id) }
        }
        .onDrag { FetchyDrag.makeProvider(for: entry, selectedEntries: selected) }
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

  // MARK: - Context Menu & Move-To Submenu

  @ViewBuilder private func moveSubmenuItems(for items: [LibraryEntry]) -> some View {
    Button("默认目录") {
      moveItems(items, to: "", label: "默认目录")
    }
    if !downloads.folders.isEmpty {
      Divider()
      ForEach(downloads.folders) { folder in
        let indent = String(repeating: "  ", count: folder.depth)
        Button("\(indent)\(folder.name)") {
          moveItems(items, to: folder.path, label: folder.name)
        }
      }
    }
    Divider()
    Button("新建子文件夹并移动…") {
      app.promptCreateFolder(parent: "", thenMoveKeys: items.map(\.id))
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
          anchor = entry.id
          withAnimation(.snappy(duration: 0.2)) { showInspector = true }
        }
        Divider()
      }
      Button(items.count == 1 ? "打开文件 (⌘↓)" : "打开 \(items.count) 个文件 (⌘↓)") { open(items) }
      Button("在访达中显示") { reveal(items) }
      Menu("移动到…") {
        moveSubmenuItems(for: items)
      }
      Divider()
      Button("拷贝文件") { copyFiles(items) }
      Button("分享…") { shareFiles(items) }
      if items.count == 1, let entry = items.first {
        if let source = entry.sourceUrl {
          Divider()
          Button("在内置浏览器打开原帖") { app.open(source) }
          Button("拷贝原帖链接") { copyString(source, label: "已复制原帖链接") }
        }
        Divider()
        Button("重命名… (Return)") { startRename(entry) }
      }
      Divider()
      Button(
        items.count == 1 ? "移到废纸篓… (⌘⌫)" : "将 \(items.count) 项移到废纸篓… (⌘⌫)",
        role: .destructive
      ) {
        deleting = items
      }
    }
  }

  // MARK: - Keyboard Navigation & Shortcuts

  private func handleKeyCommand(_ cmd: KeyCommandEvent) {
    guard !isShowingFailedScope else { return }
    switch cmd {
    case .escape:
      if showInspector {
        withAnimation(.snappy(duration: 0.2)) { showInspector = false }
      } else if !selection.isEmpty {
        selection.removeAll()
        anchor = nil
      }
    case .deleteSelection:
      if !selection.isEmpty { deleting = selected }
    case .renameSelection:
      if selected.count == 1, let only = selected.first {
        startRename(only)
      }
    case .openSelection:
      if !selected.isEmpty { open(selected) }
    case .navigate(let direction, let extend):
      navigateSelection(direction, extend: extend)
    }
  }

  private func navigateSelection(_ direction: KeyNavDirection, extend: Bool) {
    guard !entries.isEmpty else { return }
    let cols = viewMode == "list" ? 1 : max(1, gridColumnsCount)
    guard let currentId = anchor ?? selected.first?.id,
      let idx = entries.firstIndex(where: { $0.id == currentId })
    else {
      let firstId = entries[0].id
      selection = [firstId]
      anchor = firstId
      rangeOrigin = firstId
      return
    }
    let nextIdx: Int
    switch direction {
    case .left:
      nextIdx = max(0, idx - 1)
    case .right:
      nextIdx = min(entries.count - 1, idx + 1)
    case .up:
      nextIdx = max(0, idx - cols)
    case .down:
      nextIdx = min(entries.count - 1, idx + cols)
    }
    let nextId = entries[nextIdx].id
    if extend {
      let originId = rangeOrigin ?? currentId
      rangeOrigin = originId
      if let originIdx = entries.firstIndex(where: { $0.id == originId }) {
        let lo = min(originIdx, nextIdx)
        let hi = max(originIdx, nextIdx)
        selection = Set(entries[lo...hi].map(\.id))
      } else {
        selection.insert(nextId)
      }
    } else {
      selection = [nextId]
      rangeOrigin = nextId
    }
    anchor = nextId
  }

  // MARK: - Actions

  private func moveItems(_ items: [LibraryEntry], to targetFolder: String, label: String) {
    let keys = items.map(\.id)
    guard !keys.isEmpty else { return }
    Task {
      do {
        let receipt = try await downloads.moveWorks(keys: keys, to: targetFolder)
        if receipt.moved > 0 {
          selection.subtract(keys)
          app.showToast("已将 \(receipt.moved) 项移至「\(label)」", style: .success)
          await reload()
        } else if receipt.missing > 0 || receipt.unavailable > 0 {
          app.showToast("所选条目缺少可移动的本地下载文件", style: .warning)
        } else {
          app.showToast("所选条目已在「\(label)」中", style: .info)
        }
      } catch {
        app.showToast(error.localizedDescription, style: .error)
      }
    }
  }

  private func handleDrop(_ providers: [NSItemProvider]) -> Bool {
    guard !providers.isEmpty else { return false }
    Task { @MainActor in
      var droppedURLs: [String] = []
      var manifestFile: URL?

      for provider in providers {
        if provider.hasItemConformingToTypeIdentifier(UTType.fileURL.identifier) {
          if let url = await loadFileURL(from: provider), url.pathExtension.lowercased() == "json" {
            manifestFile = url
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
        if let data = item as? Data, let url = URL(dataRepresentation: data, relativeTo: nil) {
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
      anchor = first.id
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
    app.showToast(
      urls.count == 1 ? "已拷贝文件到剪贴板" : "已拷贝 \(urls.count) 个文件到剪贴板", style: .success)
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
        await downloads.refreshFolders()
        await reload()
      } catch {
        app.showToast(error.localizedDescription, style: .error)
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
        sort.rawValue, localFolderParam,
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
    reloadGeneration += 1
    let gen = reloadGeneration
    let key = ([query] + scope).joined(separator: "\u{1f}")
    let keep = key == scopeKey ? max(entries.count, 1) : 1
    do {
      var rows: [LibraryEntry] = []
      var hasMore = false
      var total: Int?
      repeat {
        let page = try await search(offset: rows.count)
        guard !Task.isCancelled, gen == reloadGeneration else { return }
        rows += page.items
        hasMore = page.hasMore
        total = page.total
        if page.items.isEmpty { break }
      } while hasMore && rows.count < keep
      guard !Task.isCancelled, gen == reloadGeneration else { return }
      entries = applyLocalSort(rows)
      more = hasMore
      totalCount = total
      scopeKey = key
      loadError = nil
      loaded = true
      selection.formIntersection(rows.map(\.id))
    } catch {
      guard !Task.isCancelled, gen == reloadGeneration else { return }
      loaded = true
      loadError = error.localizedDescription
    }
  }

  private func loadMore() async {
    guard !loadingMore, more else { return }
    let gen = reloadGeneration
    loadingMore = true
    defer { loadingMore = false }
    do {
      let page = try await search(offset: entries.count)
      guard !Task.isCancelled, gen == reloadGeneration else { return }
      let existing = Set(entries.map(\.id))
      let appended = page.items.filter { !existing.contains($0.id) }
      entries = applyLocalSort(entries + appended)
      more = page.hasMore && !appended.isEmpty
      if let total = page.total { totalCount = total }
    } catch {
      guard !Task.isCancelled, gen == reloadGeneration else { return }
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
