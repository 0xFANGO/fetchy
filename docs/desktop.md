# Fetchy for macOS

## Install or update

For an Apple Silicon Mac running macOS 14 or later, download `Fetchy-<version>-arm64.dmg` (or `fetchy-macos-arm64-<version>.zip`) from the [Fetchy Download Site](https://0xfango.github.io/fetchy/) or [GitHub Releases](https://github.com/0xFANGO/fetchy/releases/latest).

Install the local runtime tools if you do not already have them (Node.js 22.13+, Python 3.10+, yt-dlp, and FFmpeg with ffprobe). With Homebrew:

```sh
brew install node python yt-dlp ffmpeg
```

Quit Fetchy if it is running, open the `.dmg`, and drag `Fetchy.app` into **Applications** (or unzip the `.zip` archive and move `Fetchy.app` to **Applications**). Your library and site sessions live outside the app bundle, so updating preserves your data.

### Verify checksum and first launch (macOS Gatekeeper)

Every release includes `SHA256SUMS.txt` and inline SHA-256 checksums in the release notes. You can verify the disk image before opening it:

```sh
shasum -a 256 Fetchy-<version>-arm64.dmg
```

Fetchy is currently **ad-hoc signed** and not Apple-notarized. On first launch, macOS Gatekeeper may warn that the developer cannot be verified. You can open it either way:

1. Try opening `Fetchy.app` once, then open **System Settings → Privacy & Security**, scroll to Security, and click **Open Anyway**.
2. Or clear the quarantine attribute from Terminal after verifying the SHA-256 checksum:

```sh
xattr -dr com.apple.quarantine /Applications/Fetchy.app
```

See also [Apple's guide to opening downloaded apps](https://support.apple.com/en-us/102445). On Intel Macs (`x86_64`), build from source using the steps below.

If you also use the browser extension, update it from the same release and register the native host in the installed app. [Extension installation and updates](extension-install.md)

## Build from source

Build the app on macOS 14 or later with the Xcode command-line tools installed. Set up Node, the pinned yt-dlp, FFmpeg and ffprobe using the [project instructions](../README.md).

```sh
npm run deps:install
npm run desktop:build
open dist/Fetchy.app
```

To package a distributable `.dmg` locally, run `npm run desktop:dmg` after building.

You can double-click **Fetchy.app** in Finder, or copy it to Applications. The app bundles the JavaScript core and records the local Node and media-tool installation paths at build time (portable release builds resolve tools from standard PATH locations at launch). Rebuild after moving those tools or updating the source. The browser extension and its native-host registration are optional for the desktop app.

## Unified workspace

Fetchy is a single macOS window with a unified toolbar switcher at the top: **Downloads** (**下载**), **Browser** (**浏览器**), and **Accounts** (**账号**), plus a live active-task badge and **Settings** (`⌘,`).

### Downloads & Library

The Downloads workspace combines active transfers, recovery items, and your local library:

- **Paste, drop, or detect links**: Paste a URL or share text into the input bar and press Return, drag a link onto the window, or act on the **Smart Clipboard** bar when Fetchy spots a supported link you copied.
- **Active queue & concurrent saves**: Running, queued, and interrupted tasks appear with live progress and up to 3 concurrent downloads. Interrupted tasks offer **继续** to resume.
- **Needs attention (`需要处理`)**: Failed and partial entries are grouped by task and reason, explaining what failed and the next step (signing in, passing verification in the browser, or retrying). Groups offer **重试这 n 条**, sign-in errors offer **去登录**, and individual items offer **打开原帖**, **离线页** (for partial saves), and **重试**.
- **Cover grid & list view**: Switch between a visual cover grid and a sortable list with type, source, author, and folder columns. Filter by media type, platform, folder, or full-text search across titles, authors, and saved text.
- **Quick Look & Drag-and-Drop**: Select any saved work and press **Space** to preview video, images, or offline pages with macOS Quick Look. Drag saved items straight from Fetchy into Finder, video editors, or chat apps.
- **Selection actions**: Click to select, `⌘`-click to toggle, `Shift`-click for a range, and `⌘A` to select all visible items. Double-click opens the saved file or offline page. Context menu and action bar provide **打开**, **在访达中显示**, **重命名** (persisted across re-saves; empty restores the source title), and **删除** (moves offline pages and unreferenced media files to Trash while keeping deduplicated content-hash files used by other works).
- **Manifest import**: **更多** opens the library folder in Finder and imports a Fetchy JSON collection manifest with item-by-item preview and checkboxes.

### Built-in Browser

The built-in WebKit browser sits inside the main window with an address bar, back/forward/reload controls, sign-in status indicator, and a 9-platform quick-jump favorites strip (Xiaohongshu, Bilibili, Douyin, X, YouTube, Zhihu, Instagram, Threads, TikTok).

- **Safari-compatible user agent**: Web views identify as the Safari version installed on your Mac so sites such as Bilibili serve full playback instead of an outdated-browser screen.
- **Shared WebKit data store**: Browser tabs and capture views share one persistent WebKit website data store (`sharedBrowserStore`). That lets multi-domain OAuth flows, regional redirects (such as Xiaohongshu redirecting to `rednote.com`), and SSO logins finish cleanly without losing cookies across domains. Popups (`target=_blank`) stay inside the current view.
- **Collapsible Capture Panel**: Beside the page sits the same capture column as the browser extension — save the open post, scan and select items from a collection/feed, or sniff media played in the page, with a sticky **Save Selected** action bar.

### Accounts

The Accounts view groups platforms by status (**已登录**, **已过期**, **未登录**). Clicking **登录** opens the site directly in the built-in browser; **退出登录** clears that site's cookies from the shared store. You can add custom sites by URL; if a site has no known session cookie name, any stored cookie marks it signed in. If a signed-in download is rejected, Fetchy marks the session expired.

Xiaohongshu assigns guest cookies before login and may redirect to `rednote.com`. Fetchy treats both domains as one account row and verifies whether the open page recognizes an authenticated user.

```sh
fetchy login bilibili     # opens the site in Fetchy's built-in browser
fetchy accounts           # shows the same account states as the app
fetchy logout bilibili
```

When a CLI or local daemon download needs site cookies, it requests only the cookies matching that target site's host list from Fetchy, writes them to a private temporary file for that single request, and deletes the file immediately afterward. Cookies for unrelated sites are never exported.

The article capture path uses the same page adapter as the extension to read a matching post and its ordered attachments. Missing media and truncated text remain marked as partial when archived.

### Settings, Menu Bar & `fetchy://` URLs

- **Settings (`⌘,`)**: Configure the default download folder, concurrent download limit, Smart Clipboard detection, Menu Bar companion behavior, and check detected paths for Node, yt-dlp, FFmpeg, and ffprobe.
- **Menu Bar companion**: Keep a lightweight Fetchy icon in the macOS menu bar to monitor active downloads, save a copied link in one click, or reopen the main window.
- **`fetchy://` URL scheme**: Trigger Fetchy from Raycast, Alfred, Shortcuts, or browser bookmarklets:
  - `fetchy://open` — bring Fetchy to the front.
  - `fetchy://save?url=<encoded-url>` — queue a URL for download in Fetchy.

## Reproduce the session check

```sh
npm run desktop:build
FETCHY_TEST_WEBKIT=1 node --test test/desktop-session.test.mjs
```

Quit Fetchy before running it. This opt-in macOS test starts a temporary HTTP site with an expiring HttpOnly session. Each CLI invocation runs in a fresh process. The test runs `browse`, quits the Fetchy window, then runs `get <watch URL>` and verifies the archived 160 × 90 video and audio stream. It also saves a protected article with an inline image, detects a truncated version, checks the login prompt after expiry, signs in again and saves a blob-backed player with `get`. A final `logout` clears the site session. The test uses its own library and download directories.

## Desktop acceptance on macOS

- The desktop saved [USGS Volcanoes’ Mauna Loa clip](https://x.com/USGSVolcanoes/status/1600252502217211904) into the directory chosen in the native folder picker. The file contained 2,950,225 bytes of H.264 video and AAC audio at 1280 × 720, with a duration of 9.97 seconds. Clicking **打开文件** showed the saved clip playing in Fetchy's own window.
- A real Chrome toolbar session archived a three-image fixture and a separate text-only post through the native host. The desktop tasks view and fresh CLI `library task` calls showed the same two task IDs and counts as the extension. Each reported one addition, with zero skipped, partial or failed entries. The desktop library showed both titles and their offline open actions.
- In a fresh signed-out WebKit profile, `get` followed a [public Threads permalink on the older domain](https://www.threads.net/@striking_biking/post/DRgr4zOgdp7) and wrote an offline page for the matching post. WebKit exposed a caption excerpt and no attachments, so the task reported a partial save. The [Chrome checks](platform-validation.md#current-page-capture) record what the same post exposed there.
- The signed-in flow above was verified against the controlled site. Platform-specific authenticated checks require an authorized account and an accessible example.
