import {getLang, t} from './i18n.js';

const LIBRARY_ITEMS = [
	{
		id: 'bili',
		badge: 'Bilibili',
		duration: '14:22',
		thumbClass: 'thumb-bili',
		titleEn: 'Building Local-First Media Tools',
		titleZh: '本地优先媒体工具设计拆解',
		metaEn: 'MP4 · 1080p · H.264/AAC',
		metaZh: 'MP4 · 1080p · H.264/AAC',
		qlEn: 'BV19Pnb6REhD.mp4 · 184 MB · ffprobe verified · ~/Downloads/Fetchy',
		qlZh: 'BV19Pnb6REhD.mp4 · 184 MB · ffprobe 校验通过 · ~/Downloads/Fetchy',
	},
	{
		id: 'xhs',
		badge: 'Xiaohongshu',
		duration: '3 img',
		thumbClass: 'thumb-xhs',
		titleEn: 'Kyoto Stationery & Paper Guide',
		titleZh: '京都文具与手造纸店实地笔记',
		metaEn: 'Offline Post · 3 original images',
		metaZh: '离线图文 · 3 张原图 + 正文',
		qlEn: 'index.html + 3 original images (ordered, byte-verified)',
		qlZh: '离线阅读页 + 3 张原图（按原序归档，完整校验）',
	},
	{
		id: 'x',
		badge: 'X',
		duration: '00:10',
		thumbClass: 'thumb-x',
		titleEn: 'USGS Volcanoes · Mauna Loa Clip',
		titleZh: 'USGS Volcanoes · Mauna Loa 实拍',
		metaEn: 'MP4 · 720p · 2.95 MB',
		metaZh: 'MP4 · 720p · 2.95 MB',
		qlEn: 'mauna-loa.mp4 · 1280×720 · 9.97s · H.264/AAC',
		qlZh: 'mauna-loa.mp4 · 1280×720 · 9.97秒 · H.264/AAC',
	},
	{
		id: 'bandcamp',
		badge: 'Bandcamp',
		duration: '04:18',
		thumbClass: 'thumb-bandcamp',
		titleEn: 'Evening Tape Studies (Track 03)',
		titleZh: 'Evening Tape Studies（单曲 03）',
		metaEn: 'M4A Audio · Local Library',
		metaZh: 'M4A 音频 · 本地资料库',
		qlEn: 'evening-tape-03.m4a · AAC · Audio-only track',
		qlZh: 'evening-tape-03.m4a · AAC · 纯音频归档',
	},
];

