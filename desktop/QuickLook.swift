import AppKit
import QuickLookUI
import SwiftUI

/// Custom NSWindow subclass that properly participates in AppKit's QLPreviewPanel responder chain.
final class FetchyMainWindow: NSWindow {
  override func acceptsPreviewPanelControl(_ panel: QLPreviewPanel!) -> Bool {
    true
  }

  override func beginPreviewPanelControl(_ panel: QLPreviewPanel!) {
    QuickLookCoordinator.shared.attach(to: panel)
  }

  override func endPreviewPanelControl(_ panel: QLPreviewPanel!) {
    QuickLookCoordinator.shared.detach(from: panel)
  }
}

/// Manages native macOS Quick Look (`Space`) previews for downloaded videos, images, and offline HTML/Markdown.
@MainActor final class QuickLookCoordinator: NSObject, QLPreviewPanelDataSource, QLPreviewPanelDelegate {
  static let shared = QuickLookCoordinator()

  private var previewURLs: [NSURL] = []

  func attach(to panel: QLPreviewPanel) {
    panel.dataSource = self
    panel.delegate = self
  }

  func detach(from panel: QLPreviewPanel) {
    if panel.dataSource === self { panel.dataSource = nil }
    if panel.delegate === self { panel.delegate = nil }
  }

  func toggle(urls: [URL], startIndex: Int = 0) {
    let existing = urls.filter { FileManager.default.fileExists(atPath: $0.path) }
    guard !existing.isEmpty else { return }

    if QLPreviewPanel.sharedPreviewPanelExists(),
      let panel = QLPreviewPanel.shared(),
      panel.isVisible
    {
      let next = existing.map { $0 as NSURL }
      if next == previewURLs && panel.currentPreviewItemIndex == startIndex {
        panel.orderOut(nil)
        return
      }
      previewURLs = next
      attach(to: panel)
      panel.reloadData()
      panel.currentPreviewItemIndex = min(max(0, startIndex), max(0, previewURLs.count - 1))
      panel.makeKeyAndOrderFront(nil)
      return
    }

    previewURLs = existing.map { $0 as NSURL }
    guard let panel = QLPreviewPanel.shared() else { return }
    attach(to: panel)
    panel.reloadData()
    panel.currentPreviewItemIndex = min(max(0, startIndex), max(0, previewURLs.count - 1))
    panel.makeKeyAndOrderFront(nil)
  }

  func preview(urls: [URL], startIndex: Int = 0) {
    let existing = urls.filter { FileManager.default.fileExists(atPath: $0.path) }
    guard !existing.isEmpty, let panel = QLPreviewPanel.shared() else { return }
    previewURLs = existing.map { $0 as NSURL }
    attach(to: panel)
    panel.reloadData()
    panel.currentPreviewItemIndex = min(max(0, startIndex), max(0, previewURLs.count - 1))
    panel.makeKeyAndOrderFront(nil)
  }

  func updateIfVisible(urls: [URL]) {
    guard QLPreviewPanel.sharedPreviewPanelExists(),
      let panel = QLPreviewPanel.shared(),
      panel.isVisible
    else { return }
    let existing = urls.filter { FileManager.default.fileExists(atPath: $0.path) }
    guard !existing.isEmpty else { return }
    previewURLs = existing.map { $0 as NSURL }
    attach(to: panel)
    panel.reloadData()
  }

  func dismissIfVisible() -> Bool {
    guard QLPreviewPanel.sharedPreviewPanelExists(),
      let panel = QLPreviewPanel.shared(),
      panel.isVisible
    else { return false }
    panel.orderOut(nil)
    return true
  }

  // MARK: - QLPreviewPanelDataSource

  nonisolated func numberOfPreviewItems(in panel: QLPreviewPanel!) -> Int {
    MainActor.assumeIsolated { previewURLs.count }
  }

  nonisolated func previewPanel(_ panel: QLPreviewPanel!, previewItemAt index: Int) -> (any QLPreviewItem)! {
    MainActor.assumeIsolated {
      guard index >= 0 && index < previewURLs.count else { return nil }
      return previewURLs[index]
    }
  }
}

/// Sleek right-side slide-over inspector (`⌘I`, 320pt wide) for a selected LibraryEntry.
struct EntryInspectorView: View {
  let entry: LibraryEntry
  let onClose: () -> Void
  let onOpen: () -> Void
  let onReveal: () -> Void
  let onRename: () -> Void
  let onDelete: () -> Void
  let onOpenSource: (String) -> Void
  let onCopySource: (String) -> Void
  let onQuickLook: ([URL], Int) -> Void

