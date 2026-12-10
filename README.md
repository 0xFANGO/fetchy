# Fetchy

[![License: AGPL-3.0](docs/assets/badges/license.svg)](LICENSE)
![Node >= 22](docs/assets/badges/node.svg)
![Platform: macOS](docs/assets/badges/platform.svg)

Save videos, audio and readable posts to a local library from the CLI, browser extension or macOS app.

**[Download Site (macOS DMG & Extension)](https://0xfango.github.io/fetchy/)** · [GitHub Releases](https://github.com/0xFANGO/fetchy/releases/latest) · [中文文档](README.zh-CN.md)

## Demo

A quick walkthrough (Chinese audio).

https://github.com/user-attachments/assets/e5ebb617-7dd1-4369-b044-b7e8900cb662

## Features

- **Start from a page or a link.** Click the toolbar icon and Fetchy opens beside the page you are reading, or paste a link. On sites that support short links, you can also paste share text containing a single link.
- **Downloads run locally.** The extension sends downloads to a native host on your machine. Fetchy works without a Fetchy account.
- **Validated MP4 files.** ffprobe checks every output. The yt-dlp engine produces H.264 / yuv420p video with AAC when audio is present. The browser engine retains the source codec, including HEVC. Files use the video title and never overwrite existing files.
- **Keeps going.** Close the side panel or the browser and saving continues; each entry of a batch records its own result and can be retried.
- **Same core everywhere.** The extension, the CLI and the Node API share one `resolveVideo` / `downloadVideo` contract with stable error codes.

## Supported platforms

| Platform    | Accepted input                                                            | Engine              | Notes                                                                              |
| ----------- | ------------------------------------------------------------------------- | ------------------- | ---------------------------------------------------------------------------------- |
| YouTube     | `youtube.com/watch`, `youtu.be`, Shorts                                   | yt-dlp              | Prefers native H.264/AAC, falls back to HLS on network errors                      |
| Bilibili    | `bilibili.com/video/BV…`, `av…`, multi-part `?p=`                         | yt-dlp              | DASH video and audio merged into MP4                                               |
| Xiaohongshu | Full share link with `xsec_token`, or share text containing one link      | In-page (extension) | Media is read from the note page in your own browser; the CLI falls back to yt-dlp |
| Douyin      | `v.douyin.com` short links, `modal_id` links, detail pages                | In-page (extension) | Short links are expanded first; the CLI falls back to yt-dlp                       |
| X (Twitter) | `x.com/<handle>/status/<post-id>`, `twitter.com`, or `/i/web/status/<id>` | yt-dlp              | Public posts with one extractable video                                            |
| Instagram   | `instagram.com/reel/<shortcode>/`                                         | yt-dlp              | Public Reels, including profile and `/reels/<shortcode>/` links                    |

The registry also includes single-link adapters for Facebook, TikTok, Bluesky, Reddit, Pinterest, Weibo, video hosts and audio services. Each site has separate evidence for media files, posts and collection history. [Full platform table](docs/platforms.md)

## Desktop and local library

Download the macOS Apple Silicon `.dmg` from the [Download Site](https://0xfango.github.io/fetchy/) or build a double-clickable `Fetchy.app` from source with `npm run desktop:build` on macOS 14 or later. It is a single unified window with **Downloads & Library** (cover grid/list, Smart Clipboard detection, Quick Look with `Space`, drag-and-drop to Finder or editors, rename, Trash), a **Built-in Browser** (shared WebKit session store with the same collapsible capture panel as the extension), **Accounts**, **Settings** (`⌘,`), a Menu Bar companion, and `fetchy://` URL support. Sign in to a site once under Accounts; the extension, the CLI and the app then reuse host-scoped cookies for downloads. The library requires Node 22.13 or later. [Desktop setup](docs/desktop.md) · [Archive format and commands](docs/library.md)

```sh
fetchy '<URL or share text>'         # save to the library (same as fetchy get)
fetchy get '<URL>' -o ./downloads    # also copy the file to a folder; --audio for sound only
fetchy get '<URL>' -b chrome         # inherit cookies from a local browser (or --no-cookies)
fetchy get -i links.txt              # one link per line, one JSON result per line
fetchy info '<URL>'
fetchy auth                          # show default cookie source, site status & local browsers
fetchy auth import all --from chrome # import signed-in site cookies from a local browser
fetchy auth use chrome               # set default CLI cookie source (chrome, ego, arc, safari, desktop…)
fetchy login bilibili                # sign in inside the desktop app; also logout, accounts
fetchy folders bilibili              # list folders; fetchy sync <folder link> saves one
fetchy list                          # also search <keyword>, retry [task ID], doctor
```

From a source checkout, run `node bin/fetchy.mjs` in place of `fetchy`. `fetchy help all` lists the older `resolve`, `download`, `browse`, `batch` and `library …` commands, which keep working. Interactive terminals show a human-readable summary and live progress; pipes and `--json` output raw JSON with task ID and local path. Partial archives and failed downloads make its exit status nonzero. To save posts with your browser's own session, open the extension on the original post or collection. Archive pages preserve available text and ordered attachments, including a record of missing content. [Web media and validation](docs/web-media.md)

## Requirements

| Tool                    | Needed for                                       | macOS install          |
| ----------------------- | ------------------------------------------------ | ---------------------- |
| Node.js 22.13+          | all features                                     | `brew install node`    |
| FFmpeg + ffprobe        | merging, remuxing, validation                    | `brew install ffmpeg`  |
| Python 3.10+            | running the pinned yt-dlp version                | `brew install python`  |
| yt-dlp (pinned version) | all CLI downloads and yt-dlp extension downloads | `npm run deps:install` |

Run `npm run doctor` at any time to see what is found and what is missing.

`npm run deps:install` installs the yt-dlp version in `requirements.txt` into
the project's `.venv`. This is an external downloader used by the Node core;
`npm install` alone does not install it. The same command works on macOS,
Linux and Windows and can be rerun to apply dependency updates. To select a
Python interpreter, use `npm run deps:install -- --python /path/to/python3`.
Install Node, Python and FFmpeg separately using your system package manager.

The native host installer currently supports **macOS** only. The download core and CLI also run on Linux and Windows.

## Quick start

```sh
git clone https://github.com/0xFANGO/fetchy.git
cd fetchy
npm install
npm run deps:install
npm run doctor

# save a video into the local library and copy it to ./downloads
node bin/fetchy.mjs get 'https://www.bilibili.com/video/BV19Pnb6REhD/' -o ./downloads
```

Interactive terminals show live progress and a concise summary (add `--json` or pipe stdout for raw JSON with the absolute file path, task ID and validation details). After linking the binary (`npm link`), run `fetchy get ...` or `fetchy '<url>'` directly. `Ctrl+C` cancels cleanly and leaves no half-written file behind.

## Browser extension

Download the extension ZIP and register the matching local component. If the release includes a macOS ZIP, the app contains the installer. Older releases ship the installer in the source archive. [Latest release](https://github.com/0xFANGO/fetchy/releases/latest) · [Install or update](docs/extension-install.md)

To build the extension from source:

```sh
npm run extension:build                 # builds the current source into dist/extension
npm run native:install -- --browser chrome # registers the native host (--browser ego for Ego Lite)
```

1. Open `chrome://extensions/`, enable Developer mode, click **Load unpacked** and pick `dist/extension` (or the unzipped `extension` folder from the release).
2. Pin the extension to the toolbar.
3. Click the icon on any page. Fetchy opens in Chrome's side panel next to that page.

On a post, the panel shows its title, author, whether the text is complete and how many images and videos it has. **保存这篇帖子** saves all of it; **只下载视频** saves the video file alone. On a saved collection, **再读一屏** and **自动读到底** scroll or page your tab in front of you, and the list also grows while you scroll yourself. Tick entries and click **保存所选**. The native component takes the list at once and downloads every file itself, so closing the panel or the browser does not stop it.

Video-only downloads go to `~/Downloads/Fetchy` by default. Click the folder at the bottom of the panel to change it.

Fetchy never opens tabs to read pages. For Xiaohongshu and Douyin videos it reads the playback data from the open video page; for a short link, open the page first. Your logged-in session is used in place. Permissions requested: `activeTab`, `storage`, `nativeMessaging`, `scripting`, `sidePanel`, plus host access to `xiaohongshu.com`, `rednote.com`, `douyin.com` and `iesdouyin.com`. Reading some collection sites can prompt for access to that site. [Archive controls](docs/extension-library.md)

For results by browser and platform, see the [extension validation log](docs/extension-validation.md). For native host registration, sessions and troubleshooting, see the [installation guide](docs/extension-install.md).

## Legacy video commands

```sh
node bin/fetchy.mjs resolve  <url>   # inspect formats without downloading
node bin/fetchy.mjs download <url>   # download
```

| Option                  | Default       | Description                                                                                     |
| ----------------------- | ------------- | ----------------------------------------------------------------------------------------------- |
| `--output <dir>`        | `./downloads` | Target directory; completed videos are saved directly here, with numbered names on collision    |
| `--engine auto\|yt-dlp` | `auto`        | The CLI uses yt-dlp for every platform; the browser engine is only reachable from the extension |
| `--max-height <px>`     | unlimited     | Upper bound on the actual frame height (a 1080×1920 portrait video is 1920)                     |
| `--transport auto\|hls` | `auto`        | Force HLS on YouTube                                                                            |
| `--timeout-ms <ms>`     | 30 min        | Whole-task timeout                                                                              |
| `--cookies-file <file>` | none          | Netscape cookie file for the yt-dlp engine; a private temporary copy is used                    |

`npm run download -- <url>` and `npm run resolve -- <url>` are shortcuts for the same commands.

## Node API

```js
import {resolveVideo, downloadVideo} from './src/index.mjs';

const url = 'https://www.bilibili.com/video/BV19Pnb6REhD/';

const info = await resolveVideo(url);
console.log(info.title, info.durationSeconds, info.formats.length);

const result = await downloadVideo(url, {
	outputDir: './downloads',
	maxHeight: 1080,
	onProgress: ({stage}) => console.log(stage),
});
console.log(result.filepath, result.validation);
```

Options: `outputDir`, `engine`, `maxHeight`, `transport`, `timeoutMs`, `signal` (an `AbortSignal`), `onProgress`, `cookiesFile`, plus tool paths `ytDlpPath`, `ffmpegLocation`, `ffprobePath`. `pageMedia` carries the output of `extractPageMedia` from a Xiaohongshu or Douyin page and switches those platforms to the browser engine; the extension fills it in automatically.

`resolveVideo` returns displayable metadata (`platform`, `id`, `title`, `thumbnailUrl`, `durationSeconds`, `formats`) and never exposes signed media URLs.
`downloadVideo` re-resolves the link, downloads, validates and returns `{filepath, bytes, validation, conversion, …}`.
Failures throw an `EngineError` with a stable `code` such as `invalid_url`, `unsupported_platform`, `network_error`, `auth_required`, `verification_required`, `drm`, `no_formats`, `dependency_missing`, `timeout` or `cancelled`.

## How it works

```
extension/   Manifest V3 side panel + worker      ─┐
bin/         CLI                                   ├─▶ src/index.mjs ─▶ yt-dlp engine (yt-dlp + FFmpeg)
native/      Native Messaging host + daemon       ─┘                  └─▶ browser engine (media read from the page by the extension)
```

For Xiaohongshu and Douyin the service worker injects `src/page-extract.mjs` into the video page, which returns only the target video's title, cover and signed media URLs; the native host downloads from those URLs and validates the file. The side panel is only a view. A native host hands each task to a standalone daemon that owns the download, so closing the panel, rebuilding the service worker or dropping the port never cancels a transfer. A saved batch starts from the list; post pages are parsed by `src/library/post-pages.mjs`, whether the extension read them from your tab or the daemon read them with the desktop sign-in, and the daemon downloads every media file. Persisted task records contain no raw inputs, tokens or signed URLs.

## Development

```sh
npm test              # offline contract tests (FFmpeg required for the MP4 suite)
npm run check         # oxfmt --check + oxlint
npm run fmt           # format
```

See [CONTRIBUTING.md](CONTRIBUTING.md). Design notes, platform research and manual validation logs live in [docs/](docs/).

## License

[AGPL-3.0](LICENSE). You can use, modify and share Fetchy freely; if you distribute a modified version or run one as a service, you must publish your source under the same license.

This tool is for saving content you are allowed to keep, for personal use. Respect each platform's terms of service and the rights of content creators. The license covers the code only, not any downloaded content.

Platform names and logos are trademarks of their respective owners. Fetchy is not affiliated with or endorsed by them. Logos from [Simple Icons](https://simpleicons.org) (CC0).
