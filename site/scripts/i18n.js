const STORAGE_KEY = 'fetchy-site-lang';

export const COPY = {
	zh: {
		pageTitle: 'Fetchy — 把视频、音频和图文直接存到你的 Mac',
		pageDesc:
			'粘贴链接，或在内置浏览器里边看边存。支持 B站、YouTube、小红书、抖音、X 等 32 个平台，免费开源、纯本地保存。',

		navFeatures: '功能',
		navTools: '命令行与扩展',
		navPlatforms: '支持平台',

		heroTitle: '把视频、音频和图文，直接存到你的 Mac。',
		heroSub:
			'粘贴链接，或在内置浏览器里边看边存。支持 B站、YouTube、小红书、抖音、X 等 32 个平台，免费开源、纯本地保存。',
		ctaMac: '下载 macOS 版',
		heroMeta: 'macOS 14+ Apple Silicon · 免费开源 (AGPL-3.0) · 拖进应用程序即可使用',
		firstLaunchSummary: '首次打开提示“无法验证开发者”？',
		firstLaunchBody:
			'在“应用程序”中右键点击 Fetchy.app 选择“打开”，或前往“系统设置 → 隐私与安全性”点击“仍要打开”即可。',

		tabLibrary: '下载与资料库',
		tabBrowser: '内置浏览器',
		tabAccounts: '账号管理',
		altLibrary: 'Fetchy macOS 下载与本地资料库界面截图',
		altBrowser: 'Fetchy 内置浏览器与右侧采集栏界面截图',
		altAccounts: 'Fetchy 账号管理界面截图',
		fbLibraryDesc: '粘贴链接即刻下载，封面网格浏览本地资料库，空格键快速预览。',
		fbBrowserDesc: '在应用内浏览并登录常看站点，右侧采集栏一键保存整页图文、原图与收藏夹。',
		fbAccountsDesc: '集中管理各平台登录状态，桌面端、浏览器扩展与命令行自动共用。',

		feat1Title: '粘贴即下',
		feat1Body: '自动识别剪贴板链接与分享文案，B站、YouTube、X 等视频音画合流直存本地。',
		feat2Title: '图文与收藏夹',
		feat2Body:
			'在内置浏览器里登录一次小红书、抖音或 B站，整页图文、原图与收藏夹完整离线归档，扩展与命令行自动共用登录态。',
		feat3Title: '为 Mac 打造的资料库',
		feat3Body: '封面网格浏览、空格 Quick Look 预览、直接拖进剪映 / Final Cut / 访达、菜单栏常驻。',

		cliHeading: '命令行',
		cliBody:
			'在 Fetchy 设置（⌘,）中一键安装 fetchy 命令行工具，与桌面端共用同一本地资料库与登录态。',
		copyLabel: '复制',
		copiedLabel: '已复制',

		extHeading: 'Chrome 与 Ego Lite 扩展',
		extBody:
			'在当前网页右侧栏直接采集图文、原图或整个收藏夹，关掉浏览器后下载仍在后台继续。在 Fetchy 设置（⌘,）中即可一键连接 Chrome 或 Ego Lite 扩展。',
		extDownload: '下载扩展包 (.zip)',
		extGuide: '扩展安装说明 →',

		platformsHeading: '支持的平台（32 个）',
		platformsMore: '支持详情与验证记录 →',
		platBilibili: 'B站',
		platXhs: '小红书',
		platDouyin: '抖音',
		platZhihu: '知乎',
		platWeibo: '微博',
		platKuaishou: '快手',
	},
	en: {
		pageTitle: 'Fetchy — Save videos, audio, and posts to your Mac',
		pageDesc:
			'Paste any link or browse right inside the app. Bilibili, YouTube, Xiaohongshu, Douyin, X, and 27 more sites — free, open source, local-only.',

		navFeatures: 'Features',
		navTools: 'CLI & Extension',
		navPlatforms: 'Platforms',

		heroTitle: 'Save videos, audio, and posts to your Mac.',
		heroSub:
			'Paste any link or browse right inside the app. Bilibili, YouTube, Xiaohongshu, Douyin, X, and 27 more sites — free, open source, local-only.',
		ctaMac: 'Download for macOS',
		heroMeta: 'macOS 14+ Apple Silicon · Free & open source (AGPL-3.0) · Drag to Applications',
		firstLaunchSummary: 'Seeing an unverified developer prompt on first launch?',
		firstLaunchBody:
			'Right-click Fetchy.app in Applications and choose Open, or go to System Settings → Privacy & Security and click Open Anyway.',

		tabLibrary: 'Downloads & Library',
		tabBrowser: 'Built-in Browser',
		tabAccounts: 'Accounts',
		altLibrary: 'Fetchy for macOS Downloads and Library view',
		altBrowser: 'Fetchy Built-in Browser and side capture panel',
		altAccounts: 'Fetchy Accounts view for signed-in sites',
		fbLibraryDesc:
			'Paste links to save immediately, browse in a cover grid, and press Space for Quick Look.',
		fbBrowserDesc:
			'Browse and sign in inside the app, then save full posts, original images, and collections from the side panel.',
		fbAccountsDesc:
			'Manage site sign-ins in one place, shared automatically across the app, browser extension, and CLI.',

		feat1Title: 'Paste and save',
		feat1Body:
			'Detects copied links and share text automatically, saving merged video and audio from Bilibili, YouTube, X, and more straight to disk.',
		feat2Title: 'Posts and collections',
		feat2Body:
			'Sign in once to Xiaohongshu, Douyin, or Bilibili in the built-in browser to archive full posts, original images, and collections offline — shared automatically with the extension and CLI.',
		feat3Title: 'A library built for Mac',
		feat3Body:
			'Browse in a cover grid, press Space for Quick Look, drag files straight into Final Cut, CapCut, or Finder, and control downloads from the menu bar.',

		cliHeading: 'Command line',
		cliBody:
			'Install the fetchy CLI in one click from Fetchy Settings (⌘,), sharing the same local library and site sign-ins.',
		copyLabel: 'Copy',
		copiedLabel: 'Copied',

		extHeading: 'Chrome & Ego Lite extension',
		extBody:
			'Capture posts, original images, and collections from a side panel beside any tab — transfers continue in the background after you close the browser. Connect Chrome or Ego Lite in one click from Fetchy Settings (⌘,).',
		extDownload: 'Download extension (.zip)',
		extGuide: 'Extension setup guide →',

		platformsHeading: 'Supported platforms (32)',
		platformsMore: 'Full coverage & validation notes →',
		platBilibili: 'Bilibili',
		platXhs: 'Xiaohongshu',
		platDouyin: 'Douyin',
		platZhihu: 'Zhihu',
		platWeibo: 'Weibo',
		platKuaishou: 'Kuaishou',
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
	const langs =
		Array.isArray(navigator.languages) && navigator.languages.length
			? navigator.languages
			: [navigator.language || ''];
	for (const entry of langs) {
		const lower = String(entry || '').toLowerCase();
		if (lower.startsWith('zh')) return 'zh';
		if (lower.startsWith('en')) return 'en';
	}
	return 'en';
}

export function getLang() {
	return currentLang;
}

export function t(key) {
	const dict = COPY[currentLang] || COPY.en;
	return dict[key] ?? COPY.en[key] ?? key;
}

export function applyLanguage(lang, {persist = true} = {}) {
	currentLang = lang === 'zh' ? 'zh' : 'en';
	document.documentElement.lang = currentLang === 'zh' ? 'zh-CN' : 'en';
	document.title = t('pageTitle');

	const metaDesc = document.querySelector('meta[name="description"]');
	if (metaDesc) metaDesc.setAttribute('content', t('pageDesc'));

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

	for (const img of document.querySelectorAll('[data-i18n-alt]')) {
		const key = img.getAttribute('data-i18n-alt');
		if (key) img.setAttribute('alt', t(key));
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
