import assert from 'node:assert/strict';
import test from 'node:test';
import {existsSync} from 'node:fs';
import {mkdtemp, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {pathToFileURL} from 'node:url';
import vm from 'node:vm';
import {runProcess} from '../src/process.mjs';
import {captureArchivePage} from '../extension/capture-page.mjs';

const chrome = [
	process.env.FETCHY_TEST_CHROME,
	'/usr/bin/google-chrome',
	'/usr/bin/chromium',
	'/usr/bin/chromium-browser',
	'/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
].find((file) => file && existsSync(file));

function invokeArchive(href, document) {
	return vm.runInNewContext('(' + captureArchivePage.toString() + ')()', {
		URL,
		URLSearchParams,
		location: {href},
		document,
	});
}

test('YouTube /feed/playlists filters action labels and merges duplicate playlist links in unit DOM', () => {
	const links = [
		{
			href: 'https://www.youtube.com/playlist?list=PL_ALPHA',
			title: '',
			innerText: '查看完整播放列表',
			getAttribute: (name) => (name === 'href' ? '/playlist?list=PL_ALPHA' : null),
			closest: () => null,
			querySelector: () => null,
		},
		{
			href: 'https://www.youtube.com/playlist?list=PL_ALPHA',
			title: 'AI Engineering Deep Dives',
			innerText: 'AI Engineering Deep Dives',
			getAttribute: (name) =>
				name === 'href'
					? '/playlist?list=PL_ALPHA'
					: name === 'title'
						? 'AI Engineering Deep Dives'
						: null,
			closest: () => null,
			querySelector: () => null,
		},
		{
			href: 'https://www.youtube.com/playlist?list=PL_ONLY_ACTION',
			title: 'View full playlist',
			innerText: 'View full playlist',
			getAttribute: (name) =>
				name === 'href'
					? '/playlist?list=PL_ONLY_ACTION'
					: name === 'title'
						? 'View full playlist'
						: null,
			closest: () => null,
			querySelector: () => null,
		},
		{
			href: 'https://www.youtube.com/playlist?list=PL_PLAY_ALL',
			title: '',
			innerText: '全部播放',
			getAttribute: (name) => (name === 'href' ? '/playlist?list=PL_PLAY_ALL' : null),
			closest: () => null,
			querySelector: () => null,
		},
		{
			href: 'https://evil.example/playlist?list=PL_CROSS_ORIGIN',
			title: 'Cross origin',
			innerText: 'Cross origin',
			getAttribute: (name) =>
				name === 'href' ? 'https://evil.example/playlist?list=PL_CROSS_ORIGIN' : null,
			closest: () => null,
			querySelector: () => null,
		},
	];
	const browse = {
		closest: () => null,
		querySelectorAll: (sel) => (sel.includes('playlist?') ? links : []),
	};
	const doc = {
		querySelectorAll: (sel) => (sel.includes('ytd-browse') ? [browse] : []),
	};

	const result = invokeArchive('https://www.youtube.com/feed/playlists', doc);
	assert.equal(result.type, 'folders');
	assert.equal(result.complete, false);
	assert.deepEqual(
		Array.from(result.folders, (f) => ({id: f.id, name: f.name, url: f.url})),
		[
			{
				id: 'PL_ALPHA',
				name: 'AI Engineering Deep Dives',
				url: 'https://www.youtube.com/playlist?list=PL_ALPHA',
			},
			{
				id: 'PL_ONLY_ACTION',
				name: 'PL_ONLY_ACTION',
				url: 'https://www.youtube.com/playlist?list=PL_ONLY_ACTION',
			},
			{
				id: 'PL_PLAY_ALL',
				name: 'PL_PLAY_ALL',
				url: 'https://www.youtube.com/playlist?list=PL_PLAY_ALL',
			},
		],
	);
});

const ytUrl = 'https://www.youtube.com/feed/playlists';

const fixtures = [
	{
		name: 'yt-lockup-view-model extracts real title over Chinese/English action links, video counts, and thumbnails',
		html: `
			<ytd-guide-renderer>
				<a href="/playlist?list=PL_SIDEBAR">Sidebar Playlist</a>
			</ytd-guide-renderer>
			<ytd-browse hidden>
				<yt-lockup-view-model>
					<h3><a class="yt-lockup-metadata-view-model-wiz__title" href="/playlist?list=PL_HIDDEN">Hidden Stale Tab</a></h3>
				</yt-lockup-view-model>
			</ytd-browse>
			<ytd-browse page-subtype="playlists">
				<yt-lockup-view-model>
					<a class="yt-lockup-view-model-wiz__content-image" href="/watch?v=abc12345678&list=PL_LOCKUP_ZH">
						<img src="https://i.ytimg.com/vi/abc12345678/hqdefault.jpg">
						<yt-thumbnail-overlay-badge-view-model>
							<badge-shape><div class="badge-shape-wiz__text">12 个视频</div></badge-shape>
						</yt-thumbnail-overlay-badge-view-model>
					</a>
					<yt-lockup-metadata-view-model>
						<h3 class="yt-lockup-metadata-view-model-wiz__heading-reset" title="系统设计与分布式实战">
							<a class="yt-lockup-metadata-view-model-wiz__title" href="/watch?v=abc12345678&list=PL_LOCKUP_ZH">
								<span class="yt-core-attributed-string" role="text">系统设计与分布式实战</span>
							</a>
						</h3>
						<yt-content-metadata-view-model>
							<a href="/playlist?list=PL_LOCKUP_ZH">查看完整播放列表</a>
						</yt-content-metadata-view-model>
					</yt-lockup-metadata-view-model>
				</yt-lockup-view-model>
				<yt-lockup-view-model>
					<a class="yt-lockup-view-model__content-image" href="/playlist?list=PL_LOCKUP_EN">
						<img src="https://i9.ytimg.com/vi/def12345678/mqdefault.jpg">
						<yt-thumbnail-badge-view-model>
							<div class="yt-badge-shape__text">1,234 videos</div>
						</yt-thumbnail-badge-view-model>
					</a>
					<yt-lockup-metadata-view-model>
						<h3 class="yt-lockup-metadata-view-model__heading-reset">
							<a class="yt-lockup-metadata-view-model__title" href="/playlist?list=PL_LOCKUP_EN">
								<span class="yt-core-attributed-string" role="text">Shaders &amp; Graphics Talks</span>
							</a>
						</h3>
						<a href="/playlist?list=PL_LOCKUP_EN">View full playlist</a>
						<a href="/watch?v=def12345678&list=PL_LOCKUP_EN">Play all</a>
					</yt-lockup-metadata-view-model>
				</yt-lockup-view-model>
			</ytd-browse>
		`,
		expected: [
			{
				platform: 'youtube',
				id: 'PL_LOCKUP_ZH',
				name: '系统设计与分布式实战',
				url: 'https://www.youtube.com/playlist?list=PL_LOCKUP_ZH',
				total: 12,
				cover: 'https://i.ytimg.com/vi/abc12345678/hqdefault.jpg',
			},
			{
				platform: 'youtube',
				id: 'PL_LOCKUP_EN',
				name: 'Shaders & Graphics Talks',
				url: 'https://www.youtube.com/playlist?list=PL_LOCKUP_EN',
				total: 1234,
				cover: 'https://i9.ytimg.com/vi/def12345678/mqdefault.jpg',
			},
		],
	},
	{
		name: 'legacy ytd-grid-playlist-renderer, ytd-playlist-renderer, and ytd-compact-playlist-renderer',
		html: `
			<ytd-browse>
				<ytd-grid-playlist-renderer>
					<a id="thumbnail" href="/watch?v=vid00000001&list=PL_GRID">
						<img src="https://i.ytimg.com/vi/vid00000001/hqdefault.jpg">
						<div id="overlays">
							<ytd-thumbnail-overlay-side-panel-renderer>
								<yt-formatted-string>24</yt-formatted-string>
							</ytd-thumbnail-overlay-side-panel-renderer>
						</div>
					</a>
					<h3>
						<a id="video-title" title="Legacy Grid Playlist" href="/watch?v=vid00000001&list=PL_GRID">Legacy Grid Playlist</a>
					</h3>
					<yt-formatted-string id="view-more">
						<a href="/playlist?list=PL_GRID">View full playlist</a>
					</yt-formatted-string>
				</ytd-grid-playlist-renderer>

				<ytd-playlist-renderer>
					<a id="thumbnail" href="/playlist?list=PL_ROW">
						<img src="https://i.ytimg.com/vi/vid00000002/mqdefault.jpg">
						<ytd-thumbnail-overlay-side-panel-renderer>
							<yt-formatted-string>8 个视频</yt-formatted-string>
						</ytd-thumbnail-overlay-side-panel-renderer>
					</a>
					<div id="content">
						<a href="/playlist?list=PL_ROW">
							<h3><span id="video-title">Legacy Row Playlist</span></h3>
						</a>
						<a href="/playlist?list=PL_ROW">查看完整播放列表</a>
					</div>
				</ytd-playlist-renderer>

				<ytd-compact-playlist-renderer>
					<a href="/playlist?list=PL_COMPACT">
						<img src="https://i.ytimg.com/vi/vid00000003/default.jpg">
						<ytd-thumbnail-overlay-side-panel-renderer>
							<yt-formatted-string>5</yt-formatted-string>
						</ytd-thumbnail-overlay-side-panel-renderer>
					</a>
					<h3><span id="video-title">Compact List</span></h3>
					<a href="/playlist?list=PL_COMPACT">全部播放</a>
				</ytd-compact-playlist-renderer>
			</ytd-browse>
		`,
		expected: [
			{
				platform: 'youtube',
				id: 'PL_GRID',
				name: 'Legacy Grid Playlist',
				url: 'https://www.youtube.com/playlist?list=PL_GRID',
				total: 24,
				cover: 'https://i.ytimg.com/vi/vid00000001/hqdefault.jpg',
			},
			{
				platform: 'youtube',
				id: 'PL_ROW',
				name: 'Legacy Row Playlist',
				url: 'https://www.youtube.com/playlist?list=PL_ROW',
				total: 8,
				cover: 'https://i.ytimg.com/vi/vid00000002/mqdefault.jpg',
			},
			{
				platform: 'youtube',
				id: 'PL_COMPACT',
				name: 'Compact List',
				url: 'https://www.youtube.com/playlist?list=PL_COMPACT',
				total: 5,
				cover: 'https://i.ytimg.com/vi/vid00000003/default.jpg',
			},
		],
	},
	{
		name: 'deduplicates multiple links per card and merges best title, count, and thumbnail without misreading title numbers',
		html: `
			<main>
				<yt-lockup-view-model>
					<a href="/playlist?list=PL_MERGE">查看完整播放列表</a>
					<a href="/playlist?list=PL_MERGE"><img src="https://i.ytimg.com/vi/m1234567890/hqdefault.jpg"></a>
					<badge-shape><span>15 个视频</span></badge-shape>
					<h3><a href="/playlist?list=PL_MERGE">播客精选</a></h3>
					<a href="/playlist?list=PL_MERGE">Play all</a>
				</yt-lockup-view-model>
				<yt-lockup-view-model>
					<h3><a href="/playlist?list=PL_NO_COUNT">Top 10 videos of 2026</a></h3>
					<a href="/playlist?list=PL_NO_COUNT">View full playlist</a>
				</yt-lockup-view-model>
				<yt-lockup-view-model>
					<div class="title-wrapper">
						<h3><a href="/playlist?list=PL_WRAPPED_HEADING">Top 10 videos of 2026</a></h3>
					</div>
					<a href="/playlist?list=PL_WRAPPED_HEADING">View full playlist</a>
				</yt-lockup-view-model>
				<yt-lockup-view-model>
					<div class="legacy-title-wrapper">
						<span id="video-title"><a href="/playlist?list=PL_WRAPPED_ID">5 个视频精选</a></span>
					</div>
					<a href="/playlist?list=PL_WRAPPED_ID">查看完整播放列表</a>
				</yt-lockup-view-model>
			</main>
		`,
		expected: [
			{
				platform: 'youtube',
				id: 'PL_MERGE',
				name: '播客精选',
				url: 'https://www.youtube.com/playlist?list=PL_MERGE',
				total: 15,
				cover: 'https://i.ytimg.com/vi/m1234567890/hqdefault.jpg',
			},
			{
				platform: 'youtube',
				id: 'PL_NO_COUNT',
				name: 'Top 10 videos of 2026',
				url: 'https://www.youtube.com/playlist?list=PL_NO_COUNT',
			},
			{
				platform: 'youtube',
				id: 'PL_WRAPPED_HEADING',
				name: 'Top 10 videos of 2026',
				url: 'https://www.youtube.com/playlist?list=PL_WRAPPED_HEADING',
			},
			{
				platform: 'youtube',
				id: 'PL_WRAPPED_ID',
				name: '5 个视频精选',
				url: 'https://www.youtube.com/playlist?list=PL_WRAPPED_ID',
			},
		],
	},
];

test(
	'rendered YouTube /feed/playlists cards extract real titles, counts, covers, and deduplicate by list=',
	{skip: !chrome && 'Requires Chromium or FETCHY_TEST_CHROME'},
	async (t) => {
		const root = await mkdtemp(path.join(tmpdir(), 'fetchy-yt-playlists-'));
		t.after(() => rm(root, {recursive: true, force: true}));
		const page = path.join(root, 'fixture.html');
		const driver =
			'const capture=(location)=>(' +
			captureArchivePage.toString() +
			')();const results=[];' +
			'for(const html of ' +
			JSON.stringify(fixtures.map((f) => f.html)) +
			'){document.querySelector("base").href="https://www.youtube.com/";document.body.innerHTML=html;results.push(capture(new URL(' +
			JSON.stringify(ytUrl) +
			')));}document.body.replaceChildren();const data=document.createElement("pre");data.id="results";data.textContent=btoa(String.fromCharCode(...new TextEncoder().encode(JSON.stringify(results))));document.body.append(data);';
		await writeFile(
			page,
			'<!doctype html><meta charset="utf-8"><base><body><script>' + driver + '</script></body>',
		);
		const r = await runProcess(
			chrome,
			[
				'--headless',
				'--disable-gpu',
				'--disable-dev-shm-usage',
				'--disable-background-networking',
				'--no-first-run',
				...(process.platform === 'darwin' ? ['--use-mock-keychain', '--password-store=basic'] : []),
				'--user-data-dir=' + path.join(root, 'profile'),
				'--dump-dom',
				pathToFileURL(page).href,
			],
			{timeoutMs: 30000},
		);
		assert.equal(r.code, 0, r.stderr);
		const data = r.stdout.match(/<pre id="results">([A-Za-z0-9+/=]+)<\/pre>/)?.[1];
		assert.ok(data, 'browser returned fixture results');
		const results = JSON.parse(Buffer.from(data, 'base64').toString('utf8'));
		for (const [i, fixture] of fixtures.entries()) {
			const actual = results[i];
			assert.equal(actual.type, 'folders', fixture.name);
			assert.equal(actual.complete, false, fixture.name);
			assert.deepEqual(actual.folders, fixture.expected, fixture.name);
		}
	},
);

test('Finding 9 & 10: empty unhydrated /feed/playlists returns source_not_ready, explicit empty state completes, and wrapped headings never fabricate counts', () => {
	// 1. Unhydrated empty /feed/playlists returns source_not_ready so desktop/extension wait for hydration.
	const unhydratedDoc = {
		querySelector: () => null,
		querySelectorAll: () => [],
	};
	const unhydrated = invokeArchive('https://www.youtube.com/feed/playlists', unhydratedDoc);
	assert.equal(unhydrated.type, 'unsupported');
	assert.equal(unhydrated.reason, 'source_not_ready');

	// 2. Explicit empty state without loading spinner returns complete empty folders list.
	const emptyStateDoc = {
		querySelector: (sel) =>
			sel.includes('ytd-message-renderer') ? {tagName: 'YTD-MESSAGE-RENDERER'} : null,
		querySelectorAll: () => [],
	};
	const emptyState = invokeArchive('https://www.youtube.com/feed/playlists', emptyStateDoc);
	assert.equal(emptyState.type, 'folders');
	assert.equal(emptyState.complete, true);
	assert.deepEqual(Array.from(emptyState.folders), []);

	// 3. Unit DOM check: wrapper <div> containing <h3>Top 10 videos of 2026</h3> must never produce total: 10.
	const titleAnchor = {
		href: 'https://www.youtube.com/playlist?list=PL_UNIT_WRAP',
		title: 'Top 10 videos of 2026',
		innerText: 'Top 10 videos of 2026',
		getAttribute: (name) =>
			name === 'href'
				? '/playlist?list=PL_UNIT_WRAP'
				: name === 'title'
					? 'Top 10 videos of 2026'
					: null,
		closest: () => null,
		querySelector: () => null,
	};
	const heading = {
		innerText: 'Top 10 videos of 2026',
		getAttribute: () => null,
		closest: () => null,
		matches: (sel) => sel.includes('h3'),
		querySelector: () => null,
	};
	const wrapperDiv = {
		innerText: 'Top 10 videos of 2026',
		getAttribute: () => null,
		closest: () => null,
		matches: () => false,
		querySelector: (sel) => (sel.includes('h3') ? heading : null),
	};
	const card = {
		closest: () => null,
		querySelectorAll: (sel) => {
			if (sel.includes('a[href*="list="]')) return [titleAnchor];
			if (sel === 'h3') return [heading];
			if (sel === 'span,div,p') return [wrapperDiv];
			return [];
		},
		querySelector: () => null,
	};
	const browse = {
		closest: () => null,
		querySelectorAll: (sel) => (sel.includes('yt-lockup-view-model') ? [card] : []),
	};
	const wrappedDoc = {
		querySelector: () => null,
		querySelectorAll: (sel) => (sel.includes('ytd-browse') ? [browse] : []),
	};
	const wrappedRes = invokeArchive('https://www.youtube.com/feed/playlists', wrappedDoc);
	assert.equal(wrappedRes.type, 'folders');
	assert.equal(wrappedRes.folders.length, 1);
	assert.equal(wrappedRes.folders[0].name, 'Top 10 videos of 2026');
	assert.equal(wrappedRes.folders[0].total, undefined);
});