  private var displayFiles: [URL] {
    let existing = entry.files.filter { FileManager.default.fileExists(atPath: $0.path) }
    if !existing.isEmpty { return existing }
    if let target = entry.openTarget, FileManager.default.fileExists(atPath: target.path) {
      return [target]
    }
    return []
  }

  var body: some View {
    VStack(spacing: 0) {
      HStack(spacing: 8) {
        Label("详情检查器", systemImage: "sidebar.right")
          .font(.callout.weight(.semibold))
        Spacer()
        Button(action: onClose) {
          Image(systemName: "xmark")
            .font(.caption.weight(.semibold))
            .foregroundStyle(.secondary)
            .frame(width: 22, height: 22)
            .background(Circle().fill(Color.primary.opacity(0.06)))
        }
        .buttonStyle(.plain)
        .help("关闭检查器 (⌘I)")
      }
      .padding(.horizontal, 14)
      .padding(.vertical, 10)

      Divider()

      ScrollView {
        VStack(alignment: .leading, spacing: 14) {
          // Cover preview (clickable for Quick Look)
          ZStack(alignment: .bottomTrailing) {
            Color.clear
              .aspectRatio(16 / 10, contentMode: .fit)
              .overlay {
                CoverImage(
                  url: entry.cover,
                  kind: entry.coverKind ?? (entry.kind == "video" ? "video" : nil))
              }
              .clipShape(RoundedRectangle(cornerRadius: 10, style: .continuous))
              .overlay {
                RoundedRectangle(cornerRadius: 10, style: .continuous)
                  .strokeBorder(Color.primary.opacity(0.08), lineWidth: 1)
              }

            if !entry.quickLookTargets.isEmpty {
              Button {
                onQuickLook(entry.quickLookTargets, 0)
              } label: {
                Label("快速查看", systemImage: "eye.fill")
                  .font(.caption2.weight(.semibold))
                  .foregroundStyle(.white)
                  .padding(.horizontal, 8).padding(.vertical, 4)
                  .background(Capsule().fill(Color.black.opacity(0.65)))
              }
              .buttonStyle(.plain)
              .padding(8)
              .help("快速查看 (Space)")
            }
          }
          .contentShape(RoundedRectangle(cornerRadius: 10, style: .continuous))
          .onTapGesture {
            if !entry.quickLookTargets.isEmpty {
              onQuickLook(entry.quickLookTargets, 0)
            }
          }

          // Title & metadata
          VStack(alignment: .leading, spacing: 6) {
            Text(entry.title)
              .font(.headline)
              .textSelection(.enabled)
              .fixedSize(horizontal: false, vertical: true)

            HStack(spacing: 6) {
              Text(platformName(entry.platform))
                .font(.caption2.weight(.semibold))
                .foregroundStyle(fetchyAccent)
                .padding(.horizontal, 7).padding(.vertical, 2)
                .background(Capsule().fill(fetchyAccent.opacity(0.12)))

              Text(entry.kindName)
                .font(.caption2.weight(.medium))
                .foregroundStyle(.secondary)
                .padding(.horizontal, 7).padding(.vertical, 2)
                .background(Capsule().fill(Color.primary.opacity(0.06)))

              if !entry.relativeDateText.isEmpty {
                Text(entry.relativeDateText)
                  .font(.caption2)
                  .foregroundStyle(.secondary)
              }
            }

            if !entry.author.isEmpty {
              Label(entry.author, systemImage: "person")
                .font(.caption)
                .foregroundStyle(.secondary)
                .textSelection(.enabled)
            }

            if !entry.folders.isEmpty {
              ScrollView(.horizontal, showsIndicators: false) {
                HStack(spacing: 5) {
                  ForEach(entry.folders, id: \.self) { folder in
                    Label(folder, systemImage: "folder")
                      .font(.caption2)
                      .foregroundStyle(.secondary)
                      .padding(.horizontal, 6).padding(.vertical, 2)
                      .background(Capsule().fill(Color.primary.opacity(0.05)))
                  }
                }
              }
            }
          }

          Divider()

          // Files list
          VStack(alignment: .leading, spacing: 8) {
            HStack {
              Text("本地文件 (\(displayFiles.count))")
                .font(.caption.weight(.semibold))
                .foregroundStyle(.secondary)
              Spacer()
            }

            if displayFiles.isEmpty {
              Text("未找到本地文件，可能已被移动或删除。")
                .font(.caption)
                .foregroundStyle(.secondary)
            } else {
              VStack(spacing: 5) {
                ForEach(Array(displayFiles.enumerated()), id: \.element.path) { index, fileUrl in
                  HStack(spacing: 8) {
                    Image(systemName: symbolForFile(fileUrl))
                      .font(.caption)
                      .foregroundStyle(fetchyAccent)
                      .frame(width: 18)

                    VStack(alignment: .leading, spacing: 1) {
                      Text(fileUrl.lastPathComponent)
                        .font(.caption.weight(.medium))
                        .lineLimit(1)
                        .truncationMode(.middle)
                      if let sizeText = fileSizeString(fileUrl) {
                        Text(sizeText)
                          .font(.caption2)
                          .foregroundStyle(.secondary)
                          .monospacedDigit()
                      }
                    }

                    Spacer(minLength: 4)

                    Button {
                      onQuickLook(displayFiles, index)
                    } label: {
                      Image(systemName: "eye")
                        .font(.caption)
                        .foregroundStyle(.secondary)
                    }
                    .buttonStyle(.plain)
                    .help("快速查看此文件")

                    Button {
                      NSWorkspace.shared.open(fileUrl)
                    } label: {
                      Image(systemName: "arrow.up.forward.square")
                        .font(.caption)
                        .foregroundStyle(.secondary)
                    }
                    .buttonStyle(.plain)
                    .help("使用默认应用打开")
                  }
                  .padding(.horizontal, 8).padding(.vertical, 6)
                  .background(
                    RoundedRectangle(cornerRadius: 7, style: .continuous)
                      .fill(Color(nsColor: .controlBackgroundColor))
                  )
                  .contentShape(Rectangle())
                  .onTapGesture {
                    NSWorkspace.shared.open(fileUrl)
                  }
                }
              }
            }
          }

          // Source URL
          if let source = entry.sourceUrl, !source.isEmpty {
            Divider()
            VStack(alignment: .leading, spacing: 6) {
              Text("原帖链接")
                .font(.caption.weight(.semibold))
                .foregroundStyle(.secondary)
              Text(source)
                .font(.caption2)
                .foregroundStyle(.secondary)
                .lineLimit(2)
                .truncationMode(.middle)
                .textSelection(.enabled)
              HStack(spacing: 8) {
                Button {
                  onOpenSource(source)
                } label: {
                  Label("浏览器打开", systemImage: "safari")
                }
                .controlSize(.small)

                Button {
                  onCopySource(source)
                } label: {
                  Label("复制链接", systemImage: "doc.on.doc")
                }
                .controlSize(.small)
              }
            }
          }
        }
        .padding(14)
      }

      Divider()

      // Footer actions
      VStack(spacing: 8) {
        HStack(spacing: 8) {
          Button(action: onOpen) {
            Label("打开", systemImage: "arrow.up.forward.app")
              .frame(maxWidth: .infinity)
          }
          .buttonStyle(.borderedProminent)
          .controlSize(.small)

          Button(action: onReveal) {
            Label("访达", systemImage: "folder")
              .frame(maxWidth: .infinity)
          }
          .buttonStyle(.bordered)
          .controlSize(.small)
        }

        HStack(spacing: 8) {
          Button(action: onRename) {
            Label("重命名", systemImage: "pencil")
              .frame(maxWidth: .infinity)
          }
          .buttonStyle(.bordered)
          .controlSize(.small)

          Button(role: .destructive, action: onDelete) {
            Label("废纸篓", systemImage: "trash")
              .frame(maxWidth: .infinity)
          }
          .buttonStyle(.bordered)
          .controlSize(.small)
        }
      }
      .padding(12)
      .background(.bar)
    }
    .frame(width: 320)
    .background(Color(nsColor: .windowBackgroundColor))
  }

  private func symbolForFile(_ url: URL) -> String {
    switch url.pathExtension.lowercased() {
    case "mp4", "mov", "mkv", "webm", "m4v": return "film"
    case "mp3", "m4a", "wav", "flac", "aac", "ogg": return "waveform"
    case "jpg", "jpeg", "png", "webp", "gif", "heic", "avif": return "photo"
    case "md", "markdown", "txt": return "doc.text"
    case "html", "htm": return "globe"
    default: return "doc"
    }
  }

  private func fileSizeString(_ url: URL) -> String? {
    guard let attrs = try? FileManager.default.attributesOfItem(atPath: url.path),
      let size = attrs[.size] as? NSNumber,
      size.int64Value > 0
    else { return nil }
    return ByteCountFormatter.string(fromByteCount: size.int64Value, countStyle: .file)
  }
}
