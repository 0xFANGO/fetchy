import AppKit
import KubaiIcons
import SwiftUI
import UniformTypeIdentifiers

// MARK: - Adaptive Semantic Brand & Surface System

/// Dynamic Fetchy vermilion accent: rich terracotta (#C94227) in Light Mode,
/// luminous coral-vermilion (#F06449) in Dark Mode for crisp WCAG legibility.
let fetchyAccentNSColor = NSColor(name: NSColor.Name("FetchyAccent")) { appearance in
  let isDark = appearance.bestMatch(from: [.darkAqua, .aqua]) == .darkAqua
  return isDark
    ? NSColor(srgbRed: 0.941, green: 0.392, blue: 0.286, alpha: 1.0)
    : NSColor(srgbRed: 0.788, green: 0.259, blue: 0.153, alpha: 1.0)
}

let fetchyAccent = Color(nsColor: fetchyAccentNSColor)

enum FetchyTheme {
  static let cardCornerRadius: CGFloat = 10
  static let listRowCornerRadius: CGFloat = 8
  static let pillCornerRadius: CGFloat = 999

  static let subtleSurface = Color(
    nsColor: NSColor(name: nil) { appearance in
      let isDark = appearance.bestMatch(from: [.darkAqua, .aqua]) == .darkAqua
      return isDark
        ? NSColor.white.withAlphaComponent(0.055)
        : NSColor.black.withAlphaComponent(0.032)
    })

  static let elevatedSurface = Color(
    nsColor: NSColor(name: nil) { appearance in
      let isDark = appearance.bestMatch(from: [.darkAqua, .aqua]) == .darkAqua
      return isDark
        ? NSColor.white.withAlphaComponent(0.075)
        : NSColor(srgbRed: 1.0, green: 1.0, blue: 1.0, alpha: 0.88)
    })

  static let hoverSurface = Color(
    nsColor: NSColor(name: nil) { appearance in
      let isDark = appearance.bestMatch(from: [.darkAqua, .aqua]) == .darkAqua
      return isDark
        ? NSColor.white.withAlphaComponent(0.08)
        : NSColor.black.withAlphaComponent(0.045)
    })

  static let hairline = Color(
    nsColor: NSColor(name: nil) { appearance in
      let isDark = appearance.bestMatch(from: [.darkAqua, .aqua]) == .darkAqua
      return isDark
        ? NSColor.white.withAlphaComponent(0.11)
        : NSColor.black.withAlphaComponent(0.08)
    })

  static let selectionFill = fetchyAccent.opacity(0.14)

  static let secondarySelectionFill = Color(
    nsColor: NSColor(name: nil) { appearance in
      let isDark = appearance.bestMatch(from: [.darkAqua, .aqua]) == .darkAqua
      return isDark
        ? NSColor.white.withAlphaComponent(0.11)
        : NSColor.black.withAlphaComponent(0.065)
    })
}

// MARK: - Layered KubaiIcons Wrappers (Respecting Reduce Motion)

/// Tier 1 (Toolbar / Small Inline Controls): crisp animated stroke icon.
struct FetchyLineIcon: View {
  let name: KubaiLineName
  var size: CGFloat = 15
  var strokeWidth: CGFloat = 1.75
  var color: Color = .primary
  var isActive: Bool? = nil
  var trigger: Int = 0
  @Environment(\.accessibilityReduceMotion) private var reduceMotion

  var body: some View {
    Group {
      if reduceMotion {
        KubaiLineIcon(name, progress: 0, size: size, strokeWidth: strokeWidth, color: color)
      } else if let isActive {
        KubaiLineIcon(name, isActive: isActive, size: size, strokeWidth: strokeWidth, color: color)
      } else if trigger > 0 {
        KubaiLineIcon(name, trigger: trigger, size: size, strokeWidth: strokeWidth, color: color)
      } else {
        KubaiLineIcon(name, size: size, strokeWidth: strokeWidth, color: color)
      }
    }
    .frame(width: size, height: size)
  }
}

/// Tier 2 (Sidebar Navigation & Subfolder Tree): warm two-tone animated icon.
struct FetchyDuotoneIcon: View {
  let name: KubaiDuotoneName
  var size: CGFloat = 17
  var color: Color = fetchyAccent
  var isActive: Bool? = nil
  @Environment(\.accessibilityReduceMotion) private var reduceMotion

  var body: some View {
    Group {
      if reduceMotion {
        KubaiDuotoneIcon(name, progress: 0, size: size, color: color)
      } else if let isActive {
        KubaiDuotoneIcon(name, isActive: isActive, size: size, color: color)
      } else {
        KubaiDuotoneIcon(name, size: size, color: color)
      }
    }
    .frame(width: size, height: size)
  }
}