const FAVORITE_SITES = [
	{
		id: 'xiaohongshu',
		labelEn: 'Xiaohongshu',
		labelZh: '小红书',
		url: 'https://www.xiaohongshu.com/explore/67c2a9f100000000',
		tagEn: 'In-Page Post Reader · 3 original images + caption',
		tagZh: '页面正文采集 · 3 张原图 + 完整文案',
		titleEn: 'Field Notes: Kyoto Stationery & Paper Shops',
		titleZh: '京都文具与手造纸店实地笔记',
	},
	{
		id: 'bilibili',
		labelEn: 'Bilibili',
		labelZh: 'B站',
		url: 'https://space.bilibili.com/favlist?fid=2849102',
		tagEn: 'Collection Reader · Public favorites folder (22 items)',
		tagZh: '收藏夹读取 · 公开收藏夹（22 条作品）',
		titleEn: 'Saved Talks & Filmmaking References',
		titleZh: '收藏的演讲与影像参考清单',
	},
	{
		id: 'douyin',
		labelEn: 'Douyin',
		labelZh: '抖音',
		url: 'https://www.douyin.com/user/self?showTab=favorite_collection',
		tagEn: 'In-Page Media Sniffer · Preserves source HEVC / H.264',
		tagZh: '页面媒体嗅探 · 保留源编码 HEVC / H.264',
		titleEn: 'Favorites · Coffee Brewing Clips',
		titleZh: '收藏夹 · 手冲咖啡短片合集',
	},
	{
		id: 'x',
		labelEn: 'X',
		labelZh: 'X',
		url: 'https://x.com/i/bookmarks',
		tagEn: 'Viewport Feed Sync · Video & Markdown posts',
		tagZh: '视口流同步 · 视频与 Markdown 帖子',
		titleEn: 'Bookmarks · Engineering Threads & Clips',
		titleZh: '书签 · 工程长文与视频片段',
	},
	{
		id: 'youtube',
		labelEn: 'YouTube',
		labelZh: 'YouTube',
		url: 'https://www.youtube.com/feed/playlists',
		tagEn: 'yt-dlp + FFmpeg · Prefers native H.264/AAC',
		tagZh: 'yt-dlp + FFmpeg · 优先原生 H.264/AAC',
		titleEn: 'Playlists · Watch Later & Documentaries',
		titleZh: '播放列表 · 稍后观看与纪录片',
	},
	{
		id: 'zhihu',
		labelEn: 'Zhihu',
		labelZh: '知乎',
		url: 'https://www.zhihu.com/collections/mine',
		tagEn: 'Article & Answer Reader · Offline Markdown/HTML',
		tagZh: '文章与回答读取 · 离线 Markdown/HTML',
		titleEn: 'Collections · Systems Notes',
		titleZh: '收藏夹 · 系统设计笔记',
	},
	{
		id: 'instagram',
		labelEn: 'Instagram',
		labelZh: 'Instagram',
		url: 'https://www.instagram.com/reel/C8xK29pM4/',
		tagEn: 'Reel Downloader · Public Reels & Saved collections',
		tagZh: 'Reel 下载 · 公开 Reel 与收藏夹',
		titleEn: 'NASA Reel · Orbital Sunrise',
		titleZh: 'NASA Reel · 轨道日出',
	},
	{
		id: 'threads',
		labelEn: 'Threads',
		labelZh: 'Threads',
		url: 'https://www.threads.com/saved',
		tagEn: 'Post Capture · Text + attached video',
		tagZh: '帖子归档 · 正文与附带视频',
		titleEn: 'Saved Threads · Design Critiques',
		titleZh: '已保存 · 设计评审帖',
	},
	{
		id: 'tiktok',
		labelEn: 'TikTok',
		labelZh: 'TikTok',
		url: 'https://www.tiktok.com/@creator/video/739281726',
		tagEn: 'Video & Favorites · Local MP4 output',
		tagZh: '视频与收藏 · 本地 MP4 输出',
		titleEn: 'Studio Lighting Breakdown',
		titleZh: '影棚布光拆解',
	},
];

