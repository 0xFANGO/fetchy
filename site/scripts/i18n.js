const STORAGE_KEY = 'fetchy-site-lang';

export const COPY = {
	en: {
		pageTitle: 'Fetchy — Save Videos, Audio & Posts to a Local Library on macOS',
		navOverview: 'Overview',
		navPlatforms: 'Platforms',
		navInstall: 'Install',
		navGithub: 'GitHub',

		heroTitle: 'Keep videos, audio and posts in a local macOS library.',
		heroSubtitle:
			'One native macOS app, a Chrome side panel, and a CLI sharing the same local engine. No Fetchy account, no cloud sync, ffprobe-checked output.',

		pillLoading: 'Checking latest release…',
		pillFallback: 'Latest release on GitHub',
		pillReleased: 'Released',

		ctaMacDownload: 'Download for macOS',
		ctaMacFallback: 'View macOS Releases',
		ctaMacBuild: 'Install / Build for macOS',
		ctaExtDownload: 'Chrome Extension',
		ctaExtFallback: 'Extension on GitHub',

		metaArch: 'macOS 14+ Apple Silicon',
		metaPrivacy: 'Local-only · No account',
		metaLicense: 'AGPL-3.0 open source',

		noticePreDesktop:
			'Release {version} ships the Chrome extension archive. Prebuilt macOS app downloads arrive in the next release — or build Fetchy.app from source below.',
		noticeOffline:
			'Could not reach the GitHub Releases API right now. Download links open GitHub Releases directly.',

		shaCopy: 'Copy SHA-256',
		shaCopied: 'SHA-256 copied',
		releaseNotesToggle: 'Release notes',

		segDownloads: 'Downloads',
		segBrowser: 'Browser',
		segAccounts: 'Accounts',
		toolbarActive: '1 active',
		toolbarActiveQueued: '2 active',

		clipDetected: 'Bilibili link detected',
		clipAction: 'Save 1-Click',
		clipQueued: 'Queued to Library',
		activeTitle: 'Bilibili · Architecture Walkthrough 4K (BV19Pnb6REhD)',
		activeStats: '68% · 14.2 MB/s · H.264 / AAC',
		activeStatsQueued: '74% · 16.8 MB/s · 2 concurrent',

		libHeading: 'Local Library · 4 items',
		viewGrid: 'Grid',
		viewList: 'List',
		qlPress: 'Quick Look (Space)',
		qlDrag: 'Drag to Finder / Editor',

		browserSigned: 'Signed in · Shared WebKit',
		browserMockTag: 'In-Page Post Reader · 3 original images + caption',
		browserMockTitle: 'Field Notes: Kyoto Stationery & Paper Shops',
		browserMockSub: 'Readable text and ordered attachments stay intact offline.',
		captureHead: 'Capture Panel',
		captureStatus: '3 detected',
		captureSaveBtn: 'Save Selected',
		captureSavedBtn: 'Sent to Local Daemon',

		acctSignedGroup: 'Signed In · Reused by App, Extension & CLI',
		acctAvailGroup: 'Available Platforms',
		acctSigned: 'Signed in',
		acctNotSigned: 'Sign in',
		daemonLine: 'Shared WebKit Store · Host-scoped cookie export · Local SQLite · Zero cloud',
		daemonNote: 'Cookies for unrelated sites are never exported.',

		pillarsEyebrow: 'Built for keeping',
		pillarsTitle: 'Three rules Fetchy sticks to',
		pillar1Title: 'Local-first, zero cloud',
		pillar1Desc:
			'No Fetchy account and no telemetry. Media files live on your disk under content-hash storage so duplicate saves never waste space.',
		pillar2Title: 'Checked before it says saved',
		pillar2Desc:
			'Every MP4 is verified with ffprobe. yt-dlp outputs H.264/AAC; in-page captures preserve source video, ordered images, and readable Markdown/HTML.',
		pillar3Title: 'One engine, four surfaces',
		pillar3Desc:
			'The macOS app, Chrome side panel, CLI, and Node API share one daemon and error contract. Close the browser and transfers keep running.',

		platformsEyebrow: 'Honest support matrix',
		platformsTitle: 'What Fetchy actually saves',
		platformsDesc:
			'Every status below reflects real validation records in docs/platforms.md. No inflated claims.',
		filterCore: 'Core 6',
		filterVideo: 'Video (18)',
		filterAudio: 'Audio (4)',
		filterPosts: 'Posts & Collections',
		filterAll: 'All 32',

		thPlatform: 'Platform',
		thOutputs: 'Media / Outputs',
		thCollections: 'Posts & Collections',
		thStatus: 'Validation',

		statusSaved: 'Verified Saved',
		statusInpage: 'In-Page Capture',
		statusPartial: 'Resolved / Partial',
		statusRestricted: 'Restricted',

		platformFootText: 'Single-link tests, browser fixtures, and access limits are logged openly.',
		platformFootLink1: 'Full platform table',
		platformFootLink2: 'Validation records',

		installEyebrow: 'Setup & first launch',
		installTitle: 'Install in two minutes',
		installDesc: 'Pick the workflow you want. All three run locally on your machine.',
		tabMac: 'macOS App',
		tabExt: 'Browser Extension',
		tabCli: 'CLI & Node API',

		macStepTitle: '1. Install Fetchy.app & runtime tools',
		macStep1: 'Download the Apple Silicon DMG above and drag Fetchy.app into Applications.',
		macStep2:
			'Install local media dependencies with Homebrew (Node 22.13+, Python 3.10+, yt-dlp, FFmpeg):',
		macStep3:
			'Need an Intel Mac build or latest main? Build from source with npm run desktop:build.',

		gkBadge: 'macOS Gatekeeper · Honest Note',
		gkTitle: '2. First launch (ad-hoc signed)',
		gkBody:
			'Fetchy is open source and ad-hoc signed without paid Apple notarization. On first launch macOS may warn that the developer cannot be verified.',
		gkOption1:
			'Open Fetchy once, then go to System Settings → Privacy & Security and click Open Anyway.',
		gkOption2: 'Or verify the SHA-256 checksum and clear the quarantine flag in Terminal:',
		gkIntel:
			'Intel Mac (x86_64): prebuilt releases target Apple Silicon (arm64). Clone the repo and run npm run deps:install && npm run desktop:build.',

		extStep1Title: '1. Load the Manifest V3 extension',
		extStep1a: 'Download fetchy-extension-<version>.zip and unzip it to a folder you keep.',
		extStep1b:
			'Open chrome://extensions/, enable Developer mode, click Load unpacked, and pick the unzipped extension folder.',
		extStep1c:
			'Pin Fetchy to your toolbar and click it on any post or collection to open the side panel.',
		extStep2Title: '2. Register the local native host (macOS)',
		extStep2Desc:
			'Run the bundled installer inside Fetchy.app so Chrome (or Ego Lite with --browser ego) can hand downloads to the local daemon:',

		cliTitle: 'CLI commands',
		cliDesc:
			'Save directly to your local library, inherit local browser cookies, or sync collections. Runs on macOS, Linux, and Windows.',
		apiTitle: 'Node ESM API',
		apiDesc:
			'Embed the same resolveVideo / downloadVideo contract with typed error codes and AbortSignal cancellation.',

		copyLabel: 'Copy',
		copiedLabel: 'Copied',

		footerPrivacy:
			'Local-only by design: no Fetchy account, no cloud server, no analytics. Licensed under AGPL-3.0-only.',
		footerDisclaimer:
			'For saving content you have the right to keep, for personal use. Respect platform terms and creator rights.',
		footerReleases: 'Releases',
		footerChangelog: 'Changelog',
		footerSecurity: 'Security',
		footerDocs: 'Desktop Docs',
	},
	zh: {
		pageTitle: 'Fetchy — macOS 本地视频、音频与图文资料库',
		navOverview: '概览',
		navPlatforms: '支持平台',
		navInstall: '安装指南',
		navGithub: 'GitHub',

		heroTitle: '把视频、音频与帖子，稳妥收进 macOS 本地资料库。',
		heroSubtitle:
			'原生 macOS 应用、Chrome 右侧栏与 CLI 共用同一套本地核心。无需注册账号、无云端上传，成片经 ffprobe 校验。',

		pillLoading: '正在读取最新版本…',
		pillFallback: '前往 GitHub 查看最新版本',
		pillReleased: '发布于',

		ctaMacDownload: '下载 macOS 版',
		ctaMacFallback: '查看 macOS Release',
		ctaMacBuild: '安装或源码构建 macOS 版',
		ctaExtDownload: '下载 Chrome 扩展',
		ctaExtFallback: '前往 GitHub 下载扩展',

		metaArch: 'macOS 14+ Apple Silicon',
		metaPrivacy: '纯本地运行 · 无需账号',
		metaLicense: 'AGPL-3.0 开源',

		noticePreDesktop:
			'当前 {version} 仅包含浏览器扩展包。预构建 macOS 安装包将在下一个版本发布，或按下方说明从源码构建 Fetchy.app。',
		noticeOffline: '暂时无法连接 GitHub Releases API，下载按钮已自动指向 GitHub Releases 页面。',

		shaCopy: '复制 SHA-256',
		shaCopied: '已复制 SHA-256',
		releaseNotesToggle: '查看更新日志',

		segDownloads: '下载',
		segBrowser: '浏览器',
		segAccounts: '账号',
		toolbarActive: '1 项进行中',
		toolbarActiveQueued: '2 项进行中',

		clipDetected: '检测到 B站 链接',
		clipAction: '一键保存',
		clipQueued: '已加入队列',
		activeTitle: 'B站 · 架构拆解演示 4K (BV19Pnb6REhD)',
		activeStats: '68% · 14.2 MB/s · H.264 / AAC',
		activeStatsQueued: '74% · 16.8 MB/s · 2 任务并发',

		libHeading: '本地资料库 · 4 条作品',
		viewGrid: '封面网格',
		viewList: '列表',
		qlPress: '空格快速预览 (Quick Look)',
		qlDrag: '可直接拖出到访达 / 剪辑软件',

		browserSigned: '已登录 · 共享 WebKit 会话',
		browserMockTag: '页面正文采集 · 3 张原图 + 完整文案',
		browserMockTitle: '京都文具与手造纸店实地笔记',
		browserMockSub: '离线归档保留可读正文与按原始顺序排列的附件。',
		captureHead: '右侧采集栏',
		captureStatus: '已识别 3 项',
		captureSaveBtn: '保存所选',
		captureSavedBtn: '已交由本地进程下载',

		acctSignedGroup: '已登录 · 桌面端、扩展与 CLI 共用',
		acctAvailGroup: '可登录平台',
		acctSigned: '已登录',
		acctNotSigned: '去登录',
		daemonLine: '共享 WebKit 存储 · 按域名隔离导出 Cookie · 本地 SQLite · 零云端',
		daemonNote: '绝不导出无关站点的 Cookie。',

		pillarsEyebrow: '设计原则',
		pillarsTitle: 'Fetchy 坚持的三件事',
		pillar1Title: '纯本地，无云端',
		pillar1Desc:
			'无需 Fetchy 账号，无遥测统计。媒体文件按内容哈希去重存放在本机磁盘，重复保存不占额外空间。',
		pillar2Title: '校验通过才算保存',
		pillar2Desc:
			'每个 MP4 均通过 ffprobe 检查。yt-dlp 统一输出 H.264/AAC，页面读取保留源编码、原序图片与离线 Markdown/HTML。',
		pillar3Title: '一套核心，四个入口',
		pillar3Desc:
			'macOS 应用、Chrome 右侧栏、CLI 与 Node API 共享同一本地 daemon 与错误码契约，关掉浏览器也能继续下载。',

		platformsEyebrow: '如实记录',
		platformsTitle: '真实支持范围与验证状态',
		platformsDesc: '以下每一项均对应 docs/platforms.md 中的实测记录，不夸大、不虚标。',
		filterCore: '核心 6 站',
		filterVideo: '视频 (18)',
		filterAudio: '音频 (4)',
		filterPosts: '图文与收藏夹',
		filterAll: '全部 32 站',

		thPlatform: '平台',
		thOutputs: '音视频输出',
		thCollections: '图文与收藏夹',
		thStatus: '实测状态',

		statusSaved: '实测已保存',
		statusInpage: '页面内采集',
		statusPartial: '已解析 / 部分',
		statusRestricted: '访问受限',

		platformFootText: '每个平台的单链实测、浏览器样本和访问限制均公开记录。',
		platformFootLink1: '完整平台矩阵',
		platformFootLink2: '验证记录',

		installEyebrow: '安装与首次启动',
		installTitle: '两分钟完成安装',
		installDesc: '按使用习惯选择入口，全部在本机运行。',
		tabMac: 'macOS 应用',
		tabExt: '浏览器扩展',
		tabCli: 'CLI 与 Node API',

		macStepTitle: '1. 安装 Fetchy.app 与运行依赖',
		macStep1: '在页面顶部下载 Apple Silicon DMG 安装包，打开后将 Fetchy.app 拖入「应用程序」。',
		macStep2: '通过 Homebrew 安装本机依赖（Node 22.13+、Python 3.10+、yt-dlp、FFmpeg）：',
		macStep3: '如需 Intel Mac 版本或最新主分支，可直接源码构建：npm run desktop:build。',

		gkBadge: 'macOS Gatekeeper · 透明说明',
		gkTitle: '2. 首次打开说明（本地临时签名）',
		gkBody:
			'Fetchy 为开源项目，目前使用 ad-hoc 签名，未经过付费 Apple 公证。首次打开时 macOS 可能会提示无法验证开发者。',
		gkOption1: '先尝试打开一次 Fetchy.app，再前往「系统设置 → 隐私与安全性」点击「仍要打开」。',
		gkOption2: '或在核对 SHA-256 校验和后，在终端清除隔离属性：',
		gkIntel:
			'Intel Mac (x86_64)：预构建安装包仅面向 Apple Silicon (arm64)，请克隆仓库后运行 npm run deps:install && npm run desktop:build。',

		extStep1Title: '1. 加载 Manifest V3 扩展',
		extStep1a: '下载同版本 fetchy-extension-<version>.zip 并解压到长期保留的文件夹。',
		extStep1b:
			'在浏览器打开 chrome://extensions/，开启开发者模式，点击「加载已解压的扩展程序」并选择解压目录。',
		extStep1c: '将 Fetchy 固定到工具栏，在任意帖子或收藏夹页面点击图标即可唤出右侧栏。',
		extStep2Title: '2. 注册本机 Native Host（macOS）',
		extStep2Desc:
			'运行 Fetchy.app 内置安装脚本，让 Chrome（Ego Lite 使用 --browser ego）连接本地下载进程：',

		cliTitle: '命令行用法',
		cliDesc:
			'直接保存到本地资料库、继承本机浏览器登录态或同步收藏夹。支持 macOS、Linux 与 Windows。',
		apiTitle: 'Node ESM API',
		apiDesc:
			'直接复用同一套 resolveVideo / downloadVideo 契约、稳定错误码与 AbortSignal 取消机制。',

		copyLabel: '复制',
		copiedLabel: '已复制',

		footerPrivacy:
			'纯本地隐私设计：无需 Fetchy 账号、无云端服务器、无统计埋点。基于 AGPL-3.0-only 开源。',
		footerDisclaimer: '仅用于个人保存你有权保留的内容，请遵守各平台服务条款并尊重创作者权益。',
		footerReleases: '历史版本',
		footerChangelog: '更新日志',
		footerSecurity: '安全说明',
		footerDocs: '桌面端文档',
	},
};

