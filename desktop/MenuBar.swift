import AppKit
import Combine
import SwiftUI

@MainActor final class MenuBarController: NSObject, NSPopoverDelegate {
  private weak var appState: AppState?
  private var onOpenMainWindow: (() -> Void)?
  private var statusItem: NSStatusItem?
  private let popover = NSPopover()
  private var cancellables: Set<AnyCancellable> = []
  private var popoverModel: MenuBarPopoverModel?

  func attach(appState: AppState, onOpenMainWindow: @escaping () -> Void) {
    self.appState = appState
    self.onOpenMainWindow = onOpenMainWindow

    let model = MenuBarPopoverModel(appState: appState)
    self.popoverModel = model

    popover.behavior = .transient
    popover.animates = true
    popover.delegate = self
    popover.contentSize = NSSize(width: 348, height: 430)
    popover.contentViewController = NSHostingController(
      rootView: MenuBarPopoverView(
        app: appState,
        downloads: appState.downloads,
        model: model,
        onOpenMainWindow: { [weak self] in
          self?.popover.performClose(nil)
          self?.onOpenMainWindow?()
        },
        onOpenSettings: { [weak self] in
          self?.popover.performClose(nil)
          if let appState = self?.appState {
            SettingsWindowController.shared.open(app: appState, tab: .general)
          }
        },
        onClosePopover: { [weak self] in
          self?.popover.performClose(nil)
        }
      )
      .tint(fetchyAccent)
    )

    FetchyPrefs.shared.$menuBarEnabled
      .receive(on: DispatchQueue.main)
      .sink { [weak self] enabled in
        self?.setVisible(enabled)
      }
      .store(in: &cancellables)

    appState.downloads.$active
      .receive(on: DispatchQueue.main)
      .sink { [weak self] items in
        let running = items.filter { !$0.isInterrupted }.count
        self?.updateStatusButton(activeCount: running)
      }
      .store(in: &cancellables)
  }

  private func setVisible(_ visible: Bool) {
    if visible {
      if statusItem == nil {
        let item = NSStatusBar.system.statusItem(withLength: NSStatusItem.variableLength)
        if let button = item.button {
          button.target = self
          button.action = #selector(togglePopover(_:))
          button.sendAction(on: [.leftMouseUp, .rightMouseUp])
          button.toolTip = "Fetchy"
        }
        statusItem = item
        let count = appState?.downloads.active.filter { !$0.isInterrupted }.count ?? 0
        updateStatusButton(activeCount: count)
      }
    } else if let item = statusItem {
      popover.performClose(nil)
      NSStatusBar.system.removeStatusItem(item)
      statusItem = nil
    }
  }

  private func updateStatusButton(activeCount: Int) {
    guard let button = statusItem?.button else { return }
    let symbolName = activeCount > 0 ? "arrow.down.circle.fill" : "arrow.down.circle"
    if let img = NSImage(systemSymbolName: symbolName, accessibilityDescription: "Fetchy") {
      img.isTemplate = true
      button.image = img
      button.imagePosition = activeCount > 0 ? .imageLeading : .imageOnly
    }
    button.title = activeCount > 0 ? " \(activeCount)" : ""
  }

  @objc private func togglePopover(_ sender: AnyObject?) {
    guard let button = statusItem?.button else { return }
    if popover.isShown {
      popover.performClose(sender)
    } else {
      popoverModel?.refreshOnOpen()
      popover.show(relativeTo: button.bounds, of: button, preferredEdge: .minY)
      popover.contentViewController?.view.window?.makeKey()
    }
  }
}

@MainActor final class MenuBarPopoverModel: ObservableObject {
  private weak var appState: AppState?
  @Published var recent: [LibraryEntry] = []
  @Published var clipboardURLs: [String] = []
  @Published var submittingClipboard = false
  @Published var feedbackText = ""

  init(appState: AppState) {
    self.appState = appState
  }

  func refreshOnOpen() {
    feedbackText = ""
    let raw = NSPasteboard.general.string(forType: .string) ?? ""
    clipboardURLs = extractDownloadableURLs(from: raw)
    Task { [weak self] in
      guard let self, let appState = self.appState else { return }
      await appState.downloads.refresh()
      self.recent = await appState.downloads.recentCompleted(limit: 5)
    }
  }