// Accurate 32-platform matrix strictly aligned with docs/platforms.md
const PLATFORMS = [
	{
		name: 'YouTube',
		icon: 'assets/platforms/youtube.svg',
		cats: ['core', 'video', 'posts'],
		outputsEn: 'Video (MP4 H.264/AAC)',
		outputsZh: '视频（MP4 H.264/AAC）',
		collectionsEn: 'Playlists (untested)',
		collectionsZh: '播放列表（待测）',
		status: 'saved',
	},
	{
		name: 'Bilibili',
		nameZh: 'B站 (Bilibili)',
		icon: 'assets/platforms/bilibili.svg',
		cats: ['core', 'video', 'posts'],
		outputsEn: 'Video (DASH merged MP4)',
		outputsZh: '视频（DASH 合并 MP4）',
		collectionsEn: 'Public folder URL saved',
		collectionsZh: '公开收藏夹链接已验证保存',
		status: 'saved',
	},
	{
		name: 'Xiaohongshu',
		nameZh: '小红书 (Xiaohongshu)',
		icon: 'assets/platforms/xiaohongshu.svg',
		cats: ['core', 'video', 'posts'],
		outputsEn: 'Video (in-page MP4)',
		outputsZh: '视频（页面读取 MP4）',
		collectionsEn: 'Images & text saved; Browser folders',
		collectionsZh: '原图与正文已保存；浏览器收藏夹',
		status: 'inpage',
	},
	{
		name: 'Douyin',
		nameZh: '抖音 (Douyin)',
		icon: 'assets/platforms/douyin.svg',
		cats: ['core', 'video', 'posts'],
		outputsEn: 'Video (in-page MP4)',
		outputsZh: '视频（页面读取 MP4）',
		collectionsEn: 'Favorites & mixes (fixture/partial)',
		collectionsZh: '收藏夹与合集（样本/部分）',
		status: 'inpage',
	},
	{
		name: 'X (Twitter)',
		cats: ['core', 'video', 'posts'],
		outputsEn: 'Video (MP4)',
		outputsZh: '视频（MP4）',
		collectionsEn: 'Images, text & bookmarks (fixture)',
		collectionsZh: '图片、正文与书签（样本）',
		status: 'saved',
	},
	{
		name: 'Instagram',
		cats: ['core', 'video', 'posts'],
		outputsEn: 'Video Reels (MP4)',
		outputsZh: '视频 Reel（MP4）',
		collectionsEn: 'Partial caption; Saved (fixture)',
		collectionsZh: '部分正文；收藏夹（样本）',
		status: 'saved',
	},
	{
		name: 'Threads',
		cats: ['video', 'posts'],
		outputsEn: 'Video (in-page MP4)',
		outputsZh: '视频（页面读取 MP4）',
		collectionsEn: 'Post text saved; partial images',
		collectionsZh: '正文已保存；部分图片',
		status: 'inpage',
	},
	{
		name: 'TikTok',
		cats: ['video', 'posts'],
		outputsEn: 'Video (MP4)',
		outputsZh: '视频（MP4）',
		collectionsEn: 'Favorites & collections (fixture)',
		collectionsZh: '收藏夹（样本）',
		status: 'saved',
	},
	{
		name: 'Zhihu',
		nameZh: '知乎 (Zhihu)',
		cats: ['posts'],
		outputsEn: 'Articles & answers',
		outputsZh: '文章与回答',
		collectionsEn: 'Reader implemented (untested)',
		collectionsZh: '已实现读取（待实测）',
		status: 'partial',
	},
	{
		name: 'Facebook',
		cats: ['video'],
		outputsEn: 'Video post (MP4)',
		outputsZh: '视频帖（MP4）',
		collectionsEn: '—',
		collectionsZh: '—',
		status: 'saved',
	},
	{
		name: 'Weibo',
		nameZh: '微博 (Weibo)',
		cats: ['video'],
		outputsEn: 'Video post (MP4)',
		outputsZh: '视频帖（MP4）',
		collectionsEn: '—',
		collectionsZh: '—',
		status: 'saved',
	},
	{
		name: 'Bluesky',
		cats: ['video'],
		outputsEn: 'Media video post',
		outputsZh: '媒体视频帖',
		collectionsEn: '—',
		collectionsZh: '—',
		status: 'saved',
	},
	{
		name: 'Dailymotion',
		cats: ['video'],
		outputsEn: 'Video (MP4)',
		outputsZh: '视频（MP4）',
		collectionsEn: '—',
		collectionsZh: '—',
		status: 'saved',
	},
	{
		name: 'Internet Archive',
		cats: ['video'],
		outputsEn: 'Video item',
		outputsZh: '视频条目',
		collectionsEn: '—',
		collectionsZh: '—',
		status: 'saved',
	},
	{
		name: 'Loom',
		cats: ['video'],
		outputsEn: 'Recording (MP4)',
		outputsZh: '录屏（MP4）',
		collectionsEn: '—',
		collectionsZh: '—',
		status: 'saved',
	},
	{
		name: 'PeerTube',
		cats: ['video'],
		outputsEn: 'Public instance video',
		outputsZh: '公开实例视频',
		collectionsEn: '—',
		collectionsZh: '—',
		status: 'saved',
	},
	{
		name: 'TED',
		cats: ['video'],
		outputsEn: 'Talk video',
		outputsZh: '演讲视频',
		collectionsEn: '—',
		collectionsZh: '—',
		status: 'saved',
	},
	{
		name: 'Twitch',
		cats: ['video'],
		outputsEn: 'Clip & VOD',
		outputsZh: '剪辑与录播',
		collectionsEn: '—',
		collectionsZh: '—',
		status: 'saved',
	},
	{
		name: 'VK',
		cats: ['video'],
		outputsEn: 'Video (MP4)',
		outputsZh: '视频（MP4）',
		collectionsEn: '—',
		collectionsZh: '—',
		status: 'saved',
	},
	{
		name: 'Bandcamp',
		cats: ['audio'],
		outputsEn: 'Audio track (M4A)',
		outputsZh: '音频单曲（M4A）',
		collectionsEn: '—',
		collectionsZh: '—',
		status: 'saved',
	},
	{
		name: 'Mixcloud',
		cats: ['audio'],
		outputsEn: 'Audio track / set (M4A)',
		outputsZh: '音频 / 节目（M4A）',
		collectionsEn: '—',
		collectionsZh: '—',
		status: 'saved',
	},
	{
		name: 'Odysee',
		cats: ['audio'],
		outputsEn: 'Audio saved; video untested',
		outputsZh: '音频已保存；视频待测',
		collectionsEn: '—',
		collectionsZh: '—',
		status: 'saved',
	},
	{
		name: 'SoundCloud',
		cats: ['audio'],
		outputsEn: 'Audio track (M4A)',
		outputsZh: '音频单曲（M4A）',
		collectionsEn: '—',
		collectionsZh: '—',
		status: 'saved',
	},
	{
		name: 'Kuaishou',
		nameZh: '快手 (Kuaishou)',
		cats: [],
		outputsEn: 'Video post (partial)',
		outputsZh: '视频帖（部分）',
		collectionsEn: 'Partial text capture',
		collectionsZh: '部分正文读取',
		status: 'partial',
	},
	{
		name: 'Pinterest',
		cats: [],
		outputsEn: 'Video pin (resolved)',
		outputsZh: '视频 Pin（已解析）',
		collectionsEn: '—',
		collectionsZh: '—',
		status: 'partial',
	},
	{
		name: 'Kick',
		cats: [],
		outputsEn: 'Clip / VOD (resolved)',
		outputsZh: '剪辑 / 录播（已解析）',
		collectionsEn: '—',
		collectionsZh: '—',
		status: 'partial',
	},
	{
		name: 'Streamable',
		cats: [],
		outputsEn: 'Video (resolved)',
		outputsZh: '视频（已解析）',
		collectionsEn: '—',
		collectionsZh: '—',
		status: 'partial',
	},
	{
		name: 'Imgur',
		cats: ['posts'],
		outputsEn: 'Video / album (untested)',
		outputsZh: '视频 / 相册（待测）',
		collectionsEn: '—',
		collectionsZh: '—',
		status: 'partial',
	},
	{
		name: 'Reddit',
		cats: [],
		outputsEn: 'Video post (restricted sample)',
		outputsZh: '视频帖（样本受限）',
		collectionsEn: '—',
		collectionsZh: '—',
		status: 'restricted',
	},
	{
		name: 'Rumble',
		cats: [],
		outputsEn: 'Video (restricted sample)',
		outputsZh: '视频（样本受限）',
		collectionsEn: '—',
		collectionsZh: '—',
		status: 'restricted',
	},
	{
		name: 'Tumblr',
		cats: [],
		outputsEn: 'Media post (restricted sample)',
		outputsZh: '媒体帖（样本受限）',
		collectionsEn: '—',
		collectionsZh: '—',
		status: 'restricted',
	},
	{
		name: 'Vimeo',
		cats: [],
		outputsEn: 'Video (restricted sample)',
		outputsZh: '视频（样本受限）',
		collectionsEn: '—',
		collectionsZh: '—',
		status: 'restricted',
	},
];

