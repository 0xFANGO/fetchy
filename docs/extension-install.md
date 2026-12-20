# Fetchy 扩展安装与使用

支持环境为 macOS + Chromium Manifest V3（Ego Lite 与 Chrome 均适用）。各浏览器、平台及实际保存过的样例见 [扩展验证记录](extension-validation.md)，不能将离线测试等同于所有平台真实下载均通过。

## 1. 安装依赖与构建

### 使用 Release 安装

在 Apple Silicon Mac 上，从[同一版本的 Release](https://github.com/0xFANGO/fetchy/releases/latest) 下载桌面端和扩展两个 ZIP。按[桌面端安装说明](desktop.md#install-or-update) 安装所需工具，把 `Fetchy.app` 放进「应用程序」，再运行：

```bash
node /Applications/Fetchy.app/Contents/Resources/app/native/install.mjs --browser chrome
```

使用 Ego Lite 时把 `chrome` 改为 `ego`。将扩展 ZIP 解压到长期保留的位置，按下一节导入。旧版本如果只提供扩展 ZIP，本地组件需从该版本的源码安装。

### 从源码安装

需要 Node.js 26 LTS（兼容 22.13+）、Python 3.10+、FFmpeg（含 ffprobe）。小红书/抖音不需要额外软件：扩展直接从你浏览器里的视频页读取媒体信息。

在项目根目录运行：

```bash
npm run deps:install
npm test
npm run extension:build
npm run native:install -- --browser chrome
```

`npm run deps:install` 按 `requirements.txt` 将 yt-dlp 安装到项目 `.venv`，不修改全局 Python 环境；依赖更新后可重复执行。默认查找系统 Python，需要指定版本时使用 `npm run deps:install -- --python /path/to/python3`。

随时可以运行 `npm run doctor` 查看哪些工具已找到、哪些缺失或无法运行，以及对应的安装提示。Node 运行时没有额外 npm 依赖，`npm install` 只安装格式化与 lint 工具。安装脚本记录当前 Node、yt-dlp、FFmpeg 命令的绝对路径及运行 PATH，因此从浏览器启动时不依赖终端初始化脚本。`missingDependencies` 应为空；如非空，安装相应依赖后重新执行安装命令。

`--browser chrome` 只注册 Chrome 共享目录；Ego Lite 用户使用 `--browser ego`（或默认的 `--browser all`），同时注册 Ego 产品目录和 Chrome 共享目录。Chrome for Testing 的隔离配置及实测范围见 [扩展验证记录](extension-validation.md)；注册路径、自定义 `--extension-id` / `--manifest-dir` 及 Ego Lite 实测说明见 [本地组件说明](../native/README.md)。Windows/Linux 不提供 native host 安装支持。

## 2. 导入扩展

每个 [GitHub Release](https://github.com/0xFANGO/fetchy/releases) 都附带预构建的 `fetchy-extension-<版本>.zip`，下载解压后可跳过 `npm run extension:build`，直接加载解压出的 `extension` 文件夹（本地组件仍需从本仓库注册）。

1. 在浏览器打开 `chrome://extensions/`。
2. 打开开发者模式，点击「Load unpacked / 加载已解压的扩展程序」。
3. 选择 Release 解压出的 `extension` 文件夹，或自行构建时选择项目中的 **`dist/extension`**。不要选择项目根目录或源码 `extension` 文件夹。
4. 在扩展菜单中将「Fetchy 视频下载」固定到工具栏。
5. 打开具体视频页，点击 Fetchy 图标。首次连接后显示默认保存目录；没有具体视频时可粘贴链接。

固定扩展 ID 为 `hmgmpigkcmalkhcmjfikpkeabbfbhdoh`，由 manifest 中的公开密钥确定（用于本地来源限制，并非私钥或访问凭据）。

## 3. 下载与目录

识别成功后核对封面、标题和平台，点击「下载视频」。解析不会自动下载。下载期间可以关闭右侧栏或切换页面；重新打开会恢复原任务。只有实际文件经过核心校验，才显示「已保存」。点击「在文件夹中显示」会在 Finder 中定位本次输出文件。

默认目录为 `~/Downloads/Fetchy`，按需创建。点击右侧栏底部目录旁的「更改」，在系统窗口确认后自动保存，无需再点保存。重开右侧栏后会显示新目录；取消选择不会改变已保存位置。显示任务期间不可更改目录，可在下一次下载前修改。

校验成功后，成片以清理后的视频标题直接保存到所选目录（同名自动加序号，不覆盖已有文件），并清理临时工作目录。取消会等待执行端停止并清理后再显示「已取消」。当前只保留当前任务和最近结果，没有队列或历史列表。输出编码、校验与命名边界详见 [实现边界](limitations.md)。

## 4. 会话与可用性

| 平台                               | 实际执行路径                                                                          | 会话前提                                                                  |
| ---------------------------------- | ------------------------------------------------------------------------------------- | ------------------------------------------------------------------------- |
| YouTube / B站 / X / Instagram Reel | 本地 yt-dlp + FFmpeg/ffprobe                                                          | 扩展不导出浏览器 Cookie；在 Fetchy 桌面端登录过的站点，下载时借用该站登录 |
| 小红书 / 抖音                      | 扩展把提取器注入你浏览器里的视频页，取回目标视频的媒体地址；本地组件从 CDN 下载并校验 | 当前浏览器能正常播放该视频；遇到登录/验证在浏览器里完成后重试             |

对于小红书和抖音，扩展在识别和下载时各读取一次页面。如果某个标签页正打开这个视频，直接在那个标签页里读取。抖音 `/video/<id>` 页缺少初始详情时，从当前播放器读取匹配 ID 的视频数据。没有打开这个视频的标签页时，扩展不会自己打开标签页，会提示先在浏览器打开该视频页。校验失败后的自动重试也只在已打开的页面里重新读取。读取只取回目标视频的标题、封面和媒体地址，不读取 Cookie，也不会把其他页面内容传给本地组件。本地组件再次校验媒体身份与 CDN 域名后才会下载。

小红书和抖音提示登录或验证时，可在**当前浏览器**完成后重试。这两站的短链（`v.douyin.com`、`xhslink.com`）需要先在浏览器里打开，进入视频页后再从右侧栏识别或下载。

支持单个已完成视频；不支持合集、直播、图文、DRM、批量下载、清晰度选择和去水印，详见 [实现边界](limitations.md)。

## 5. 连接与恢复

- **无法连接本地组件**：确认 `npm run native:install -- --browser chrome`（Ego Lite 为 `--browser ego`）已成功——Chrome 应输出 Chrome 共享注册目录，Ego Lite 应同时输出 Ego 产品目录和 Chrome 共享目录——然后重新打开右侧栏并点击「重新连接」。若曾只手动注册 Ego 产品目录，请重新运行安装命令补齐共享目录。
- **缺依赖**：按提示安装 Node、yt-dlp、FFmpeg/ffprobe，再运行注册命令。
- **页面还没有加载出这个视频**：等视频可以播放后再点识别或下载。扩展只读取已打开的视频页。
- **任务暂时断开**：先重连，插件会查询稳定任务 ID；不会自动重复发起下载。
- **电脑/本地进程重启**：无法恢复的任务显示中断；没有断点续传。浏览器仍在同一会话时保留原目标以重试；整个浏览器会话结束后，为避免长期保存访问凭据，可能需要重新粘贴原链接。
- **目录或磁盘错误**：重新选择可写目录或释放空间，再重试。不会静默改存其他目录。
- **已保存文件被移走/删除**：定位操作会明确报错，不会将根目录冒充输出文件。

## 6. 更新与卸载

使用 Release 更新时，先等正在保存的任务结束，退出 Fetchy，替换「应用程序」里的 `Fetchy.app`，再运行第一节中的本地组件注册命令。用同一版本解压出的 `extension` 替换 Chrome 原来加载的扩展目录，然后在 `chrome://extensions/` 点击 Fetchy 的「重新加载」。

从源码修改扩展后运行 `npm run extension:build`，在扩展管理页点击 Fetchy 的重新加载。重载可能中断解析，但正在执行的下载由独立本地进程管理。移动项目、升级 Node 或修改依赖路径后重新运行 `npm run native:install`。

本地 daemon 已启动时会缓存代码和运行配置。开发更新本地核心/桥接、依赖路径或注册配置后，应先等待或取消当前下载，再重启本地 daemon，下次连接会加载新版；也可关闭浏览器连接，确认无执行中的任务后等待约五分钟由其自行退出。不要在下载过程中强行停止。

卸载扩展可从扩展管理页移除；本地注册文件与运行目录的清理见 [本地组件说明](../native/README.md)。卸载不自动删除用户下载的视频。

## 7. 数据与权限

扩展使用 `activeTab`、`storage`、`nativeMessaging`、`scripting` 和 `sidePanel`，以及 `xiaohongshu.com`、`douyin.com`、`iesdouyin.com` 的站点权限（不申请 Cookie 或下载权限）。右侧栏只读取你正在看的标签页，不另开标签页；读取部分站点前会按站点请求额外权限，站点登录由浏览器管理。

视频下载任务只持久化目录、脱敏状态与成品路径。选择归档时，正文、作者、规范出处、收藏夹关系和本机下载的媒体会写入本机资料库。临时访问参数与签名媒体地址只参与当前读取。文件名会移除嵌入的网址和可识别的凭证赋值。[归档操作和数据范围](extension-library.md)

当前输入、临时封面及任务上下文只在本机内存和 `chrome.storage.session` 中保留；所有页面文本按普通文本渲染。本地组件来源校验、持久化脱敏与进程安全边界见 [本地组件说明](../native/README.md) 和 [SECURITY.md](../SECURITY.md)。

实现参考：[Native Messaging](https://developer.chrome.com/docs/extensions/develop/concepts/native-messaging)、[Storage API](https://developer.chrome.com/docs/extensions/reference/api/storage)、[Action API](https://developer.chrome.com/docs/extensions/reference/api/action)。