  func pasteAndDownload() {
    guard let appState, !submittingClipboard else { return }
    let raw = NSPasteboard.general.string(forType: .string) ?? ""
    let urls = extractDownloadableURLs(from: raw)
    guard !urls.isEmpty else {
      feedbackText = "剪贴板里没有检测到可下载的链接。"
      return
    }
    submittingClipboard = true
    feedbackText = ""
    Task { [weak self] in
      defer { self?.submittingClipboard = false }
      var okCount = 0
      for url in urls.prefix(10) {
        if await appState.downloads.startUrlDownload(url) {
          okCount += 1
        }
      }
      if okCount > 0 {
        self?.feedbackText = okCount == 1 ? "已加入下载队列。" : "已将 \(okCount) 个链接加入队列。"
        self?.recent = await appState.downloads.recentCompleted(limit: 5)
      } else {
        self?.feedbackText = appState.downloads.notice.isEmpty ? "加入下载失败。" : appState.downloads.notice
      }
    }
  }
}

struct MenuBarPopoverView: View {
  @ObservedObject var app: AppState
  @ObservedObject var downloads: DownloadsModel
  @ObservedObject var model: MenuBarPopoverModel
  let onOpenMainWindow: () -> Void
  let onOpenSettings: () -> Void
  let onClosePopover: () -> Void

  private var activeCount: Int {
    downloads.active.filter { !$0.isInterrupted }.count
  }