let selectedLibId = 'bili';
let activeFavId = 'xiaohongshu';
let activeFilter = 'core';
let clipboardSaved = false;
let captureSubmitted = false;

function renderLibraryCards() {
	const grid = document.getElementById('showcase-lib-grid');
	const qlText = document.getElementById('showcase-ql-text');
	if (!grid || !qlText) return;

	const zh = getLang() === 'zh';
	grid.innerHTML = '';

	for (const item of LIBRARY_ITEMS) {
		const btn = document.createElement('button');
		btn.type = 'button';
		btn.className = 'lib-card';
		btn.setAttribute('aria-pressed', item.id === selectedLibId ? 'true' : 'false');
		btn.innerHTML = `
			<div class="lib-thumb ${item.thumbClass}">
				<span class="lib-badge">${item.badge}</span>
				<span class="lib-duration">${item.duration}</span>
			</div>
			<div class="lib-info">
				<span class="lib-title">${zh ? item.titleZh : item.titleEn}</span>
				<span class="lib-meta"><span>${zh ? item.metaZh : item.metaEn}</span></span>
			</div>
		`;
		btn.addEventListener('click', () => {
			selectedLibId = item.id;
			renderLibraryCards();
		});
		grid.append(btn);
	}

	const current = LIBRARY_ITEMS.find((i) => i.id === selectedLibId) || LIBRARY_ITEMS[0];
	qlText.textContent = zh ? current.qlZh : current.qlEn;
}

