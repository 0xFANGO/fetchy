# Changelog

Notable changes for users, following [Keep a Changelog](https://keepachangelog.com/en/1.1.0/).

## [Unreleased]

## [0.8.1] - 2026-12-22

### Changed

- Restored the Sunny Glass Deck macOS application icon and brand assets.
- Switched the desktop accent color from terracotta red to the native macOS system accent color (`Color.accentColor`) and subdued repeated platform labels, filter pills, and sidebar highlights to neutral macOS surfaces.

## [0.8.0] - 2026-12-22

### Added

- Added real-disk download subfolders inside your download folder: create, rename, and delete subfolders (move files back to the root or send to Trash), organize items by dragging onto sidebar folders or via the right-click **Move to…** menu, and download directly into the active subfolder from Downloads or the built-in browser.
- Added a two-option download folder change flow in Settings to either apply the new folder to future downloads only or migrate existing files and subfolders together (with nested-folder and active-download safety checks).
- Added keyboard navigation and shortcuts across Downloads and Collections (`↑↓←→`, `Shift+Arrow`, `Space` Quick Look, `Esc`, `⌘⌫`, `Return`, `⌘↓`, `⌘I`, `⌘F`, `⌘,`, `⌘V`, `⌘N`, `⇧⌘N`, `⌘O`, `⌘/`).

### Changed

- Redesigned the macOS app around a unified collapsible sidebar (`NavigationSplitView`) with Downloads, Collections, and Browser, moving Accounts into a resizable native Settings window (`⌘,`) with a quick status entry in the sidebar footer.
- Updated visual styling with adaptive Light/Dark surfaces, borderless media cards without hover button clutter, a multi-select floating action bar shown only when two or more items are selected, on-demand Collections inspector opening, KubaiIcons icon sets, and a redesigned macOS app icon.

### Fixed

- Fixed bottom toast banners overlapping the floating selection bar and removed duplicate sync buttons and disabled placeholder controls from Collections.

## [0.7.0] - 2026-12-22

### Added

- Added structured collection transcript persistence (`item_transcripts` SQLite table) with `fetchy collections transcript <key>` CLI read/write/delete commands and transcript inclusion on `getCollectionItem`.
- Added sanitized portable collection snapshot export (`fetchy collections export --include-works --include-transcripts --out <file>`), outputting deterministic schema v1 JSON with local paths, `file://` URIs, cookies, and signed URL query tokens stripped.
- Added opt-in write and download flags for `fetchy mcp` (`--allow-write` exposing `update_collection_notes` and `save_item_transcript`; `--allow-download` exposing `archive_item` with `audioOnly`), plus read-only `get_item_transcript`, while keeping default `fetchy mcp` strictly read-only.
- Added `--mode <incremental|backfill>` support to `fetchy collections sync bilibili`.
- Added opt-in platform soft subtitle extraction (`fetchy get --subtitles` and `--subtitle-langs`) with `.vtt` and `.srt` archive attachment support that keeps primary media filenames and selection intact.
- Added YouTube playlist collection sync (`fetchy collections sync youtube --playlist <url>`) for idempotent cross-platform indexing alongside Bilibili, Xiaohongshu, and X.

## [0.6.0] - 2026-12-21

### Added

- Added a native macOS **Collections** workspace with a three-column layout (platform folder tree with health dots, inspiration stream with search, type filters, grid/list toggle, pure-text cards, `Space` Quick Look, and an on-demand detail inspector with live-saved personal notes, tags, and on-demand original downloads).
- Added a decoupled SQLite collections index and low-risk incremental sync engine for Bilibili, Xiaohongshu, and X (breadth-first folder sync, first-screen anchor zero-scroll stop, human-paced pagination with hard page caps, manual historical backfill cursors, passive WebKit JSON interception with DOM fallback, and instant zero-retry circuit breaking on 403/429/auth/captcha/empty anomalies).
- Added a zero-dependency Node 26 stdio read-only MCP server (`fetchy mcp`), `fetchy collections` CLI subcommands, an open-standard Agent Skill (`skills/fetchy/SKILL.md`), and Claude Code plugin/marketplace manifests (`.claude-plugin/`).

### Changed

- Upgraded the bundled macOS runtime, in-app RuntimeManager installer, CI primary matrix, and documentation to Node.js 26 LTS (`v26.15.1`) while preserving `>=22.13.0` compatibility.

### Fixed

- Added full support for saving X Articles (including semantic 2026 article DOM without `data-testid` and standalone article routes, Markdown body and original images, and CLI/library fallback for non-video posts) and detecting unplayed X video posts while excluding quoted-tweet videos.
- Fixed default `FETCHY_DATA_DIR` WebKit store isolation so the background daemon shares the desktop app's signed-in cookies across platforms.
- Fixed intermittent silent Xiaohongshu video downloads by ranking audio-bearing muxed streams first, verifying audio tracks (`channels > 0`) with `ffprobe`, falling back to the next candidate stream automatically, and surfacing explicit missing-audio warnings when no candidate carries audio.
- Fixed YouTube `/feed/playlists` title and item-count extraction (filtering out action link labels) and upgraded the macOS browser sidebar folder picker to card rows matching the collection item list.

## [0.5.0] - 2026-12-11

### Added

- Added a native Bilibili API/WBI/DASH chunked Range downloader (`bilibili-native`) with CDN mirror failover so public and signed-in Bilibili downloads succeed without HTML WAF blocks or HTTP 567 rejections.
- Bundled SHA-256-verified Apple Silicon runtime binaries (`node`, `yt-dlp`, `ffmpeg`, `ffprobe`) inside release macOS `.dmg` builds so dragging `Fetchy.app` into Applications works with no Homebrew or terminal prerequisites.
- Added in-app `RuntimeManager` one-click runtime bootstrapping, CLI wrapper installation (`~/.local/bin/fetchy`), and Chrome / Ego Lite native messaging registration directly in macOS Settings (`⌘,`).

### Changed

- Redesigned the bilingual GitHub Pages download site with real macOS screenshots, concise explanations, collapsed Gatekeeper guidance, and a flat 32-platform list; updated `README` and macOS install docs to match.
- Enabled chunked Range transfers (`--http-chunk-size 10M`) and HTTP 567 retries for Bilibili in `yt-dlp`, added automatic idle daemon version/path upgrades, and sped up dependency probes with persistent caching and concurrent UI checks.

### Fixed

- Kept Xiaohongshu interactive sign-in on `xiaohongshu.com/login` with unsolicited `rednote.com` redirect interception, loop guards, and an opt-in override button instead of forced redirects.
- Fixed the macOS `DaemonBootstrapper` actor concurrency livelock that could hang initial download list loading and environment checks.
- Fixed CLI error masking across `bin/get.mjs`, zsh `\&` query string unescaping, leading-flag subcommand dispatch, `--help` coverage across all subcommands, odd-dimension FFmpeg transcoding, and `fetchy doctor` bundled runtime checks.

### Security

- Pinned locally vetted DNS IPs when routing non-allowlisted HTTP/HTTPS hosts through proxies while preserving `Host` headers and TLS SNI, enforced RFC 6265 cookie path boundaries and expiration checks, and verified SHA-256 digests on both bundled and downloaded runtime binaries.

## [0.4.0] - 2026-12-10

### Added

- Save public videos and audio from 32 supported social and media sites. The platform table records file-level checks and access requirements.
- Inspect links with `info`, save with `get`, and process a file or stdin with `batch`. The generic downloader accepts direct videos, declared media, finite HLS and static DASH.
- Distribute the Apple Silicon macOS app as a styled DMG installer alongside the macOS ZIP, matching Chrome extension ZIP, `SHA256SUMS.txt` checksums, and a bilingual download site on GitHub Pages.
- Archive text and ordered attachments from supported posts and collections. Search the offline library, keep original folder memberships, and resume, retry or export shared tasks.
- Open the extension in Chrome's side panel beside the current page to save a post, read a collection one screen at a time or to the end, and save the selected entries.
- Saving selected collection entries starts at once from the list and keeps going after the panel or browser closes. The local component downloads every file, with no combined size limit, and each entry records its result and reason and can be retried on its own.
- Native macOS app in one window with a cover-grid and list library, built-in browser with a sticky side panel, accounts manager, native Settings (`⌘,`), Quick Look (`Space`), Inspector (`⌘I`), Menu Bar companion, Dock progress badge, and completion notifications.
- Smart clipboard link detection, global `⌘V` batch paste, bidirectional drag-and-drop (drop links or lists to save, drag finished files out to Finder or editors), infinite-scroll library pagination, sorting, and `fetchy://` URL handling.
- Select works in the desktop library one by one, by range or all at once, and open them, show their files in Finder, rename them or move them to the Trash.
- The desktop sidebar counts works by type, platform and original folder. Save tasks split into in progress, with progress bars, and needs attention, where failed and partial entries are grouped by reason with the next step and a retry for the group.
- Sign in once in the desktop app; the CLI, the extension's saves and the app pass that site's cookies to the downloader only for that site's downloads. New commands `login`, `logout`, `accounts`, `folders`, `sync`, `list`, `search` and `retry`; `get` accepts `-o` and `--audio`, and a bare link saves like `get`.

### Changed

- Redesigned the macOS app icon, DMG installer artwork, and matching Chrome extension icons with a multi-resolution Retina pipeline.
- Desktop app connects directly to the local daemon over its Unix socket with live state pushes instead of cold-spawning Node every second, and discovers Node 22.13+ across version managers (`nvm`, `fnm`, `volta`, `mise`, `asdf`, and Homebrew).
- The extension no longer opens tabs to read pages. Xiaohongshu and Douyin videos are read from the open video page; open a short link in the browser first.
- `fetchy --help` lists the new commands; `resolve`, `download`, `browse`, `batch` and `library …` keep working and are listed under `fetchy help all`.
- Downloads reuse yt-dlp's first extraction instead of reading the page twice, and the extension connects without waiting for the tool check.

### Fixed

- Fixed the 50-item desktop library limit, missing articles under the Posts filter, window size/position persistence, tab-switch state resets, read-only polling disk writes, idle daemon exits during URL downloads, and Homebrew Cellar `yt-dlp` cookie import lookup.
- Fetchy recognizes Xiaohongshu notes on `rednote.com` and keeps the same desktop account when the site redirects there after sign-in. Visiting the login page as a guest no longer counts as signing in.
- The desktop app's built-in browser identifies as Safari 18.5, shares a single persistent session store across sites (with host-scoped cookie export and single-site logout), opens real auxiliary windows for OAuth popups, disables unavailable embedded Passkey prompts so Google and X sign-in fall back cleanly, supports JS dialogs, file pickers, HTTP redirects, load-error banners, web downloads, Find in Page (`⌘F`), zoom, and imports cookies from Chrome, Safari, Edge, Firefox, or Brave.
- The built-in browser toolbar adds a Home button, address-bar clear button, keyword search, loading progress bar, copy-link and open-in-default-browser actions, a collapsible side panel with media-count badge, a persistent bookmarks bar for all 9 supported platforms, standard macOS shortcuts, close-window protection during active downloads, and bare-domain link detection in the Downloads bar.
- Media downloads work behind fake-IP proxies that resolve names into 198.18.0.0/15.

## [0.3.1] - 2026-11-02

### Fixed

- Automatically refresh the page media and retry once when a Xiaohongshu or Douyin download fails file validation.
- Read Douyin media from an already open video page without opening an extra tab.

## [0.3.0] - 2026-10-26

### Added

- Change the download folder from the popup footer; the new folder is saved
  right away for the next download.
- `npm run deps:install` to install the pinned downloader into a project-local environment.

### Changed

- New extension icon and a cleaner, more compact popup layout.

### Fixed

- Reselecting a previously unsaved download folder now saves it correctly.
- Dependency checks now report tools that cannot run and consistently ignore unusable local executables.

## [0.2.0] - 2026-10-25

### Added

- Browser extension with download controls and background downloads.
- Prebuilt extension ZIPs and `npm run doctor` for dependency checks.

### Changed

- Renamed the project to Fetchy and changed the license to AGPL-3.0-only.
- Save videos directly in the selected folder, with title-based names and
  automatic numbering for duplicates.
- Read Xiaohongshu and Douyin media from the user's browser; the CLI uses yt-dlp.

### Removed

- CLI `--engine browser` and Node API `egoBrowserPath` / `browserSpaceId` options.
  Use the extension for browser-based downloads; Ego Browser is no longer required.

### Fixed

- Xiaohongshu and Douyin short-link downloads.
- Saving to disks without hard-link support; reject non-MP4 files before saving.
- Background startup after stale locks or simultaneous connection attempts.

## 0.1.0 - 2026-10-24

### Added

- CLI and Node API for single-video downloads from YouTube, Bilibili,
  Xiaohongshu and Douyin, with MP4 validation.

[Unreleased]: https://github.com/0xFANGO/fetchy/compare/v0.8.1...main
[0.8.1]: https://github.com/0xFANGO/fetchy/releases/tag/v0.8.1
[0.8.0]: https://github.com/0xFANGO/fetchy/releases/tag/v0.8.0
[0.7.0]: https://github.com/0xFANGO/fetchy/releases/tag/v0.7.0
[0.6.0]: https://github.com/0xFANGO/fetchy/releases/tag/v0.6.0
[0.5.0]: https://github.com/0xFANGO/fetchy/releases/tag/v0.5.0
[0.4.0]: https://github.com/0xFANGO/fetchy/releases/tag/v0.4.0
[0.3.1]: https://github.com/0xFANGO/fetchy/releases/tag/v0.3.1
[0.3.0]: https://github.com/0xFANGO/fetchy/releases/tag/v0.3.0
[0.2.0]: https://github.com/0xFANGO/fetchy/releases/tag/v0.2.0