/// Tier 3 (Empty States & Drop Zones): rich layered dimensional Kubai icon.
struct FetchyLayeredIcon: View {
  let name: KubaiIconName
  var size: CGFloat = 48
  var color: Color = fetchyAccent
  var variant: KubaiIconVariant = .soft
  var isActive: Bool? = nil
  @Environment(\.accessibilityReduceMotion) private var reduceMotion

  var body: some View {
    Group {
      if reduceMotion {
        KubaiIcon(name, progress: 0, size: size, color: color, variant: variant)
      } else if let isActive {
        KubaiIcon(name, isActive: isActive, size: size, color: color, variant: variant)
      } else {
        KubaiIcon(name, size: size, color: color, variant: variant)
      }
    }
    .frame(width: size, height: size)
  }
}

// MARK: - Download Subfolders, Scopes & Drag-and-Drop Payloads

struct DownloadFolderNode: Identifiable, Equatable, Hashable {
  let path: String
  let name: String
  let parent: String
  let depth: Int
  let itemCount: Int
  let totalItemCount: Int
  let unindexedFileCount: Int

  var id: String { path }

  init?(_ row: [String: Any]) {
    guard let path = row["path"] as? String, !path.isEmpty,
      let name = row["name"] as? String, !name.isEmpty
    else { return nil }
    self.path = path
    self.name = name
    self.parent = row["parent"] as? String ?? ""
    self.depth = (row["depth"] as? NSNumber)?.intValue ?? 0
    self.itemCount = (row["itemCount"] as? NSNumber)?.intValue ?? 0
    self.totalItemCount = (row["totalItemCount"] as? NSNumber)?.intValue ?? itemCount
    self.unindexedFileCount = (row["unindexedFileCount"] as? NSNumber)?.intValue ?? 0
  }
}

struct MoveWorksReceipt {
  let moved: Int
  let alreadyInTarget: Int
  let missing: Int
  let unavailable: Int
}

struct DeleteFolderReceipt {
  let removedDirectory: Bool
  let movedToRoot: Int
  let trashFiles: [URL]
}

enum DownloadsScope: Hashable {
  case all
  case root
  case folder(String)
  case failed

  var localFolderFilterParam: String {
    switch self {
    case .all: return "__all__"
    case .root: return "__root__"
    case .folder(let rel): return rel
    case .failed: return "__all__"
    }
  }

  /// Target subfolder for new downloads initiated while viewing this scope (nil = root).
  var activeSubfolderTarget: String? {
    if case .folder(let rel) = self { return rel }
    return nil
  }

  var displayTitle: String {
    switch self {
    case .all: return "全部下载"
    case .root: return "默认目录"
    case .folder(let rel): return rel.split(separator: "/").last.map(String.init) ?? rel
    case .failed: return "需处理"
    }
  }
}

struct OutputDirInspection: Equatable {
  let currentDir: String
  let targetDir: String
  let sameDir: Bool
  let isNested: Bool
  let hasActiveDownloads: Bool
  let isEmpty: Bool
  let visibleEntryCount: Int
  let fileCount: Int
  let subfolderCount: Int
  let indexedWorkCount: Int

  init?(_ dict: [String: Any]) {
    guard let currentDir = dict["currentDir"] as? String,
      let targetDir = dict["targetDir"] as? String
    else { return nil }
    self.currentDir = currentDir
    self.targetDir = targetDir
    self.sameDir = (dict["sameDir"] as? Bool) ?? false
    self.isNested = (dict["isNested"] as? Bool) ?? false
    self.hasActiveDownloads = (dict["hasActiveDownloads"] as? Bool) ?? false
    self.isEmpty = (dict["isEmpty"] as? Bool) ?? true
    self.visibleEntryCount = (dict["visibleEntryCount"] as? NSNumber)?.intValue ?? 0
    self.fileCount = (dict["fileCount"] as? NSNumber)?.intValue ?? 0
    self.subfolderCount = (dict["subfolderCount"] as? NSNumber)?.intValue ?? 0
    self.indexedWorkCount = (dict["indexedWorkCount"] as? NSNumber)?.intValue ?? 0
  }
}

@MainActor private final class DragSessionStore {
  static let shared = DragSessionStore()
  private struct Entry {
    let keys: [String]
    let createdAt: Date
  }
  private var entries: [String: Entry] = [:]
  private let ttl: TimeInterval = 120
  private let maxEntries = 64

  func register(keys: [String]) -> String {
    prune()
    let token = UUID().uuidString
    entries[token] = Entry(keys: Array(keys.prefix(500)), createdAt: Date())
    if entries.count > maxEntries {
      let oldest = entries.sorted { $0.value.createdAt < $1.value.createdAt }
        .prefix(entries.count - maxEntries)
      for (k, _) in oldest { entries.removeValue(forKey: k) }
    }
    return token
  }