function renderBrowserFavorites() {
	const strip = document.getElementById('showcase-favs');
	const urlEl = document.getElementById('showcase-browser-url');
	const tagEl = document.getElementById('showcase-mock-tag');
	const titleEl = document.getElementById('showcase-mock-title');
	if (!strip || !urlEl || !tagEl || !titleEl) return;

	const zh = getLang() === 'zh';
	strip.innerHTML = '';

	for (const site of FAVORITE_SITES) {
		const btn = document.createElement('button');
		btn.type = 'button';
		btn.className = 'fav-chip';
		btn.textContent = zh ? site.labelZh : site.labelEn;
		btn.setAttribute('aria-pressed', site.id === activeFavId ? 'true' : 'false');
		btn.addEventListener('click', () => {
			activeFavId = site.id;
			renderBrowserFavorites();
		});
		strip.append(btn);
	}

	const active = FAVORITE_SITES.find((s) => s.id === activeFavId) || FAVORITE_SITES[0];
	urlEl.textContent = active.url;
	tagEl.textContent = zh ? active.tagZh : active.tagEn;
	titleEl.textContent = zh ? active.titleZh : active.titleEn;
}

function updateCaptureCount() {
	const checks = document.querySelectorAll('#showcase-capture-list input[type="checkbox"]');
	const saveBtn = document.getElementById('showcase-capture-save');
	if (!saveBtn) return;
	let count = 0;
	for (const box of checks) {
		if (box.checked) count += 1;
	}
	if (captureSubmitted) {
		saveBtn.textContent = t('captureSavedBtn');
	} else {
		saveBtn.textContent = `${t('captureSaveBtn')} (${count})`;
	}
	saveBtn.disabled = count === 0;
}

function renderPlatforms() {
	const tbody = document.getElementById('platform-tbody');
	if (!tbody) return;
	const zh = getLang() === 'zh';

	const rows =
		activeFilter === 'all' ? PLATFORMS : PLATFORMS.filter((p) => p.cats.includes(activeFilter));

	tbody.innerHTML = '';
	for (const item of rows) {
		const tr = document.createElement('tr');
		const statusClass = `badge-${item.status}`;
		const statusKey =
			item.status === 'saved'
				? 'statusSaved'
				: item.status === 'inpage'
					? 'statusInpage'
					: item.status === 'partial'
						? 'statusPartial'
						: 'statusRestricted';

		const iconHtml = item.icon
			? `<img class="platform-logo" src="${item.icon}" alt="" width="18" height="18">`
			: `<span class="platform-mono-icon" aria-hidden="true">${item.name.slice(0, 1).toUpperCase()}</span>`;

		tr.innerHTML = `
			<td>
				<div class="platform-name-cell">
					${iconHtml}
					<span>${zh && item.nameZh ? item.nameZh : item.name}</span>
				</div>
			</td>
			<td>${zh ? item.outputsZh : item.outputsEn}</td>
			<td>${zh ? item.collectionsZh : item.collectionsEn}</td>
			<td><span class="badge ${statusClass}">${t(statusKey)}</span></td>
		`;
		tbody.append(tr);
	}
}

