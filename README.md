# Fetchy

[![License: AGPL-3.0](docs/assets/badges/license.svg)](LICENSE)
![Node 26 LTS (>=22.13)](docs/assets/badges/node.svg)
![Platform: macOS](docs/assets/badges/platform.svg)

Save videos, audio, posts, and collections to your Mac — with a native macOS app, browser side panel, CLI, and Node API.

**[Download for macOS](https://0xfango.github.io/fetchy/)** · [GitHub Releases](https://github.com/0xFANGO/fetchy/releases/latest) · [Supported Platforms (32)](docs/platforms.md) · [中文文档](README.zh-CN.md)

## Install on macOS

1. Download `Fetchy-<version>-arm64.dmg` from the **[Download Page](https://0xfango.github.io/fetchy/)** (macOS 14+ Apple Silicon) and drag `Fetchy.app` into **Applications**. Runtime binaries are bundled — no Homebrew, Node, or Python setup required.
2. On first launch (ad-hoc signed), right-click `Fetchy.app` in **Applications** and choose **Open**, or click **Open Anyway** in **System Settings → Privacy & Security**.
3. Optional: open **Settings (`⌘,`)** inside Fetchy to install the `fetchy` CLI or connect the Chrome / Ego Lite extension in one click.

Full workspace guide: [docs/desktop.md](docs/desktop.md).

## Demo

Quick walkthrough (Chinese audio):

https://github.com/user-attachments/assets/e5ebb617-7dd1-4369-b044-b7e8900cb662

## Highlights

- **Paste links or browse in-app.** Detects copied links and share text automatically, merges video and audio locally, and includes a built-in WebKit browser for archiving posts, original images, and collections offline.
- **Sign in once, reuse everywhere.** Sign in to Bilibili, Xiaohongshu, Douyin, X, or YouTube inside **Accounts** (or import local browser cookies); the app, extension, and CLI share host-scoped cookies automatically.
- **Built for macOS workflows.** Browse in a cover grid or sortable list, press `Space` for Quick Look, drag files straight into Final Cut Pro, CapCut, or Finder, and keep transfers running in the background from the menu bar. Every saved MP4 is checked with `ffprobe` and deduplicated by content hash.

## Command line

Click **Install `fetchy` CLI** in `Fetchy.app` **Settings (`⌘,`)** to add `fetchy` to `~/.local/bin/fetchy` (from a source checkout, use `node bin/fetchy.mjs`).

```sh
fetchy '<url or share text>'          # save to the local library
fetchy get -o ~/Movies '<url>'        # also save a copy to a folder
fetchy get --audio '<url>'            # save audio only
fetchy get -b chrome '<url>'          # borrow cookies from a local browser (or --no-cookies)
fetchy get -i links.txt               # batch from file (one URL per line, NDJSON output)
fetchy info '<url>'                   # inspect available formats
fetchy auth                           # view cookie source, site status & detected browsers
fetchy auth import all --from chrome  # import signed-in cookies from a local browser
fetchy login bilibili                 # sign in via Fetchy's built-in browser (also accounts, logout)
fetchy folders bilibili               # list saved folders
fetchy sync '<folder-url>'            # archive an entire collection
fetchy list                           # also: search <query>, retry [task-id], doctor
```

Interactive terminals show live progress and a summary; pipes and `--json` emit structured JSON. Legacy `resolve` and `download` subcommands (`--output`, `--max-height`, `--transport`, `--timeout-ms`, `--cookies-file`) remain supported (`fetchy help all`). Archive details: [docs/library.md](docs/library.md) · [docs/web-media.md](docs/web-media.md).

## Browser extension

1. Download `fetchy-extension-<version>.zip` from [GitHub Releases](https://github.com/0xFANGO/fetchy/releases/latest) and unzip it to a permanent folder.
2. Open `chrome://extensions/`, enable **Developer mode**, click **Load unpacked**, and select the unzipped folder.
3. In `Fetchy.app` **Settings (`⌘,`)**, click **Connect Chrome Extension** (`连接 Chrome 扩展`), **Connect Ego Lite Extension** (`连接 Ego Lite 扩展`), or **Connect All** (`一键全部连接`).

Click the toolbar icon on any supported page to open Fetchy's side panel. Save the open post (readable offline text + ordered original images + video), download video only (`~/Downloads/Fetchy` by default), or scan and batch-save a collection while scrolling. Transfers run in the local background daemon, so closing the side panel or browser never interrupts a download.

Details and validation logs: [docs/extension-install.md](docs/extension-install.md) · [docs/extension-library.md](docs/extension-library.md) · [docs/extension-validation.md](docs/extension-validation.md).

## Supported platforms

| Platform    | Input                                                | Notes                                                        |
| ----------- | ---------------------------------------------------- | ------------------------------------------------------------ |
| Bilibili    | `bilibili.com/video/BV…`, `av…`, `?p=`, `b23.tv`     | Native WBI/DASH Range downloader with `yt-dlp` fallback      |
| YouTube     | `youtube.com/watch`, `youtu.be`, Shorts              | Prefers H.264/AAC MP4; HLS fallback on transfer errors       |
| Xiaohongshu | Share link / share text, or open note in browser     | Full posts, original images, videos, and browser collections |
| Douyin      | `v.douyin.com` short links, `modal_id`, detail pages | In-page playback extraction or `yt-dlp` fallback             |
| X (Twitter) | `x.com/<handle>/status/<id>` (`twitter.com`)         | Video posts, text/image posts, and bookmark collections      |
| Instagram   | `instagram.com/reel/<shortcode>/`                    | Video Reels and saved collection fixtures                    |

Fetchy supports **32 platforms** in total, including TikTok, Threads, Zhihu, Weibo, Kuaishou, Facebook, Bluesky, Reddit, Pinterest, Twitch, Kick, Vimeo, Dailymotion, Loom, TED, PeerTube, Internet Archive, Streamable, Rumble, VK, Imgur, Tumblr, SoundCloud, Bandcamp, Mixcloud, and Odysee, plus generic web pages with direct media or readable articles. See [docs/platforms.md](docs/platforms.md) for per-site validation status.

## Node API

```js
import {resolveVideo, downloadVideo} from './src/index.mjs';

const info = await resolveVideo('https://www.bilibili.com/video/BV19Pnb6REhD/');
const saved = await downloadVideo('https://www.bilibili.com/video/BV19Pnb6REhD/', {
	outputDir: './downloads',
	maxHeight: 1080,
	onProgress: ({stage}) => console.log(stage),
});
console.log(info.title, saved.filepath, saved.validation);
```

- `resolveVideo(url, options)` returns `{platform, id, title, thumbnailUrl, durationSeconds, formats}` without exposing signed media URLs.
- `downloadVideo(url, options)` accepts `outputDir`, `engine` (`'auto'`, `'bilibili-native'`, `'yt-dlp'`, `'browser'`), `maxHeight`, `transport`, `timeoutMs`, `signal` (`AbortSignal`), `onProgress`, `cookiesFile`, `pageMedia`, and tool paths (`ytDlpPath`, `ffmpegLocation`, `ffprobePath`). Audio-only downloads use `fetchy get --audio` / `src/audio.mjs`.
- Errors throw `EngineError` with a stable `code` (`invalid_url`, `unsupported_platform`, `network_error`, `auth_required`, `session_required`, `login_expired`, `verification_required`, `premium_required`, `unavailable`, `wrong_video`, `busy`, `drm`, `no_formats`, `dependency_missing`, `timeout`, `cancelled`).

## Build from source & development

The CLI and Node core run on macOS, Linux, and Windows; `Fetchy.app` and the extension native-host installer target macOS 14+. Building or running from a source checkout requires **Node.js 26 LTS** (compatible with 22.13+), **Python 3.10+**, and **FFmpeg + ffprobe**:

```sh
git clone https://github.com/0xFANGO/fetchy.git
cd fetchy
npm install
npm run deps:install      # installs pinned yt-dlp from requirements.txt into .venv
npm run doctor            # verifies local runtime tools

npm run desktop:build     # builds dist/Fetchy.app (macOS 14+)
npm run extension:build   # builds dist/extension
npm test                  # offline contract & integration suite
npm run check             # oxfmt --check && oxlint
```

See [CONTRIBUTING.md](CONTRIBUTING.md) for architecture boundaries, commit format, and release steps.

## License

[AGPL-3.0-only](LICENSE). For personal use on content you have the right to keep; respect platform terms and creator rights. Platform names and logos belong to their respective owners ([Simple Icons](https://simpleicons.org), CC0).
