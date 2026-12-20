# Fetchy for macOS

## Install or update

1. Download `Fetchy-<version>-arm64.dmg` from the **[Fetchy Download Page](https://0xfango.github.io/fetchy/)** or [GitHub Releases](https://github.com/0xFANGO/fetchy/releases/latest) (macOS 14+ on Apple Silicon).
2. Quit Fetchy if it is running, open the `.dmg`, and drag `Fetchy.app` into **Applications**. Release builds bundle the required runtime binaries (`node`, `yt-dlp`, `ffmpeg`, `ffprobe`), and **Settings → Environment Check** can install or repair them in one click — no Homebrew or terminal setup is needed. Your local library and site sessions live outside the app bundle and persist across updates.
3. **First launch:** Fetchy is open source and ad-hoc signed without Apple notarization. On first launch, right-click `Fetchy.app` in **Applications** and choose **Open**, or open **System Settings → Privacy & Security** and click **Open Anyway** ([Apple support guide](https://support.apple.com/en-us/102445)). Release SHA-256 digests are published in `SHA256SUMS.txt` on GitHub Releases.

### One-click CLI and browser extension setup

Open **Settings (`⌘,`)** inside Fetchy:

- **Install `fetchy` CLI (`安装 fetchy 命令行工具`)**: Links `~/.local/bin/fetchy` to the bundled CLI so `fetchy` works directly in Terminal.
- **Connect Chrome / Ego Lite Extension (`连接 Chrome 扩展` / `连接 Ego Lite 扩展` / `一键全部连接`)**: Registers the local native messaging host for Chrome or Ego Lite in one click without running terminal scripts. See [Extension installation](extension-install.md) for loading the unpacked extension folder at `chrome://extensions/`.
- **Environment Check (`环境检查`)**: Displays active paths for `node`, `yt-dlp`, `ffmpeg`, and `ffprobe` and downloads SHA-256-verified binaries into `~/Library/Application Support/Fetchy/runtime/bin/` if any tool is missing.

## Unified workspace

Fetchy runs in a single macOS window with three workspaces in the toolbar — **Downloads (`下载`)**, **Browser (`浏览器`)**, and **Accounts (`账号`)** — alongside an active-task indicator and **Settings (`⌘,`)**.

### Downloads & Library

- **Paste, drop, or clipboard detection**: Paste a link or share text and press Return, drag a URL onto the window, or save in one click when Smart Clipboard detects a copied link.
- **Concurrent queue & recovery**: Runs up to 3 concurrent downloads with live progress. Interrupted transfers can be resumed, and failed or partial items group clear recovery actions (**重试**, **去登录**, **打开原帖**, **离线页**).
- **Cover grid, list & search**: Switch between a cover grid and a sortable table; filter by media type, platform, folder, or full-text search across titles, authors, and archived text.
- **Quick Look & drag-and-drop**: Press **Space** on any item for macOS Quick Look, or drag files directly into Finder, Final Cut Pro, CapCut, or chat apps. Deleting an entry moves its offline page and unreferenced media files to Trash while preserving content-hash files shared by other items.

### Built-in Browser

- **Persistent WebKit session**: Shares one persistent WebKit cookie store across tabs and capture views with a native Safari user agent, plus a 9-platform quick-jump bar (Xiaohongshu, Bilibili, Douyin, X, YouTube, Zhihu, Instagram, Threads, TikTok). Opening `xiaohongshu.com` keeps sign-in on the domestic site rather than auto-redirecting to `rednote.com` (with an opt-in button if you choose to visit `rednote.com`).
- **Capture Panel**: A collapsible right-hand panel saves the open post, original images, played media streams, or checked entries from a collection.

### Accounts

Groups sites into **Signed in (`已登录`)** and **Signed out / Connectable (`未登录 / 可连接`)** (with an **Expired (`已过期`)** badge when cookies need refresh), and supports adding custom site URLs. Sign in once in the built-in browser; the desktop app, browser extension, and CLI (`fetchy login <site>`, `fetchy accounts`, `fetchy logout <site>`) reuse host-scoped cookies per request and never export cookies to unrelated domains.

### Menu Bar & `fetchy://` URLs

- **Menu Bar companion**: Optional menu bar icon for monitoring active transfers, saving a copied URL, or reopening the main window.
- **`fetchy://` URL scheme**:
  - `fetchy://open` — bring Fetchy to the front.
  - `fetchy://save?url=<encoded-url>` — queue a URL for download.

## Build from source

For Intel Macs (`x86_64`) or local development on macOS 14+ with Xcode Command Line Tools, Node.js 26 LTS (compatible with 22.13+), Python 3.10+, and FFmpeg installed:

```sh
npm install
npm run deps:install
npm run desktop:build
open dist/Fetchy.app
```

Run `npm run desktop:dmg` to package a local `.dmg` (add `-- --bundle-runtime` to `desktop:build` when bundling standalone runtime binaries).

To run the opt-in WebKit session integration test (quit `Fetchy.app` first):

```sh
npm run desktop:build
FETCHY_TEST_WEBKIT=1 node --test test/desktop-session.test.mjs
```