  var body: some View {
    VStack(spacing: 0) {
      // Header
      HStack(spacing: 8) {
        Image(systemName: "arrow.down.circle.fill")
          .foregroundStyle(fetchyAccent)
          .font(.title3)
        Text("Fetchy").font(.headline)
        Text(activeCount > 0 ? "下载中 · \(activeCount)" : "就绪")
          .font(.caption2.weight(.semibold))
          .foregroundStyle(activeCount > 0 ? fetchyAccent : .secondary)
          .padding(.horizontal, 7).padding(.vertical, 2)
          .background(
            Capsule().fill(
              activeCount > 0 ? fetchyAccent.opacity(0.14) : Color.primary.opacity(0.06)))
        Spacer()
        Button("打开主窗口", action: onOpenMainWindow)
          .controlSize(.small)
      }
      .padding(.horizontal, 14).padding(.vertical, 11)
      .background(.bar)

      Divider()

      ScrollView {
        VStack(alignment: .leading, spacing: 12) {
          // Quick paste download card
          VStack(alignment: .leading, spacing: 6) {
            Button {
              model.pasteAndDownload()
            } label: {
              HStack(spacing: 8) {
                Image(systemName: "doc.on.clipboard")
                  .foregroundStyle(.white)
                VStack(alignment: .leading, spacing: 1) {
                  Text(
                    model.submittingClipboard
                      ? "正在加入下载…"
                      : (model.clipboardURLs.isEmpty
                        ? "粘贴剪贴板链接下载"
                        : (model.clipboardURLs.count == 1
                          ? "下载剪贴板里的\(detectPlatformLabel(for: model.clipboardURLs[0]) ?? "网页")链接"
                          : "批量下载剪贴板里的 \(model.clipboardURLs.count) 个链接"))
                  )
                  .font(.callout.weight(.semibold))
                  .foregroundStyle(.white)
                  .lineLimit(1)
                  if let first = model.clipboardURLs.first {
                    Text(first)
                      .font(.caption2)
                      .foregroundStyle(.white.opacity(0.82))
                      .lineLimit(1)
                      .truncationMode(.middle)
                  }
                }
                Spacer(minLength: 4)
                Image(systemName: "arrow.down.circle.fill")
                  .foregroundStyle(.white.opacity(0.9))
              }
              .padding(.horizontal, 12).padding(.vertical, 9)
              .frame(maxWidth: .infinity, alignment: .leading)
              .background(
                RoundedRectangle(cornerRadius: 9, style: .continuous)
                  .fill(fetchyAccent)
              )
            }
            .buttonStyle(.plain)
            .disabled(model.submittingClipboard)

            if !model.feedbackText.isEmpty {
              Text(model.feedbackText)
                .font(.caption)
                .foregroundStyle(.secondary)
                .padding(.horizontal, 2)
            }
          }

          // Active downloads
          VStack(alignment: .leading, spacing: 6) {
            HStack {
              Text("正在进行").font(.caption.weight(.semibold)).foregroundStyle(.secondary)
              Spacer()
              if !downloads.active.isEmpty {
                Text("\(downloads.active.count) 项")
                  .font(.caption2.monospacedDigit()).foregroundStyle(.secondary)
              }
            }

            if downloads.active.isEmpty {
              Text("暂无进行中任务")
                .font(.caption)
                .foregroundStyle(.tertiary)
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(.vertical, 6)
            } else {
              VStack(spacing: 6) {
                ForEach(downloads.active.prefix(4)) { item in
                  VStack(alignment: .leading, spacing: 4) {
                    HStack(spacing: 6) {
                      Text(item.title)
                        .font(.caption.weight(.medium))
                        .lineLimit(1)
                      Spacer(minLength: 4)
                      if let frac = item.fraction {
                        Text("\(Int((frac * 100).rounded()))%")
                          .font(.caption2.monospacedDigit())
                          .foregroundStyle(.secondary)
                      } else {
                        Text(item.stageText)
                          .font(.caption2)
                          .foregroundStyle(.secondary)
                      }
                    }
                    if let frac = item.fraction {
                      ProgressView(value: frac).progressViewStyle(.linear).tint(fetchyAccent)
                    } else if item.isRunning {
                      ProgressView().progressViewStyle(.linear).tint(fetchyAccent)
                    } else {
                      ProgressView(value: 0).progressViewStyle(.linear)
                    }
                  }
                  .padding(.horizontal, 10).padding(.vertical, 7)
                  .background(
                    RoundedRectangle(cornerRadius: 8, style: .continuous)
                      .fill(Color(nsColor: .controlBackgroundColor))
                  )
                }
                if downloads.active.count > 4 {
                  Button("在主窗口查看全部 \(downloads.active.count) 项…") {
                    app.pane = .downloads
                    onOpenMainWindow()
                  }
                  .buttonStyle(.link)
                  .font(.caption)
                }
              }
            }
          }

          Divider()

          // Recent completed
          VStack(alignment: .leading, spacing: 6) {
            Text("最近完成").font(.caption.weight(.semibold)).foregroundStyle(.secondary)

            if model.recent.isEmpty {
              Text("下载完成的内容会显示在这里")
                .font(.caption)
                .foregroundStyle(.tertiary)
                .padding(.vertical, 4)
            } else {
              VStack(spacing: 5) {
                ForEach(model.recent) { entry in
                  HStack(spacing: 8) {
                    Image(
                      systemName: entry.kind == "video"
                        ? "film"
                        : (entry.kind == "audio" ? "waveform" : "photo")
                    )
                    .font(.caption)
                    .foregroundStyle(fetchyAccent)
                    .frame(width: 20, height: 20)
                    .background(
                      RoundedRectangle(cornerRadius: 5, style: .continuous)
                        .fill(fetchyAccent.opacity(0.12)))

                    VStack(alignment: .leading, spacing: 1) {
                      Text(entry.title)
                        .font(.caption.weight(.medium))
                        .lineLimit(1)
                      Text(
                        [platformName(entry.platform), entry.relativeDateText]
                          .filter { !$0.isEmpty }.joined(separator: " · ")
                      )
                      .font(.caption2)
                      .foregroundStyle(.secondary)
                      .lineLimit(1)
                    }

                    Spacer(minLength: 4)

                    Button {
                      let urls = entry.revealTargets
                      if !urls.isEmpty {
                        NSWorkspace.shared.activateFileViewerSelecting(urls)
                        onClosePopover()
                      }
                    } label: {
                      Image(systemName: "folder")
                        .font(.caption)
                        .foregroundStyle(.secondary)
                    }
                    .buttonStyle(.plain)
                    .help("在访达中显示")
                  }
                  .padding(.horizontal, 8).padding(.vertical, 6)
                  .background(
                    RoundedRectangle(cornerRadius: 7, style: .continuous)
                      .fill(Color(nsColor: .controlBackgroundColor))
                  )
                  .contentShape(Rectangle())
                  .onTapGesture {
                    if let target = entry.openTarget {
                      NSWorkspace.shared.open(target)
                      onClosePopover()
                    }
                  }
                }
              }
            }
          }
        }
        .padding(14)
      }

      Divider()

      // Footer
      HStack(spacing: 10) {
        Button {
          downloads.openDownloadsFolder()
          onClosePopover()
        } label: {
          Label("下载文件夹", systemImage: "folder").font(.caption)
        }
        .buttonStyle(.plain)
        .foregroundStyle(.secondary)

        Spacer()

        Button(action: onOpenSettings) {
          Label("设置", systemImage: "gearshape").font(.caption)
        }
        .buttonStyle(.plain)
        .foregroundStyle(.secondary)

        Button {
          NSApp.terminate(nil)
        } label: {
          Text("退出").font(.caption)
        }
        .buttonStyle(.plain)
        .foregroundStyle(.secondary)
      }
      .padding(.horizontal, 14).padding(.vertical, 9)
      .background(.bar)
    }
    .frame(width: 348, height: 430)
  }
}