  func resolve(token: String) -> [String] {
    prune()
    return entries[token]?.keys ?? []
  }

  private func prune() {
    let cutoff = Date().addingTimeInterval(-ttl)
    entries = entries.filter { $0.value.createdAt >= cutoff }
  }
}

enum FetchyDrag {
  /// Internal drag representation carrying only an opaque process-local session UUID.
  /// External apps cannot forge arbitrary work keys, and Finder drops receive the real file URL.
  static let workKeysType = UTType(exportedAs: "app.fetchy.desktop.work-keys", conformingTo: .data)
  static let workKeysIdentifier = "app.fetchy.desktop.work-keys"

  @MainActor
  static func makeProvider(for entry: LibraryEntry, selectedEntries: [LibraryEntry]) -> NSItemProvider {
    let draggedKeys: [String] =
      selectedEntries.contains(where: { $0.id == entry.id })
      ? selectedEntries.map(\.id)
      : [entry.id]

    let provider: NSItemProvider
    if let target = entry.openTarget, FileManager.default.fileExists(atPath: target.path),
      let fileProvider = NSItemProvider(contentsOf: target)
    {
      fileProvider.suggestedName = target.lastPathComponent
      provider = fileProvider
    } else if let source = entry.sourceUrl, let url = URL(string: source) {
      provider = NSItemProvider(object: url as NSURL)
    } else {
      provider = NSItemProvider(object: entry.title as NSString)
    }

    let token = DragSessionStore.shared.register(keys: draggedKeys)
    let tokenData = Data(token.utf8)
    provider.registerDataRepresentation(
      forTypeIdentifier: workKeysIdentifier, visibility: .ownProcess
    ) { completion in
      completion(tokenData, nil)
      return nil
    }
    return provider
  }

  static func extractWorkKeys(from providers: [NSItemProvider]) async -> [String] {
    var result: [String] = []
    var seen = Set<String>()
    let matching = providers
      .filter { $0.hasItemConformingToTypeIdentifier(workKeysIdentifier) }
      .prefix(16)
    for provider in matching {
      let token: String? = await withCheckedContinuation { continuation in
        provider.loadDataRepresentation(forTypeIdentifier: workKeysIdentifier) { data, _ in
          guard let data, data.count > 0, data.count <= 128,
            let raw = String(data: data, encoding: .utf8)
          else {
            continuation.resume(returning: nil)
            return
          }
          continuation.resume(returning: raw)
        }
      }
      guard let token else { continue }
      let keys = await MainActor.run { DragSessionStore.shared.resolve(token: token) }
      for k in keys where seen.insert(k).inserted {
        result.append(k)
      }
    }
    return result
  }
}

// MARK: - Live Finder Subfolder Directory Watcher (kqueue VNODE)

@MainActor final class SubfolderWatcher {
  private var source: DispatchSourceFileSystemObject?
  private var fd: Int32 = -1
  private var watchedPath: String?
  private var debounceTask: Task<Void, Never>?

  func watch(directory: URL, onChange: @escaping @MainActor () -> Void) {
    let targetPath = directory.standardizedFileURL.path
    if watchedPath == targetPath && source != nil { return }
    stop()
    try? FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
    let descriptor = open(targetPath, O_EVTONLY)
    guard descriptor >= 0 else { return }
    fd = descriptor
    watchedPath = targetPath
    let dispatchSource = DispatchSource.makeFileSystemObjectSource(
      fileDescriptor: descriptor,
      eventMask: [.write, .rename, .delete, .attrib],
      queue: DispatchQueue.main
    )
    dispatchSource.setEventHandler { [weak self] in
      guard let self else { return }
      self.debounceTask?.cancel()
      self.debounceTask = Task { @MainActor in
        try? await Task.sleep(nanoseconds: 300_000_000)
        guard !Task.isCancelled else { return }
        onChange()
      }
    }
    dispatchSource.setCancelHandler {
      close(descriptor)
    }
    source = dispatchSource
    dispatchSource.resume()
  }

  func stop() {
    debounceTask?.cancel()
    debounceTask = nil
    if let s = source {
      s.cancel()
      source = nil
      fd = -1
    } else if fd >= 0 {
      close(fd)
      fd = -1
    }
    watchedPath = nil
  }

  deinit {
    debounceTask?.cancel()
    source?.cancel()
  }
}

// MARK: - Unified Keyboard Command Bus

enum KeyNavDirection {
  case up, down, left, right
}

enum KeyCommandEvent: Equatable {
  case navigate(KeyNavDirection, extend: Bool)
  case escape
  case deleteSelection
  case renameSelection
  case openSelection
}
