# Fetchy

[![License: AGPL-3.0](docs/assets/badges/license.svg)](LICENSE)
![Node 26 LTS (>=22.13)](docs/assets/badges/node.svg)
![Platform: macOS](docs/assets/badges/platform.svg)

把视频、音频和图文直接存到你的 Mac，支持原生 macOS 应用、浏览器扩展、CLI 与 Node API。

**[下载 macOS 版](https://0xfango.github.io/fetchy/?lang=zh)** · [GitHub Releases](https://github.com/0xFANGO/fetchy/releases/latest) · [支持平台（32 个）](docs/platforms.md) · [English](README.md)

## macOS 安装

1. 前往**[下载页](https://0xfango.github.io/fetchy/?lang=zh)**下载 `Fetchy-<版本>-arm64.dmg`（支持 macOS 14+ Apple Silicon），打开后将 `Fetchy.app` 拖入「应用程序」。安装包已内置运行所需组件，无需安装 Homebrew、Node 或 Python。
2. 首次打开时（开源 ad-hoc 本地签名），在「应用程序」中**右键点击 `Fetchy.app` 选择「打开」**，或前往「系统设置 → 隐私与安全性」点击「仍要打开」。
3. 可选：打开应用内「设置」（`⌘,`），一键安装 `fetchy` 命令行工具或一键连接 Chrome / Ego Lite 浏览器扩展。

桌面端完整说明见 [docs/desktop.md](docs/desktop.md)。

## 演示

https://github.com/user-attachments/assets/e5ebb617-7dd1-4369-b044-b7e8900cb662

## 核心能力

- **粘贴即下，或边看边存。** 自动识别剪贴板链接与分享文案，视频音画合流直存本地。内置 WebKit 浏览器可将整页图文、原图与收藏夹完整离线归档。
- **登录一次，全端共用。** 在「账号」或内置浏览器登录一次常用站点（或一键导入本机浏览器登录态），桌面端、扩展与命令行自动按域名安全复用。
- **原生 Mac 资料库体验。** 支持封面网格与列表浏览，按`空格`即可 Quick Look 预览，文件可直接拖进剪映、Final Cut Pro 或访达，并支持菜单栏常驻控制。所有 MP4 均经 `ffprobe` 校验并按内容哈希去重。

## 命令行

在 `Fetchy.app`「设置」（`⌘,`）中点击「安装 `fetchy` 命令行工具」即可在终端直接使用（源码目录下使用 `node bin/fetchy.mjs`）。

```sh
fetchy '<链接或分享文案>'             # 保存到本地资料库
fetchy get -o ~/Movies '<链接>'      # 同时另存一份到指定目录
fetchy get --audio '<链接>'          # 仅保存音频
fetchy get -b chrome '<链接>'        # 单次借用本机浏览器登录态（或 --no-cookies）
fetchy get -i links.txt              # 从文件批量读取（每行一条链接，输出 NDJSON）
fetchy info '<链接>'                 # 查看可用画质与格式
fetchy auth                          # 查看默认登录态来源、各站状态与检测到的浏览器
fetchy auth import all --from chrome # 从本机浏览器导入已登录站点 Cookie
fetchy login bilibili                # 在桌面端内置浏览器登录（另有 accounts、logout）
fetchy folders bilibili              # 列出账号收藏夹
fetchy sync '<收藏夹链接>'            # 离线同步整个收藏夹
fetchy list                          # 另有 search <关键词>、retry [任务ID]、doctor
```

交互终端显示实时进度与结果摘要，管道或 `--json` 输出结构化 JSON。旧版 `resolve` 与 `download` 命令（`--output`、`--max-height`、`--transport`、`--timeout-ms`、`--cookies-file`）继续保留（`fetchy help all`）。归档格式与命令说明见 [docs/library.md](docs/library.md) · [docs/web-media.md](docs/web-media.md)。

## 浏览器扩展

1. 从 [GitHub Releases](https://github.com/0xFANGO/fetchy/releases/latest) 下载 `fetchy-extension-<版本>.zip` 并解压到固定目录。
2. 打开 `chrome://extensions/`，开启「开发者模式」，点击「加载已解压的扩展程序」并选择解压后的文件夹。
3. 在 `Fetchy.app`「设置」（`⌘,`）中点击「连接 Chrome 扩展」、「连接 Ego Lite 扩展」或「一键全部连接」。

在任意支持页面点击工具栏图标即可打开右侧采集栏：可一键保存当前帖子（离线可读正文 + 原序原图 + 视频）、只下载视频（默认存入 `~/Downloads/Fetchy`），或在滚动浏览收藏夹时勾选批量归档。下载由本机后台进程独立执行，关掉右侧栏或浏览器不会中断传输。

详细说明与实测记录见 [docs/extension-install.md](docs/extension-install.md) · [docs/extension-library.md](docs/extension-library.md) · [docs/extension-validation.md](docs/extension-validation.md)。

## 支持的平台

| 平台         | 支持输入                                           | 说明                                            |
| ------------ | -------------------------------------------------- | ----------------------------------------------- |
| B站          | `bilibili.com/video/BV…`、`av…`、`?p=`、`b23.tv`   | 原生 WBI / DASH 分片并发下载，自动回退 `yt-dlp` |
| YouTube      | `youtube.com/watch`、`youtu.be`、Shorts            | 优先原生 H.264/AAC MP4，传输异常时自动尝试 HLS  |
| 小红书       | 分享链接 / 分享文案，或在浏览器内打开笔记页        | 完整保存视频、原序多图、正文及收藏夹            |
| 抖音         | `v.douyin.com` 短链、`modal_id` 链接、详情页       | 页面媒体直取，命令行自动回退 `yt-dlp`           |
| X（Twitter） | `x.com/<用户名>/status/<ID>`（兼容 `twitter.com`） | 视频帖、图文帖及书签收藏夹                      |
| Instagram    | `instagram.com/reel/<短码>/`                       | 公开 Reel 视频与收藏夹样本                      |

Fetchy 共支持 **32 个平台**，还包括 TikTok、Threads、知乎、微博、快手、Facebook、Bluesky、Reddit、Pinterest、Twitch、Kick、Vimeo、Dailymotion、Loom、TED、PeerTube、Internet Archive、Streamable、Rumble、VK、Imgur、Tumblr、SoundCloud、Bandcamp、Mixcloud 与 Odysee，并支持提取普通网页中的直链音视频与可读正文。各站实测状态见 [docs/platforms.md](docs/platforms.md)。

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

- `resolveVideo(url, options)` 返回可展示元数据 `{platform, id, title, thumbnailUrl, durationSeconds, formats}`，不暴露带签名的媒体 URL。
- `downloadVideo(url, options)` 支持 `outputDir`、`engine`（`'auto'`、`'bilibili-native'`、`'yt-dlp'`、`'browser'`）、`maxHeight`、`transport`、`timeoutMs`、`signal`（`AbortSignal`）、`onProgress`、`cookiesFile`、`pageMedia` 及工具路径（`ytDlpPath`、`ffmpegLocation`、`ffprobePath`）；仅下载音频请用 `fetchy get --audio` 或 `src/audio.mjs`。
- 失败时抛出带稳定 `code` 的 `EngineError`（`invalid_url`、`unsupported_platform`、`network_error`、`auth_required`、`session_required`、`login_expired`、`verification_required`、`premium_required`、`unavailable`、`wrong_video`、`busy`、`drm`、`no_formats`、`dependency_missing`、`timeout`、`cancelled`）。

## 源码构建与开发

CLI 与 Node 核心支持 macOS、Linux 和 Windows。`Fetchy.app` 与扩展本地连接功能面向 macOS 14+。从源码运行或构建需安装 **Node.js 26 LTS**（兼容 22.13+）、**Python 3.10+** 与 **FFmpeg + ffprobe**：

```sh
git clone https://github.com/0xFANGO/fetchy.git
cd fetchy
npm install
npm run deps:install      # 按 requirements.txt 将固定版本 yt-dlp 安装至 .venv
npm run doctor            # 检查本机运行依赖

npm run desktop:build     # 构建 dist/Fetchy.app（macOS 14+）
npm run extension:build   # 构建 dist/extension
npm test                  # 运行离线契约与集成测试
npm run check             # oxfmt --check && oxlint
```

架构边界、提交规范与发版流程见 [CONTRIBUTING.md](CONTRIBUTING.md)。

## 许可证

[AGPL-3.0-only](LICENSE)。仅用于个人保存你有权保留的内容，请遵守各平台服务条款并尊重创作者权益。平台名称与标志归各自所有者所有（图标来自 [Simple Icons](https://simpleicons.org)，CC0）。