let currentLang = 'en';

export function detectInitialLang() {
	try {
		const params = new URLSearchParams(window.location.search);
		const q = params.get('lang');
		if (q === 'zh' || q === 'zh-CN' || q === 'zh-Hans') return 'zh';
		if (q === 'en') return 'en';
	} catch {
		// Ignore URL parsing errors
	}
	try {
		const saved = window.localStorage.getItem(STORAGE_KEY);
		if (saved === 'zh' || saved === 'en') return saved;
	} catch {
		// Ignore storage access errors
	}
	const navLang = (navigator.language || '').toLowerCase();
	return navLang.startsWith('zh') ? 'zh' : 'en';
}

export function getLang() {
	return currentLang;
}

export function t(key, vars = null) {
	const dict = COPY[currentLang] || COPY.en;
	let value = dict[key] ?? COPY.en[key] ?? key;
	if (vars) {
		for (const [k, v] of Object.entries(vars)) {
			value = value.replaceAll(`{${k}}`, String(v));
		}
	}
	return value;
}

export function applyLanguage(lang, {persist = true} = {}) {
	currentLang = lang === 'zh' ? 'zh' : 'en';
	document.documentElement.lang = currentLang === 'zh' ? 'zh-CN' : 'en';
	document.title = t('pageTitle');

	if (persist) {
		try {
			window.localStorage.setItem(STORAGE_KEY, currentLang);
		} catch {
			// Ignore storage errors in private mode
		}
	}

	for (const el of document.querySelectorAll('[data-i18n]')) {
		const key = el.getAttribute('data-i18n');
		if (key) el.textContent = t(key);
	}

	for (const btn of document.querySelectorAll('.lang-btn[data-lang]')) {
		const active = btn.getAttribute('data-lang') === currentLang;
		btn.setAttribute('aria-pressed', active ? 'true' : 'false');
	}

	window.dispatchEvent(new CustomEvent('fetchy:langchange', {detail: {lang: currentLang}}));
}

export function initI18n() {
	for (const btn of document.querySelectorAll('.lang-btn[data-lang]')) {
		btn.addEventListener('click', () => {
			const lang = btn.getAttribute('data-lang');
			if (lang) applyLanguage(lang, {persist: true});
		});
	}
	applyLanguage(detectInitialLang(), {persist: false});
}