function syncClipboardState() {
	const clipBtn = document.getElementById('showcase-clip-btn');
	const activePill = document.getElementById('toolbar-active-text');
	const statsEl = document.getElementById('dl-active-stats');
	const progressFill = document.getElementById('dl-progress-fill');
	if (!clipBtn || !activePill || !statsEl || !progressFill) return;

	if (clipboardSaved) {
		clipBtn.textContent = t('clipQueued');
		activePill.textContent = t('toolbarActiveQueued');
		statsEl.textContent = t('activeStatsQueued');
		progressFill.style.width = '74%';
	} else {
		clipBtn.textContent = t('clipAction');
		activePill.textContent = t('toolbarActive');
		statsEl.textContent = t('activeStats');
		progressFill.style.width = '68%';
	}
}

export function initShowcase() {
	// macOS segmented control tabs
	const segBtns = document.querySelectorAll('.mac-seg-btn[data-pane]');
	const panes = document.querySelectorAll('.showcase-pane[data-pane]');
	for (const btn of segBtns) {
		btn.addEventListener('click', () => {
			const target = btn.getAttribute('data-pane');
			for (const b of segBtns) {
				b.setAttribute('aria-selected', b === btn ? 'true' : 'false');
			}
			for (const p of panes) {
				p.hidden = p.getAttribute('data-pane') !== target;
			}
		});
	}

	// Smart Clipboard demo button
	const clipBtn = document.getElementById('showcase-clip-btn');
	if (clipBtn) {
		clipBtn.addEventListener('click', () => {
			clipboardSaved = !clipboardSaved;
			syncClipboardState();
		});
	}

	// Grid / List toggle
	const viewBtns = document.querySelectorAll('.view-toggle .mini-btn[data-view]');
	const libGrid = document.getElementById('showcase-lib-grid');
	for (const btn of viewBtns) {
		btn.addEventListener('click', () => {
			const view = btn.getAttribute('data-view');
			if (libGrid && view) libGrid.setAttribute('data-view', view);
			for (const b of viewBtns) {
				b.setAttribute('aria-pressed', b === btn ? 'true' : 'false');
			}
		});
	}

	// Capture panel checkboxes & Save button
	for (const box of document.querySelectorAll('#showcase-capture-list input[type="checkbox"]')) {
		box.addEventListener('change', () => {
			captureSubmitted = false;
			updateCaptureCount();
		});
	}
	const captureSaveBtn = document.getElementById('showcase-capture-save');
	if (captureSaveBtn) {
		captureSaveBtn.addEventListener('click', () => {
			captureSubmitted = !captureSubmitted;
			updateCaptureCount();
		});
	}

	// Platform matrix filter buttons
	const filterBtns = document.querySelectorAll('.filter-btn[data-filter]');
	for (const btn of filterBtns) {
		btn.addEventListener('click', () => {
			const filter = btn.getAttribute('data-filter');
			if (!filter) return;
			activeFilter = filter;
			for (const b of filterBtns) {
				b.setAttribute('aria-pressed', b === btn ? 'true' : 'false');
			}
			renderPlatforms();
		});
	}

	// Install guide tabs
	const installTabs = document.querySelectorAll('.install-tab[data-install]');
	const installPanels = document.querySelectorAll('.install-panel[data-install]');
	for (const tab of installTabs) {
		tab.addEventListener('click', () => {
			const target = tab.getAttribute('data-install');
			for (const item of installTabs) {
				item.setAttribute('aria-selected', item === tab ? 'true' : 'false');
			}
			for (const panel of installPanels) {
				panel.hidden = panel.getAttribute('data-install') !== target;
			}
		});
	}

	renderLibraryCards();
	renderBrowserFavorites();
	updateCaptureCount();
	renderPlatforms();
	syncClipboardState();

	window.addEventListener('fetchy:langchange', () => {
		renderLibraryCards();
		renderBrowserFavorites();
		updateCaptureCount();
		renderPlatforms();
		syncClipboardState();
	});
}
