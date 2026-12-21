import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {chmod, mkdtemp, readFile, realpath, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {fileURLToPath} from 'node:url';
import {runCollectionsCommand} from '../bin/collections.mjs';
import {NativeController} from '../native/controller.mjs';
import {startServer} from '../native/server.mjs';
import {
	COLLECTION_PLATFORMS,
	DEFAULT_MAX_BACKFILL_PAGES,
	DEFAULT_MAX_INCREMENTAL_PAGES,
	DEFAULT_MAX_TOTAL_PAGES,
	DEFAULT_SYNC_COOLDOWN_MS,
	HUMAN_DELAY_MAX_MS,
	HUMAN_DELAY_MIN_MS,
	MAX_ALLOWED_PAGES,
	clearSyncCircuitBreaker,
	deleteCollectionItemTranscript,
	exportCollectionsSnapshot,
	getCollectionItem,
	getCollectionItemTranscript,
	getSyncStatus,
	ingestCollectionPage,
	listCollectionFolders,
	parseInterceptedCollectionResponse,
	parseYoutubePlaylistUrl,
	queryCollectionItems,
	recordSyncFailure,
	sanitizeCoverUrl,
	sanitizeFolderUrl,
	saveCollectionItemTranscript,
	syncBilibiliCollections,
	syncYoutubePlaylistCollections,
	updateCollectionItemNotes,
} from '../src/library/collections.mjs';
import {COLLECTIONS_HELP, runCollectionsCommand} from '../bin/collections.mjs';
import {connectNative, requestNative} from '../native/client.mjs';
import {MessageDecoder} from '../native/protocol.mjs';
import {importLibrary} from '../src/library/index.mjs';
import {openLibrary} from '../src/library/storage.mjs';

const bridgeScript = fileURLToPath(new URL('../desktop/bridge.mjs', import.meta.url));

async function setup(t) {
	const dir = await realpath(await mkdtemp(path.join(tmpdir(), 'fy-collections-')));
	t.after(() => rm(dir, {recursive: true, force: true}));
	return {dir, root: path.join(dir, 'library')};
}

function runBridge(args, env, stdinText = null) {
	return new Promise((resolve, reject) => {
		const child = spawn(process.execPath, [bridgeScript, ...args], {
			env: {...process.env, ...env},
			stdio: [stdinText !== null ? 'pipe' : 'ignore', 'pipe', 'pipe'],
		});
		let stdout = '';
		let stderr = '';
		const timer = setTimeout(() => {
			child.kill('SIGKILL');
			reject(new Error('bridge.mjs timed out'));
		}, 10_000);
		child.stdout.on('data', (chunk) => {
			stdout += chunk.toString('utf8');
		});
		child.stderr.on('data', (chunk) => {
			stderr += chunk.toString('utf8');
		});
		child.on('error', (err) => {
			clearTimeout(timer);
			reject(err);
		});
		child.on('close', (code) => {
			clearTimeout(timer);
			resolve({code, stdout, stderr});
		});
		if (stdinText !== null) {
			child.stdin.end(stdinText);
		}
	});
}

test('openLibrary creates collections tables and indexes', async (t) => {
	const {root} = await setup(t);
	const ctx = await openLibrary({root});
	try {
		const tables = new Set(
			ctx.db
				.prepare("SELECT name FROM sqlite_master WHERE type='table'")
				.all()
				.map((r) => r.name),
		);
		assert.ok(tables.has('collection_folders'));
		assert.ok(tables.has('collection_items'));
		assert.ok(tables.has('collection_folder_items'));
		assert.ok(tables.has('collection_sync_state'));
		assert.ok(tables.has('item_transcripts'));

		const indexes = new Set(
			ctx.db
				.prepare("SELECT name FROM sqlite_master WHERE type='index'")
				.all()
				.map((r) => r.name),
		);
		assert.ok(indexes.has('collection_items_platform_updated'));
		assert.ok(indexes.has('collection_folder_items_item'));
	} finally {
		ctx.db.close();
	}

	assert.deepEqual(
		COLLECTION_PLATFORMS.map((p) => p.platform),
		['bilibili', 'xiaohongshu', 'x', 'youtube'],
	);
	assert.equal(DEFAULT_SYNC_COOLDOWN_MS, 6 * 60 * 60 * 1000);
	assert.equal(DEFAULT_MAX_INCREMENTAL_PAGES, 5);
	assert.equal(DEFAULT_MAX_BACKFILL_PAGES, 3);
	assert.equal(HUMAN_DELAY_MIN_MS, 2000);
	assert.equal(HUMAN_DELAY_MAX_MS, 5000);
});

test('sanitizeCoverUrl allows https only and strips credentials and tokens', () => {
	assert.equal(sanitizeCoverUrl('http://cdn.example.com/a.jpg'), null);
	assert.equal(sanitizeCoverUrl('javascript:alert(1)'), null);
	assert.equal(sanitizeCoverUrl('data:image/png;base64,AAA'), null);
	assert.equal(
		sanitizeCoverUrl(
			'https://user:secret@cdn.example.com/pic.jpg?token=abc&xsec_token=xyz&signature=123&w=640#frag',
		),
		'https://cdn.example.com/pic.jpg?w=640',
	);
});

test('ingestCollectionPage handles upsert, deduplication, 0-scroll anchor stop, page cap, and backfill', async (t) => {
	const {root} = await setup(t);
	const t0 = Date.parse('2026-06-01T10:00:00.000Z');

	// Page 0 with maxPages=2 -> shouldContinue=true
	const p0 = await ingestCollectionPage(
		{
			platform: 'xiaohongshu',
			folder: {
				id: 'collected',
				name: '全部收藏',
				url: 'https://www.xiaohongshu.com/user/profile/me',
				total: 6,
			},
			items: [
				{
					id: 'note-1',
					kind: 'post',
					title: 'First Note',
					author: 'Alice',
					summary: 'Summary 1',
					coverUrl: 'https://user:pass@sns-webpic-qc.xhscdn.com/1.webp?token=secret&fmt=webp',
					sourceUrl: 'https://www.xiaohongshu.com/explore/note-1?xsec_token=secret_tok',
					collectedAt: '2026-06-01T09:00:00.000Z',
				},
				{
					id: 'note-2',
					kind: 'post',
					title: 'Pure text note',
					author: 'Bob',
					summary: 'No cover here',
					coverUrl: 'http://insecure.example.com/bad.jpg',
					sourceUrl: 'https://www.xiaohongshu.com/explore/note-2',
					collectedAt: '2026-05-01T09:00:00.000Z',
				},
			],
			cursor: null,
			nextCursor: 'cursor-2',
			mode: 'incremental',
			pageIndex: 0,
			maxPages: 2,
		},
		{root, now: t0},
	);
	assert.equal(p0.ok, true);
	assert.equal(p0.added, 2);
	assert.equal(p0.updated, 0);
	assert.equal(p0.hitAnchor, false);
	assert.equal(p0.shouldContinue, true);
	assert.equal(p0.anchorId, 'note-1');

	// Verify cover sanitization and sourceUrl token stripping
	const note1 = await getCollectionItem('xiaohongshu:note-1', {root});
	assert.equal(note1.coverUrl, 'https://sns-webpic-qc.xhscdn.com/1.webp?fmt=webp');
	assert.equal(note1.sourceUrl, 'https://www.xiaohongshu.com/explore/note-1');
	assert.equal(note1.isTextOnly, false);

	const note2 = await getCollectionItem('xiaohongshu:note-2', {root});
	assert.equal(note2.coverUrl, null);
	assert.equal(note2.isTextOnly, true);

	// Page 1 hits hard page cap (pageIndex=1, maxPages=2) -> shouldContinue=false and saves backfill_cursor
	const p1 = await ingestCollectionPage(
		{
			platform: 'xiaohongshu',
			folder: {id: 'collected', name: '全部收藏', total: 6},
			items: [
				{
					id: 'note-3',
					kind: 'video',
					title: 'Third Note',
					author: 'Carol',
					coverUrl: 'https://sns-webpic-qc.xhscdn.com/3.webp',
					sourceUrl: 'https://www.xiaohongshu.com/explore/note-3',
				},
			],
			cursor: 'cursor-2',
			nextCursor: 'cursor-3',
			mode: 'incremental',
			pageIndex: 1,
			maxPages: 2,
		},
		{root, now: t0 + 1000},
	);
	assert.equal(p1.reachedPageCap, true);
	assert.equal(p1.shouldContinue, false);
	assert.equal(p1.backfillCursor, 'cursor-3');
	assert.equal(p1.backfillComplete, false);
	assert.equal(p1.anchorId, 'note-1');

	// Next incremental sync: 1 new item (note-0) + existing anchor (note-1) on page 0 -> hitAnchor=true, shouldContinue=false (0 extra scrolls!)
	const pIncremental = await ingestCollectionPage(
		{
			platform: 'xiaohongshu',
			folder: {id: 'collected', name: '全部收藏', total: 7},
			items: [
				{
					id: 'note-0',
					kind: 'post',
					title: 'Brand New Top Note',
					author: 'Dave',
					sourceUrl: 'https://www.xiaohongshu.com/explore/note-0',
				},
				{
					id: 'note-1',
					kind: 'post',
					title: 'First Note',
					author: 'Alice',
					sourceUrl: 'https://www.xiaohongshu.com/explore/note-1',
				},
			],
			cursor: null,
			nextCursor: 'cursor-ignored',
			mode: 'incremental',
			pageIndex: 0,
			maxPages: 5,
		},
		{root, now: t0 + 5000},
	);
	assert.equal(pIncremental.hitAnchor, true);
	assert.equal(pIncremental.shouldContinue, false);
	assert.equal(pIncremental.added, 1);
	assert.equal(pIncremental.updated, 1);
	assert.equal(pIncremental.anchorId, 'note-0');
	// Existing backfill cursor was preserved across the incremental anchor stop!
	assert.equal(pIncremental.backfillCursor, 'cursor-3');
	assert.equal(pIncremental.backfillComplete, false);

	// Manual backfill continues from cursor-3 and finishes (nextCursor=null)
	const pBackfill = await ingestCollectionPage(
		{
			platform: 'xiaohongshu',
			folder: {id: 'collected', name: '全部收藏', total: 7},
			items: [
				{
					id: 'note-4',
					kind: 'post',
					title: 'Old Historical Note',
					author: 'Eve',
					sourceUrl: 'https://www.xiaohongshu.com/explore/note-4',
				},
			],
			cursor: 'cursor-3',
			nextCursor: null,
			mode: 'backfill',
			pageIndex: 0,
			maxPages: 3,
		},
		{root, now: t0 + 10_000},
	);
	assert.equal(pBackfill.shouldContinue, false);
	assert.equal(pBackfill.backfillComplete, true);
	assert.equal(pBackfill.backfillCursor, null);
	assert.equal(pBackfill.anchorId, 'note-0');
	assert.equal(pBackfill.itemCount, 5);

	const listing = await listCollectionFolders({root, now: t0 + 12_000});
	const xhs = listing.platforms.find((p) => p.platform === 'xiaohongshu');
	assert.equal(xhs.status, 'ok');
	assert.equal(xhs.inCooldown, true);
	assert.equal(xhs.circuitBroken, false);
	assert.equal(xhs.totalItems, 5);
	assert.equal(xhs.folders[0].backfillComplete, true);
	assert.equal(xhs.folders[0].anchorId, 'note-0');
});

test('ingestCollectionPage trips empty_anomaly circuit breaker when page 0 is unexpectedly empty', async (t) => {
	const {root} = await setup(t);
	const t0 = Date.parse('2026-06-01T10:00:00.000Z');
	await ingestCollectionPage(
		{
			platform: 'x',
			folder: {id: 'bookmarks', name: 'Bookmarks'},
			items: [
				{
					id: '100',
					kind: 'text',
					title: 'A tweet',
					summary: 'Hello world',
					sourceUrl: 'https://x.com/alice/status/100',
				},
			],
			pageIndex: 0,
		},
		{root, now: t0},
	);

	const anomaly = await ingestCollectionPage(
		{
			platform: 'x',
			folder: {id: 'bookmarks', name: 'Bookmarks'},
			items: [],
			pageIndex: 0,
		},
		{root, now: t0 + 1000},
	);
	assert.equal(anomaly.ok, false);
	assert.equal(anomaly.anomaly, 'empty_anomaly');
	assert.equal(anomaly.circuitBroken, true);
	assert.equal(anomaly.shouldContinue, false);

	const status = await getSyncStatus({root, now: t0 + 2000});
	assert.equal(status.byPlatform.x.circuitBroken, true);
	assert.equal(status.byPlatform.x.status, 'cooldown');
	assert.equal(status.byPlatform.x.reason, 'empty_anomaly');
	assert.equal(status.byPlatform.x.inCooldown, true);

	const cleared = await clearSyncCircuitBreaker('x', {root, now: t0 + 3000});
	assert.equal(cleared.circuitBroken, false);
	assert.equal(cleared.status, 'idle');
	assert.equal(cleared.reason, null);
	assert.equal(cleared.inCooldown, false);

	// Direct recordSyncFailure for auth vs rate-limit reasons
	const authFail = await recordSyncFailure(
		'xiaohongshu',
		{reason: 'verification_required', message: 'Captcha'},
		{root, now: t0 + 4000},
	);
	assert.equal(authFail.status, 'needs_auth');
	assert.equal(authFail.circuitBroken, true);
	assert.equal(authFail.inCooldown, true);
});

test('syncBilibiliCollections performs jittered incremental sync, 0-page anchor stop, cooldown guard, and manual backfill', async (t) => {
	const {root} = await setup(t);
	let nowMs = Date.parse('2026-06-01T12:00:00.000Z');
	const delays = [];
	const pageReads = [];

	const pages = {
		1: {
			name: 'Tech Talks',
			total: 5,
			next: 2,
			items: [
				{
					id: 'BV1000000001',
					kind: 'video',
					title: 'Talk 1',
					author: 'Up1',
					coverUrl: 'https://i0.hdslb.com/1.jpg',
					savedAt: '2026-06-01T11:00:00.000Z',
				},
			],
		},
		2: {
			name: 'Tech Talks',
			total: 5,
			next: 3,
			items: [
				{
					id: 'BV1000000002',
					kind: 'video',
					title: 'Talk 2',
					author: 'Up2',
					coverUrl: 'https://i0.hdslb.com/2.jpg',
					savedAt: '2026-05-30T11:00:00.000Z',
				},
			],
		},
		3: {
			name: 'Tech Talks',
			total: 5,
			next: 4,
			items: [
				{
					id: 'BV1000000003',
					kind: 'video',
					title: 'Talk 3',
					author: 'Up3',
					savedAt: '2026-05-20T11:00:00.000Z',
				},
			],
		},
		4: {
			name: 'Tech Talks',
			total: 5,
			next: null,
			items: [
				{
					id: 'BV1000000004',
					kind: 'video',
					title: 'Talk 4',
					author: 'Up4',
					savedAt: '2026-05-10T11:00:00.000Z',
				},
			],
		},
	};

	const discoverFolders = async () => ({
		scope: 'created',
		complete: true,
		folders: [{platform: 'bilibili', id: '42', name: 'Tech Talks', total: 5}],
	});
	const readPage = async (fid, pn) => {
		pageReads.push([fid, pn]);
		return pages[pn];
	};
	const delayFn = async (ms) => {
		delays.push(ms);
	};

	// First sync capped at maxPages=2 -> reads pages 1 & 2, sleeps once with jitter in [2000, 5000]
	const first = await syncBilibiliCollections({
		root,
		now: () => nowMs,
		maxPages: 2,
		discoverFolders,
		readPage,
		delayFn,
		randomFn: () => 0.5,
	});
	assert.equal(first.ok, true);
	assert.equal(first.pagesRead, 2);
	assert.equal(first.added, 2);
	assert.deepEqual(pageReads, [
		['42', 1],
		['42', 2],
	]);
	assert.equal(delays.length, 2);
	assert.ok(delays.every((d) => d >= HUMAN_DELAY_MIN_MS && d <= HUMAN_DELAY_MAX_MS));
	assert.equal(first.folders[0].backfillCursor, '3');

	// Within 6h cooldown and force=false -> skipped with ZERO API calls!
	nowMs += 60 * 60 * 1000; // +1h
	const skipped = await syncBilibiliCollections({
		root,
		now: () => nowMs,
		discoverFolders: async () => {
			throw new Error('should not be called during cooldown');
		},
		readPage: async () => {
			throw new Error('should not be called during cooldown');
		},
		delayFn,
	});
	assert.equal(skipped.ok, false);
	assert.equal(skipped.skipped, true);
	assert.equal(skipped.reason, 'cooldown');
	assert.equal(skipped.inCooldown, true);

	// After cooldown expires -> page 1 already contains anchor BV1000000001 -> 0 extra pages!
	nowMs += DEFAULT_SYNC_COOLDOWN_MS + 1000;
	pageReads.length = 0;
	delays.length = 0;
	const second = await syncBilibiliCollections({
		root,
		now: () => nowMs,
		discoverFolders,
		readPage,
		delayFn,
	});
	assert.equal(second.ok, true);
	assert.equal(second.pagesRead, 1);
	assert.equal(second.added, 0);
	assert.deepEqual(pageReads, [['42', 1]]);
	assert.equal(delays.length, 1);
	assert.equal(second.folders[0].hitAnchor, true);

	// Manual backfill (force: true, mode: 'backfill', folderId: '42') resumes from page 3 -> page 4 and completes
	pageReads.length = 0;
	delays.length = 0;
	const backfill = await syncBilibiliCollections({
		root,
		now: () => nowMs,
		force: true,
		mode: 'backfill',
		folderId: '42',
		readPage,
		delayFn,
		randomFn: () => 0.25,
	});
	assert.equal(backfill.ok, true);
	assert.equal(backfill.pagesRead, 2);
	assert.equal(backfill.added, 2);
	assert.deepEqual(pageReads, [
		['42', 3],
		['42', 4],
	]);
	assert.equal(delays.length, 1);
	assert.equal(backfill.folders[0].backfillComplete, true);
	assert.equal(backfill.folders[0].backfillCursor, null);
});

test('syncBilibiliCollections trips circuit breaker with ZERO retries on 403/429/-101/-352/empty_anomaly', async (t) => {
	const cases = [
		{
			name: 'HTTP 403',
			error: Object.assign(new Error('403 Forbidden'), {
				code: 'access_restricted',
				httpStatus: 403,
			}),
			expectedReason: 'forbidden',
			expectedStatus: 'needs_auth',
		},
		{
			name: 'HTTP 429',
			error: Object.assign(new Error('429 Too Many Requests'), {
				code: 'rate_limited',
				httpStatus: 429,
			}),
			expectedReason: 'rate_limited',
			expectedStatus: 'cooldown',
		},
		{
			name: 'API -101',
			error: Object.assign(new Error('Not logged in'), {code: 'access_restricted', apiCode: -101}),
			expectedReason: 'login_expired',
			expectedStatus: 'needs_auth',
		},
		{
			name: 'API -352',
			error: Object.assign(new Error('Risk control'), {code: 'access_restricted', apiCode: -352}),
			expectedReason: 'verification_required',
			expectedStatus: 'needs_auth',
		},
	];

	for (const tc of cases) {
		const {root} = await setup(t);
		let calls = 0;
		const res = await syncBilibiliCollections({
			root,
			discoverFolders: async () => ({
				folders: [{id: '99', name: 'Fav', total: 10}],
			}),
			readPage: async () => {
				calls++;
				throw tc.error;
			},
			delayFn: async () => {},
		});
		assert.equal(calls, 1, `${tc.name} must not retry`);
		assert.equal(res.ok, false);
		assert.equal(res.circuitBroken, true);
		assert.equal(res.reason, tc.expectedReason);
		assert.equal(res.status, tc.expectedStatus);

		const st = await getSyncStatus({root});
		assert.equal(st.byPlatform.bilibili.circuitBroken, true);
		assert.equal(st.byPlatform.bilibili.status, tc.expectedStatus);
		assert.equal(st.byPlatform.bilibili.reason, tc.expectedReason);
	}

	// Empty anomaly during Bilibili sync
	const {root} = await setup(t);
	let pageCalls = 0;
	const anomalyRes = await syncBilibiliCollections({
		root,
		discoverFolders: async () => ({
			folders: [{id: '99', name: 'Fav', total: 25}],
		}),
		readPage: async () => {
			pageCalls++;
			return {name: 'Fav', total: 25, items: [], next: null};
		},
		delayFn: async () => {},
	});
	assert.equal(pageCalls, 1);
	assert.equal(anomalyRes.ok, false);
	assert.equal(anomalyRes.circuitBroken, true);
	assert.equal(anomalyRes.reason, 'empty_anomaly');
	assert.equal(anomalyRes.status, 'cooldown');
});

test('parseInterceptedCollectionResponse parses Xiaohongshu & X GraphQL JSON and detects risk signals', () => {
	// 1. Xiaohongshu collected notes
	const xhsBody = JSON.stringify({
		code: 0,
		success: true,
		data: {
			has_more: true,
			cursor: '664c1234',
			notes: [
				{
					note_id: 'abc12345',
					display_title: '咖啡拉花技巧',
					type: 'normal',
					user: {nickname: 'Barista'},
					cover: {url_default: 'http://sns-webpic-qc.xhscdn.com/pic1.jpg?token=dropme&w=800'},
					interact_info: {liked_count: '128'},
					xsec_token: 'MUST_NOT_LEAK',
				},
				{
					note_id: 'vid99999',
					display_title: '手冲视频',
					type: 'video',
					user: {nickname: 'Roaster'},
					cover: {url_default: 'https://sns-webpic-qc.xhscdn.com/pic2.jpg'},
				},
			],
		},
	});
	const xhsParsed = parseInterceptedCollectionResponse(
		'xiaohongshu',
		'https://edith.xiaohongshu.com/api/sns/web/v2/note/collect/page?num=30&cursor=',
		xhsBody,
	);
	assert.equal(xhsParsed.ok, true);
	assert.equal(xhsParsed.folder.id, 'collected');
	assert.equal(xhsParsed.hasMore, true);
	assert.equal(xhsParsed.nextCursor, '664c1234');
	assert.equal(xhsParsed.items.length, 2);
	assert.equal(xhsParsed.items[0].coverUrl, 'https://sns-webpic-qc.xhscdn.com/pic1.jpg?w=800');
	assert.equal(xhsParsed.items[0].sourceUrl, 'https://www.xiaohongshu.com/explore/abc12345');
	assert.equal(xhsParsed.items[1].kind, 'video');

	// Xiaohongshu board endpoint
	const xhsBoard = parseInterceptedCollectionResponse(
		'xiaohongshu',
		'https://edith.xiaohongshu.com/api/sns/web/v1/board/note?board_id=bd777',
		JSON.stringify({
			code: 0,
			data: {
				board: {id: 'bd777', name: '设计灵感', note_count: 12},
				has_more: false,
				notes: [{note_id: 'n1', display_title: 'Poster'}],
			},
		}),
	);
	assert.equal(xhsBoard.ok, true);
	assert.equal(xhsBoard.folder.id, 'bd777');
	assert.equal(xhsBoard.folder.name, '设计灵感');
	assert.equal(xhsBoard.folder.total, 12);
	assert.equal(xhsBoard.nextCursor, null);

	// Xiaohongshu risk signals
	assert.equal(
		parseInterceptedCollectionResponse(
			'xiaohongshu',
			'',
			JSON.stringify({code: -100, msg: '登录已过期'}),
		).risk,
		'login_expired',
	);
	assert.equal(
		parseInterceptedCollectionResponse(
			'xiaohongshu',
			'',
			JSON.stringify({code: 300012, msg: '安全验证'}),
		).risk,
		'verification_required',
	);
	assert.equal(
		parseInterceptedCollectionResponse('xiaohongshu', '', '{}', {status: 429}).risk,
		'rate_limited',
	);

	// 2. X Bookmarks GraphQL (pure-text tweet, video tweet, X Article, tombstone, bottom cursor)
	const xBody = JSON.stringify({
		data: {
			bookmark_timeline_v2: {
				timeline: {
					instructions: [
						{
							type: 'TimelineAddEntries',
							entries: [
								{
									entryId: 'tweet-111',
									content: {
										itemContent: {
											tweet_results: {
												result: {
													__typename: 'Tweet',
													rest_id: '111',
													core: {
														user_results: {result: {legacy: {name: 'Ada', screen_name: 'ada_dev'}}},
													},
													legacy: {
														full_text: 'Pure text insight on local-first software.',
														created_at: 'Mon Jun 01 08:00:00 +0000 2026',
													},
												},
											},
										},
									},
								},
								{
									entryId: 'tweet-222',
									content: {
										itemContent: {
											tweet_results: {
												result: {
													__typename: 'TweetWithVisibilityResults',
													tweet: {
														rest_id: '222',
														core: {
															user_results: {result: {legacy: {name: 'Bob', screen_name: 'bob'}}},
														},
														legacy: {
															full_text: 'Demo clip',
															extended_entities: {
																media: [
																	{
																		type: 'video',
																		media_url_https: 'https://pbs.twimg.com/thumb.jpg',
																	},
																],
															},
														},
													},
												},
											},
										},
									},
								},
								{
									entryId: 'tweet-333',
									content: {
										itemContent: {
											tweet_results: {
												result: {
													__typename: 'Tweet',
													rest_id: '333',
													core: {
														user_results: {result: {legacy: {name: 'Carol', screen_name: 'carol'}}},
													},
													article: {
														article_results: {
															result: {
																title: 'Deep Dive Article',
																preview_text: 'Long-form overview...',
																cover_media: {
																	media_info: {
																		original_img_url: 'https://pbs.twimg.com/article.jpg',
																	},
																},
															},
														},
													},
													legacy: {full_text: 'https://t.co/xyz'},
												},
											},
										},
									},
								},
								{
									entryId: 'tweet-deleted',
									content: {
										itemContent: {
											tweet_results: {result: {__typename: 'TweetTombstone'}},
										},
									},
								},
								{
									entryId: 'cursor-bottom-1',
									content: {
										entryType: 'TimelineTimelineCursor',
										cursorType: 'Bottom',
										value: 'HBg123',
									},
								},
							],
						},
					],
				},
			},
		},
	});
	const xParsed = parseInterceptedCollectionResponse(
		'x',
		'https://x.com/i/api/graphql/abc123/Bookmarks?variables=%7B%7D',
		xBody,
	);
	assert.equal(xParsed.ok, true);
	assert.equal(xParsed.folder.id, 'bookmarks');
	assert.equal(xParsed.items.length, 3);
	assert.equal(xParsed.items[0].kind, 'text');
	assert.equal(xParsed.items[0].coverUrl, null);
	assert.equal(xParsed.items[0].sourceUrl, 'https://x.com/ada_dev/status/111');
	assert.equal(xParsed.items[1].kind, 'video');
	assert.equal(xParsed.items[1].coverUrl, 'https://pbs.twimg.com/thumb.jpg');
	assert.equal(xParsed.items[2].kind, 'article');
	assert.equal(xParsed.items[2].title, 'Deep Dive Article');
	assert.equal(xParsed.hasMore, true);
	assert.equal(xParsed.nextCursor, 'HBg123');

	// X risk signals
	assert.equal(
		parseInterceptedCollectionResponse(
			'x',
			'',
			JSON.stringify({errors: [{code: 88, message: 'Rate limit exceeded'}]}),
		).risk,
		'rate_limited',
	);
	assert.equal(
		parseInterceptedCollectionResponse(
			'x',
			'',
			JSON.stringify({errors: [{code: 326, message: 'Account locked'}]}),
		).risk,
		'verification_required',
	);
	assert.equal(
		parseInterceptedCollectionResponse('x', '', '<html>Please complete captcha verify</html>').risk,
		'verification_required',
	);
});

test('userNotes, userTags, search filters, scope=recent, and works archived cross-join', async (t) => {
	const {root} = await setup(t);
	const now = Date.parse('2026-06-10T12:00:00.000Z');
	const oldTime = Date.parse('2026-05-01T12:00:00.000Z');

	await ingestCollectionPage(
		{
			platform: 'x',
			folder: {id: 'bookmarks', name: 'Bookmarks'},
			items: [
				{
					id: '9001',
					kind: 'text',
					title: 'SQLite FTS tips',
					author: 'Ada (@ada)',
					summary: 'Use WAL and indexed lookups.',
					sourceUrl: 'https://x.com/ada/status/9001',
					collectedAt: '2026-06-09T12:00:00.000Z',
				},
			],
			pageIndex: 0,
		},
		{root, now},
	);
	await ingestCollectionPage(
		{
			platform: 'x',
			folder: {id: 'bookmarks', name: 'Bookmarks'},
			items: [
				{
					id: '9002',
					kind: 'article',
					title: 'Old Archived Post',
					author: 'Grace',
					summary: 'Ancient history',
					sourceUrl: 'https://x.com/grace/status/9002',
					collectedAt: '2026-05-01T10:00:00.000Z',
				},
			],
			mode: 'backfill',
			pageIndex: 0,
		},
		{root, now: oldTime},
	);

	// Update notes & tags on 9001
	const updated = await updateCollectionItemNotes(
		'x:9001',
		{userNotes: 'Read before designing cache layer', userTags: ['  SQLite ', 'db', 'sqlite', '']},
		{root, now: now + 1000},
	);
	assert.equal(updated.userNotes, 'Read before designing cache layer');
	assert.deepEqual(updated.userTags, ['SQLite', 'db']);
	assert.equal(updated.isTextOnly, true);

	await assert.rejects(updateCollectionItemNotes('x:missing', {userNotes: 'hi'}, {root}), {
		code: 'not_found',
	});

	// Search by userNotes and tag
	const byNote = await queryCollectionItems({query: 'cache layer'}, {root, now});
	assert.equal(byNote.total, 1);
	assert.equal(byNote.items[0].key, 'x:9001');

	const byTag = await queryCollectionItems({tag: 'sqlite'}, {root, now});
	assert.equal(byTag.total, 1);
	assert.equal(byTag.items[0].key, 'x:9001');

	// Scope recent (last 7 days) excludes 9002 (seen & collected May 1)
	const recent = await queryCollectionItems({scope: 'recent'}, {root, now});
	assert.equal(recent.total, 1);
	assert.equal(recent.items[0].key, 'x:9001');

	// Archive x:9002 into works table using importLibrary
	await importLibrary(
		{
			version: 1,
			items: [
				{
					platform: 'x',
					id: '9002',
					sourceUrl: 'https://x.com/grace/status/9002',
					title: 'Old Archived Post',
					author: 'Grace',
					body: 'Full offline body text preserved in SQLite.',
					bodyComplete: true,
				},
			],
		},
		{root},
	);

	const archivedOnly = await queryCollectionItems({archivedOnly: true}, {root, now});
	assert.equal(archivedOnly.total, 1);
	assert.equal(archivedOnly.items[0].key, 'x:9002');
	assert.equal(archivedOnly.items[0].archived, true);
	assert.ok(archivedOnly.items[0].archivedFilepath);
	assert.ok(archivedOnly.items[0].archivedPrimaryFile);

	const detail = await getCollectionItem('x:9002', {root});
	assert.equal(detail.archived, true);
	assert.equal(detail.archivedBody, 'Full offline body text preserved in SQLite.');
	assert.equal(detail.archivedTitle, 'Old Archived Post');
	assert.equal(detail.archivedAuthor, 'Grace');
	assert.deepEqual(detail.folders, [{key: 'x:bookmarks', name: 'Bookmarks'}]);
});

test('NativeController, LibraryBridge, and desktop/bridge.mjs wire all 10 collections RPCs and broadcast state', async (t) => {
	const {dir} = await setup(t);
	const events = [];

	const controller = new NativeController({
		directory: dir,
		engineOptions: {
			discoverFolders: async () => ({
				folders: [{platform: 'bilibili', id: '7', name: 'Watch Later', total: 1}],
			}),
			readPage: async () => ({
				name: 'Watch Later',
				total: 1,
				next: null,
				items: [
					{
						id: 'BV1777777777',
						kind: 'video',
						title: 'Bili Video',
						author: 'Creator',
						coverUrl: 'https://i0.hdslb.com/cover.jpg',
						sourceUrl: 'https://www.bilibili.com/video/BV1777777777/',
					},
				],
			}),
			delayFn: async () => {},
		},
	});
	await controller.initialize();
	t.after(() => controller.close());

	controller.on('collectionsState', (state) => events.push(state));

	const hello = await controller.request('hello', {});
	assert.equal(hello.capabilities.collections, true);

	// 1. collectionsSyncBilibili
	const synced = await controller.request('collectionsSyncBilibili', {});
	assert.equal(synced.ok, true);
	assert.equal(synced.added, 1);

	// 2. collectionsIngestPage (direct + rawBody)
	const ingested = await controller.request('collectionsIngestPage', {
		platform: 'x',
		folder: {id: 'bookmarks', name: 'Bookmarks'},
		items: [
			{
				id: '555',
				kind: 'text',
				title: 'RPC Tweet',
				summary: 'Sent via RPC',
				sourceUrl: 'https://x.com/dev/status/555',
			},
		],
		pageIndex: 0,
	});
	assert.equal(ingested.ok, true);
	assert.equal(ingested.added, 1);

	// 3. collectionsList
	const list = await controller.request('collectionsList', {});
	assert.equal(list.totalItems, 2);

	// 4. collectionsQuery
	const queried = await controller.request('collectionsQuery', {platform: 'bilibili'});
	assert.equal(queried.total, 1);
	assert.equal(queried.items[0].key, 'bilibili:BV1777777777');

	// 5. collectionsUpdateNotes
	const noted = await controller.request('collectionsUpdateNotes', {
		key: 'x:555',
		userNotes: 'Important ref',
		userTags: ['rpc'],
	});
	assert.equal(noted.userNotes, 'Important ref');
	assert.deepEqual(noted.userTags, ['rpc']);

	// 6. collectionsGet
	const fetched = await controller.request('collectionsGet', {key: 'x:555'});
	assert.equal(fetched.userNotes, 'Important ref');

	// 7. collectionsRecordFailure & 8. collectionsSyncStatus & 9. collectionsResetStatus
	const failed = await controller.request('collectionsRecordFailure', {
		platform: 'xiaohongshu',
		reason: 'login_expired',
		message: 'Cookie expired',
	});
	assert.equal(failed.status, 'needs_auth');
	assert.equal(failed.circuitBroken, true);

	const status = await controller.request('collectionsSyncStatus', {});
	assert.equal(status.byPlatform.xiaohongshu.circuitBroken, true);

	const reset = await controller.request('collectionsResetStatus', {platform: 'xiaohongshu'});
	assert.equal(reset.circuitBroken, false);
	assert.equal(reset.status, 'idle');

	// 10. collectionsDownloadItem delegates to startUrlDownload with item's sourceUrl
	const delegated = [];
	controller.library.startUrlDownload = async (params) => {
		delegated.push(params);
		return {id: 'url::test', sourceUrl: params.url, status: 'running'};
	};
	const dl = await controller.request('collectionsDownloadItem', {key: 'bilibili:BV1777777777'});
	assert.equal(dl.sourceUrl, 'https://www.bilibili.com/video/BV1777777777/');
	assert.equal(delegated.length, 1);
	assert.equal(delegated[0].title, 'Bili Video');

	// Verify collectionsState broadcasts fired
	await new Promise((r) => setTimeout(r, 30));
	assert.ok(events.length >= 3);

	// Verify desktop/bridge.mjs round-trip over Unix socket for collections-* commands
	const server = await startServer(controller, path.join(dir, 'bridge.sock'));
	t.after(() => server.close());
	const env = {FETCHY_DATA_DIR: dir};

	const listCli = await runBridge(['collections-list'], env);
	assert.equal(listCli.code, 0, listCli.stderr);
	assert.equal(JSON.parse(listCli.stdout).totalItems, 2);

	const queryCli = await runBridge(['collections-query', 'RPC', 'x'], env);
	assert.equal(queryCli.code, 0, queryCli.stderr);
	assert.equal(JSON.parse(queryCli.stdout).items[0].key, 'x:555');

	const getCli = await runBridge(['collections-get', 'x:555'], env);
	assert.equal(getCli.code, 0, getCli.stderr);
	assert.equal(JSON.parse(getCli.stdout).userNotes, 'Important ref');

	const notesCli = await runBridge(
		['collections-notes', 'x:555'],
		env,
		JSON.stringify({userNotes: 'Updated via bridge', userTags: ['bridge']}),
	);
	assert.equal(notesCli.code, 0, notesCli.stderr);
	assert.equal(JSON.parse(notesCli.stdout).userNotes, 'Updated via bridge');

	const statusCli = await runBridge(['collections-status'], env);
	assert.equal(statusCli.code, 0, statusCli.stderr);
	assert.equal(JSON.parse(statusCli.stdout).byPlatform.bilibili.status, 'ok');

	const failCli = await runBridge(['collections-fail', 'x', 'rate_limited', '429'], env);
	assert.equal(failCli.code, 0, failCli.stderr);
	assert.equal(JSON.parse(failCli.stdout).circuitBroken, true);

	const resetCli = await runBridge(['collections-reset', 'x'], env);
	assert.equal(resetCli.code, 0, resetCli.stderr);
	assert.equal(JSON.parse(resetCli.stdout).circuitBroken, false);

	const downloadCli = await runBridge(['collections-download', 'bilibili:BV1777777777'], env);
	assert.equal(downloadCli.code, 0, downloadCli.stderr);
	assert.equal(
		JSON.parse(downloadCli.stdout).sourceUrl,
		'https://www.bilibili.com/video/BV1777777777/',
	);
});

test('signed URLs, cookies, and auth tokens cannot survive SQLite persistence or rawMeta', async (t) => {
	const {root} = await setup(t);
	const t0 = Date.parse('2026-06-15T10:00:00.000Z');

	const cleanedCover = sanitizeCoverUrl(
		'https://cdn.example.com/img.jpg?X-Goog-Signature=goog123&wsSecret=ws456&wsTime=99999&SESSDATA=sdata&bili_jct=jct1&auth_token=at1&ct0=ct0val&web_session=wsess&expires=1700000000&policy=pol1&key-pair-id=kp1&x-amz-signature=amz1&w=640',
	);
	assert.equal(cleanedCover, 'https://cdn.example.com/img.jpg?w=640');

	await ingestCollectionPage(
		{
			platform: 'xiaohongshu',
			folder: {
				id: 'collected',
				name: '全部收藏',
				url: 'https://www.xiaohongshu.com/user/profile/123?tab=collect&subTab=note&SESSDATA=leak&xsec_token=tok',
			},
			items: [
				{
					id: 'sec-1',
					kind: 'post',
					title: 'Sanitization Test',
					author: 'Tester',
					summary: 'Normal summary',
					coverUrl:
						'https://cdn.example.com/pic.webp?X-Goog-Signature=sigA&wsSecret=secB&wsTime=12345&SESSDATA=cookieC&fmt=webp',
					sourceUrl: 'https://www.xiaohongshu.com/explore/sec-1?xsec_token=tok1&SESSDATA=cookieD',
					rawMeta: {
						safeNumber: 42,
						nested: {
							ok: 'keep-me',
							signedUrl:
								'https://storage.googleapis.com/bucket/a.jpg?X-Goog-Signature=secretSig&wsSecret=mySecret&wsTime=8888&w=320',
							cookieHeader: 'SESSDATA=raw_cookie; bili_jct=jct_secret',
							bearerVal: 'Bearer super_secret_bearer_token_12345',
							auth_token: 'drop-key',
							ct0: 'drop-ct0',
							web_session: 'drop-websess',
							bili_jct: 'drop-jct',
							SESSDATA: 'drop-sessdata',
						},
						urls: [
							'https://cdn.example.com/v.mp4?wsSecret=dropMe&wsTime=111&q=720',
							'SESSDATA=drop_array_cookie',
						],
					},
				},
			],
			pageIndex: 0,
		},
		{root, now: t0},
	);

	// Verify raw SQLite columns directly contain ZERO secrets
	const ctx = await openLibrary({root});
	try {
		const row = ctx.db
			.prepare('SELECT * FROM collection_items WHERE key = ?')
			.get('xiaohongshu:sec-1');
		const serialized = JSON.stringify(row);
		for (const forbidden of [
			'X-Goog-Signature',
			'secretSig',
			'wsSecret',
			'mySecret',
			'wsTime',
			'SESSDATA',
			'bili_jct',
			'auth_token',
			'ct0',
			'web_session',
			'xsec_token',
			'super_secret_bearer',
			'raw_cookie',
		]) {
			assert.equal(
				serialized.includes(forbidden),
				false,
				`SQLite row must not contain ${forbidden}: ${serialized}`,
			);
		}
	} finally {
		ctx.db.close();
	}

	const item = await getCollectionItem('xiaohongshu:sec-1', {root});
	assert.equal(item.coverUrl, 'https://cdn.example.com/pic.webp?fmt=webp');
	assert.equal(item.rawMeta.safeNumber, 42);
	assert.equal(item.rawMeta.nested.ok, 'keep-me');
	assert.equal(item.rawMeta.nested.signedUrl, 'https://storage.googleapis.com/bucket/a.jpg?w=320');
	assert.equal(item.rawMeta.nested.cookieHeader, undefined);
	assert.equal(item.rawMeta.nested.bearerVal, undefined);
	assert.deepEqual(item.rawMeta.urls, ['https://cdn.example.com/v.mp4?q=720']);
});

test('sanitizeFolderUrl preserves XHS tab/subTab & Bilibili fid; DOM hasMore synthesizes cursor; backfill resumeCursor does not regress', async (t) => {
	assert.equal(
		sanitizeFolderUrl(
			'https://www.xiaohongshu.com/user/profile/5f123?tab=collect&subTab=note&xsec_token=SECRET&utm_source=web',
			'xiaohongshu',
		),
		'https://www.xiaohongshu.com/user/profile/5f123?tab=collect&subTab=note',
	);
	assert.equal(
		sanitizeFolderUrl(
			'https://space.bilibili.com/99/favlist?fid=45678&SESSDATA=SECRET&spm_id_from=333',
			'bilibili',
		),
		'https://space.bilibili.com/99/favlist?fid=45678',
	);

	const {root} = await setup(t);
	const t0 = Date.parse('2026-06-16T10:00:00.000Z');

	// DOM fallback page with hasMore=true and nextCursor=null synthesizes cursor and does NOT mark backfillComplete
	const dom0 = await ingestCollectionPage(
		{
			platform: 'xiaohongshu',
			folder: {
				id: 'collected',
				name: '全部收藏',
				url: 'https://www.xiaohongshu.com/user/profile/5f123?tab=collect&subTab=note',
			},
			items: [
				{
					id: 'd1',
					kind: 'post',
					title: 'DOM 1',
					sourceUrl: 'https://www.xiaohongshu.com/explore/d1',
				},
			],
			hasMore: true,
			nextCursor: null,
			mode: 'incremental',
			pageIndex: 0,
			maxPages: 1,
		},
		{root, now: t0},
	);
	assert.equal(dom0.ok, true);
	assert.equal(dom0.nextCursor, 'dom:page-1');
	assert.equal(dom0.backfillCursor, 'dom:page-1');
	assert.equal(dom0.backfillComplete, false);

	// Backfill fast-forwarding an already-seen page with resumeCursor preserves saved backfillCursor
	const ff = await ingestCollectionPage(
		{
			platform: 'xiaohongshu',
			folder: {id: 'collected', name: '全部收藏'},
			items: [
				{
					id: 'd1',
					kind: 'post',
					title: 'DOM 1',
					sourceUrl: 'https://www.xiaohongshu.com/explore/d1',
				},
			],
			cursor: 'dom:page-1',
			resumeCursor: 'dom:page-1',
			nextCursor: 'earlier-cursor',
			mode: 'backfill',
			pageIndex: 0,
			maxPages: 3,
		},
		{root, now: t0 + 1000},
	);
	assert.equal(ff.ok, true);
	assert.equal(ff.added, 0);
	assert.equal(ff.updated, 1);
	assert.equal(ff.backfillCursor, 'dom:page-1');
	assert.equal(ff.backfillComplete, false);

	// Preserved folder URL retains tab & subTab
	const listed = await listCollectionFolders({root, platform: 'xiaohongshu', now: t0 + 2000});
	assert.equal(
		listed.platforms[0].folders[0].url,
		'https://www.xiaohongshu.com/user/profile/5f123?tab=collect&subTab=note',
	);
});

test('collectionsIngestPage RPC routes rawBody through parseInterceptedCollectionResponse (X 220/403, bookmark_folder_timeline, XHS ignored metadata)', async (t) => {
	const {dir} = await setup(t);
	const controller = new NativeController({directory: dir});
	await controller.initialize();
	t.after(() => controller.close());

	// 1. X bookmark_folder_timeline via rawBody + interceptedUrl + httpStatus
	const xFolderBody = JSON.stringify({
		data: {
			bookmark_folder_timeline: {
				name: 'Systems',
				timeline: {
					instructions: [
						{
							type: 'TimelineAddEntries',
							entries: [
								{
									entryId: 'tweet-701',
									content: {
										itemContent: {
											tweet_results: {
												result: {
													__typename: 'Tweet',
													rest_id: '701',
													core: {
														user_results: {result: {legacy: {name: 'Lin', screen_name: 'lin_sys'}}},
													},
													legacy: {full_text: 'Kernel scheduling note'},
												},
											},
										},
									},
								},
							],
						},
					],
				},
			},
		},
	});
	const res1 = await controller.request('collectionsIngestPage', {
		platform: 'x',
		rawBody: xFolderBody,
		interceptedUrl:
			'https://x.com/i/api/graphql/xyz/BookmarkFolderTimeline?variables=%7B%22folder_id%22%3A%22fld_9%22%7D',
		httpStatus: 200,
		mode: 'incremental',
		pageIndex: 0,
	});
	assert.equal(res1.ok, true);
	assert.equal(res1.folderKey, 'x:fld_9');
	assert.equal(res1.added, 1);

	// 2. XHS board-list metadata response without notes is ignored cleanly (no empty_anomaly)
	const xhsMeta = await controller.request('collectionsIngestPage', {
		platform: 'xiaohongshu',
		rawBody: JSON.stringify({code: 0, success: true, data: {boards: [{id: 'b1', name: 'A'}]}}),
		interceptedUrl: 'https://edith.xiaohongshu.com/api/sns/web/v1/board/user',
		httpStatus: 200,
		pageIndex: 0,
	});
	assert.equal(xhsMeta.ok, true);
	assert.equal(xhsMeta.ignored, true);
	assert.equal(xhsMeta.circuitBroken, false);

	// 3. X error code 220 triggers recordSyncFailure & circuit breaker
	const xErr220 = await controller.request('collectionsIngestPage', {
		platform: 'x',
		rawBody: JSON.stringify({errors: [{code: 220, message: 'Credentials do not allow access'}]}),
		interceptedUrl: 'https://x.com/i/api/graphql/xyz/Bookmarks',
		httpStatus: 200,
		pageIndex: 0,
	});
	assert.equal(xErr220.ok, false);
	assert.equal(xErr220.circuitBroken, true);
	assert.equal(xErr220.reason, 'forbidden');

	const st = await controller.request('collectionsSyncStatus', {});
	assert.equal(st.byPlatform.x.circuitBroken, true);
	assert.equal(st.byPlatform.x.status, 'needs_auth');
});

test('circuit breaker race never lets an earlier sync clear a newer 429 breaker', async (t) => {
	const {root} = await setup(t);
	let nowMs = Date.parse('2026-06-17T10:00:00.000Z');

	// Race during syncBilibiliCollections: sync starts at t0, 429 trips at t0+500 while page is in flight, sync finishes at t0+1000
	let releasePage;
	const pageReady = new Promise((resolve) => {
		releasePage = resolve;
	});
	let startedRead;
	const readStarted = new Promise((resolve) => {
		startedRead = resolve;
	});

	const syncPromise = syncBilibiliCollections({
		root,
		now: () => nowMs,
		discoverFolders: async () => ({folders: [{id: '10', name: 'Fav', total: 1}]}),
		readPage: async () => {
			startedRead();
			await pageReady;
			return {
				name: 'Fav',
				total: 1,
				next: null,
				items: [{id: 'BV1race00001', kind: 'video', title: 'Race Video'}],
			};
		},
		delayFn: async () => {},
	});

	await readStarted;
	nowMs += 500;
	await recordSyncFailure(
		'bilibili',
		{reason: 'rate_limited', message: 'HTTP 429 during concurrent run'},
		{root, now: nowMs},
	);
	nowMs += 500;
	releasePage();

	const syncRes = await syncPromise;
	assert.equal(syncRes.ok, false);
	assert.equal(syncRes.circuitBroken, true);
	assert.equal(syncRes.reason, 'rate_limited');

	const statusAfter = await getSyncStatus({root, now: nowMs + 100});
	assert.equal(statusAfter.byPlatform.bilibili.circuitBroken, true);
	assert.equal(statusAfter.byPlatform.bilibili.status, 'cooldown');
	assert.equal(statusAfter.byPlatform.bilibili.reason, 'rate_limited');

	// Also verify direct ingestCollectionPage started before the breaker cannot clear it
	const staleIngest = await ingestCollectionPage(
		{
			platform: 'bilibili',
			folder: {id: '10', name: 'Fav'},
			items: [{id: 'BV1race00002', kind: 'video', title: 'Late Page'}],
			syncStartedAt: new Date(Date.parse('2026-06-17T10:00:00.000Z')).toISOString(),
			pageIndex: 0,
		},
		{root, now: nowMs + 200},
	);
	assert.equal(staleIngest.ok, false);
	assert.equal(staleIngest.circuitBroken, true);
	assert.equal(
		(await getSyncStatus({root, now: nowMs + 300})).byPlatform.bilibili.circuitBroken,
		true,
	);
});

test('syncBilibiliCollections clamps maxPages, enforces maxTotalPages across folders, and jitters after discovery', async (t) => {
	const {root} = await setup(t);
	const delays = [];
	const calls = [];
	assert.equal(MAX_ALLOWED_PAGES, 10);
	assert.equal(DEFAULT_MAX_TOTAL_PAGES, 10);

	const res = await syncBilibiliCollections({
		root,
		maxPages: 99,
		maxTotalPages: 4,
		discoverFolders: async () => {
			calls.push('discover');
			return {
				folders: [
					{id: '1', name: 'F1', total: 20},
					{id: '2', name: 'F2', total: 20},
					{id: '3', name: 'F3', total: 20},
				],
			};
		},
		readPage: async (fid, pn) => {
			calls.push(`page:${fid}:${pn}`);
			return {
				name: `F${fid}`,
				total: 20,
				next: pn < 2 ? pn + 1 : null,
				items: [{id: `BV1f${fid}p${pn}0000`, kind: 'video', title: `F${fid} P${pn}`}],
			};
		},
		delayFn: async (ms) => {
			delays.push(ms);
			calls.push('delay');
		},
		randomFn: () => 0.5,
	});

	assert.equal(res.ok, true);
	assert.equal(res.pagesRead, 4);
	assert.equal(res.reachedTotalPageBudget, true);
	// Breadth-first round-robin: Discovery -> F1 P1 -> F2 P1 -> F3 P1 -> F1 P2 (reaches total budget 4)
	assert.deepEqual(calls, [
		'discover',
		'delay',
		'page:1:1',
		'delay',
		'page:2:1',
		'delay',
		'page:3:1',
		'delay',
		'page:1:2',
	]);
	assert.equal(delays.length, 4);
	assert.ok(delays.every((d) => d >= HUMAN_DELAY_MIN_MS && d <= HUMAN_DELAY_MAX_MS));
});

test('Unix socket handles 60-item large payload under 512 KiB frame limit and pushes nested collectionsState', async (t) => {
	const {dir} = await setup(t);
	const controller = new NativeController({directory: dir});
	await controller.initialize();
	t.after(() => controller.close());

	const socketPath = path.join(dir, 'bridge.sock');
	const server = await startServer(controller, socketPath);
	t.after(() => server.close());

	// Subscribe to real Unix socket push frames
	const subscriber = await connectNative(dir);
	t.after(() => subscriber.destroy());
	const decoder = new MessageDecoder();
	subscriber.pipe(decoder);
	const pushFrames = [];
	decoder.on('data', (msg) => pushFrames.push(msg));

	// Seed 60 items each with a 4 KiB Chinese summary (~720 KiB raw UTF-8 > 512 KiB socket limit!)
	// plus 220 extra items to also verify boundedRows truncation + nextOffset over the socket.
	const bigSummary = '深'.repeat(4000);
	const bigTitle = '标'.repeat(300);
	const makeBatch = (start, count) =>
		Array.from({length: count}, (_, i) => ({
			id: `big-${String(start + i).padStart(3, '0')}`,
			kind: 'article',
			title: `${bigTitle} ${start + i}`,
			author: 'Author',
			summary: bigSummary,
			sourceUrl: `https://x.com/u/status/${1000 + start + i}`,
		}));

	// Seed 260 items directly into SQLite (4 KiB multi-byte summary each)
	await ingestCollectionPage(
		{
			platform: 'x',
			folder: {id: 'bookmarks', name: 'Bookmarks'},
			items: makeBatch(0, 250),
			pageIndex: 0,
		},
		{root: path.join(dir, 'library')},
	);

	// Also ingest 10 items via real Unix socket to verify live state push carrying nested collectionsState
	const ingested = await requestNative(
		'collectionsIngestPage',
		{
			platform: 'x',
			folder: {id: 'bookmarks', name: 'Bookmarks'},
			items: makeBatch(250, 10),
			mode: 'backfill',
			pageIndex: 0,
		},
		{directory: dir},
	);
	assert.equal(ingested.ok, true);
	assert.equal(ingested.added, 10);

	// Query 60 items over real Unix socket — raw DB rows are >720 KiB, response MUST stay under 512 KiB frame limit!
	const page60 = await requestNative('collectionsQuery', {limit: 60, offset: 0}, {directory: dir});
	assert.equal(page60.total, 260);
	assert.ok(page60.items.length > 0 && page60.items.length <= 60);
	assert.ok(Buffer.byteLength(JSON.stringify(page60)) < 512 * 1024);
	assert.ok(page60.items[0].summary.length <= 605);

	// Query 260 items over real Unix socket — MUST hit 320 KiB byte budget and return truncated: true + nextOffset
	const bigPage = await requestNative(
		'collectionsQuery',
		{limit: 260, offset: 0},
		{directory: dir},
	);
	assert.equal(bigPage.total, 260);
	assert.equal(bigPage.truncated, true);
	assert.equal(bigPage.nextOffset, bigPage.items.length);
	assert.ok(bigPage.items.length < 260);
	assert.ok(Buffer.byteLength(JSON.stringify(bigPage)) < 512 * 1024);

	const followPage = await requestNative(
		'collectionsQuery',
		{limit: 20, offset: bigPage.nextOffset},
		{directory: dir},
	);
	assert.equal(followPage.items.length, 20);
	assert.notEqual(followPage.items[0].key, bigPage.items[0].key);

	// Verify real Unix socket push event carried nested state.collectionsState
	await new Promise((r) => setTimeout(r, 60));
	assert.ok(
		pushFrames.some(
			(f) => f.event === 'state' && f.state && f.state.collectionsState?.totalItems === 260,
		),
		`expected socket state event with nested collectionsState, got ${JSON.stringify(pushFrames.map((f) => Object.keys(f.state ?? {})))}`,
	);
});

test('detects non-zero empty page, all-invalid item batch, and empty Bilibili folder discovery anomalies', async (t) => {
	const {root} = await setup(t);
	const t0 = Date.parse('2026-06-18T10:00:00.000Z');

	// Seed page 0 with nextCursor
	await ingestCollectionPage(
		{
			platform: 'x',
			folder: {id: 'bookmarks', name: 'Bookmarks', total: 10},
			items: [{id: '1', kind: 'text', title: 'Item 1', sourceUrl: 'https://x.com/a/status/1'}],
			nextCursor: 'c2',
			pageIndex: 0,
		},
		{root, now: t0},
	);

	// 1. Non-zero page unexpectedly empty when cursor was followed
	const emptyPage1 = await ingestCollectionPage(
		{
			platform: 'x',
			folder: {id: 'bookmarks', name: 'Bookmarks', total: 10},
			items: [],
			cursor: 'c2',
			pageIndex: 1,
		},
		{root, now: t0 + 1000},
	);
	assert.equal(emptyPage1.ok, false);
	assert.equal(emptyPage1.anomaly, 'empty_anomaly');
	assert.equal(emptyPage1.circuitBroken, true);

	await clearSyncCircuitBreaker('x', {root, now: t0 + 2000});

	// 2. All-invalid item batch (non-empty items, 0 valid items parsed)
	const allInvalid = await ingestCollectionPage(
		{
			platform: 'x',
			folder: {id: 'bookmarks', name: 'Bookmarks'},
			items: [{id: ''}, {title: 'missing id'}, null],
			pageIndex: 0,
		},
		{root, now: t0 + 3000},
	);
	assert.equal(allInvalid.ok, false);
	assert.equal(allInvalid.anomaly, 'empty_anomaly');
	assert.equal(allInvalid.circuitBroken, true);
	assert.equal(allInvalid.skipped, 3);

	// 3. Empty Bilibili folder discovery when previously synced folders existed
	await syncBilibiliCollections({
		root,
		now: t0,
		discoverFolders: async () => ({folders: [{id: '55', name: 'Saved', total: 1}]}),
		readPage: async () => ({
			name: 'Saved',
			total: 1,
			next: null,
			items: [{id: 'BV1555555555', kind: 'video', title: 'V1'}],
		}),
		delayFn: async () => {},
	});
	const emptyDiscovery = await syncBilibiliCollections({
		root,
		force: true,
		now: t0 + 10_000,
		discoverFolders: async () => ({folders: []}),
		readPage: async () => {
			throw new Error('must not read pages');
		},
		delayFn: async () => {},
	});
	assert.equal(emptyDiscovery.ok, false);
	assert.equal(emptyDiscovery.anomaly, 'empty_anomaly');
	assert.equal(emptyDiscovery.circuitBroken, true);
});

test('item_transcripts CRUD, getCollectionItem attachment, and legacy read-only DB compatibility', async (t) => {
	const {root} = await setup(t);
	const t0 = Date.parse('2026-07-01T10:00:00.000Z');

	await ingestCollectionPage(
		{
			platform: 'bilibili',
			folder: {id: '101', name: 'Talks'},
			items: [
				{
					id: 'BV1tr0000001',
					kind: 'video',
					title: 'Transcript Target',
					author: 'Speaker',
					sourceUrl: 'https://www.bilibili.com/video/BV1tr0000001/',
				},
			],
			pageIndex: 0,
		},
		{root, now: t0},
	);

	assert.equal(await getCollectionItemTranscript('bilibili:BV1tr0000001', {root}), null);
	const before = await getCollectionItem('bilibili:BV1tr0000001', {root});
	assert.equal(before.transcript, null);

	const saved = await saveCollectionItemTranscript(
		'bilibili:BV1tr0000001',
		{
			text: 'Hello world.\nSecond sentence.',
			segments: [
				{start: 0, end: 1.5, text: 'Hello world.'},
				{start: 1.5, end: 3.2, text: 'Second sentence.'},
			],
			language: 'en',
			method: 'whisper',
			modelId: 'whisper-large-v3',
			durationSec: 3.2,
		},
		{root, now: t0 + 1000},
	);
	assert.equal(saved.text, 'Hello world.\nSecond sentence.');
	assert.equal(saved.segments.length, 2);
	assert.equal(saved.language, 'en');
	assert.equal(saved.method, 'whisper');
	assert.equal(saved.modelId, 'whisper-large-v3');
	assert.equal(saved.durationSec, 3.2);
	assert.equal(saved.updatedAt, new Date(t0 + 1000).toISOString());

	const fetched = await getCollectionItemTranscript('bilibili:BV1tr0000001', {
		root,
		readOnly: true,
	});
	assert.deepEqual(fetched, saved);

	const detailed = await getCollectionItem('bilibili:BV1tr0000001', {root, readOnly: true});
	assert.deepEqual(detailed.transcript, saved);

	// Segment-only upsert derives text automatically
	const updated = await saveCollectionItemTranscript(
		'bilibili:BV1tr0000001',
		{
			segments: [{start: 0, end: 2, text: 'Derived line'}],
			language: 'en',
		},
		{root, now: t0 + 2000},
	);
	assert.equal(updated.text, 'Derived line');
	assert.equal(updated.segments.length, 1);

	// Validation checks
	await assert.rejects(() => saveCollectionItemTranscript('', {text: 'x'}, {root}), {
		code: 'invalid_options',
	});
	await assert.rejects(() => saveCollectionItemTranscript('bilibili:BV1tr0000001', {}, {root}), {
		code: 'invalid_options',
	});
	await assert.rejects(
		() =>
			saveCollectionItemTranscript('bilibili:BV1tr0000001', {text: 'x', durationSec: -1}, {root}),
		{code: 'invalid_options'},
	);

	// Delete transcript
	const del1 = await deleteCollectionItemTranscript('bilibili:BV1tr0000001', {root});
	assert.deepEqual(del1, {key: 'bilibili:BV1tr0000001', deleted: true});
	const del2 = await deleteCollectionItemTranscript('bilibili:BV1tr0000001', {root});
	assert.deepEqual(del2, {key: 'bilibili:BV1tr0000001', deleted: false});
	assert.equal((await getCollectionItem('bilibili:BV1tr0000001', {root})).transcript, null);

	// Legacy read-only DB without item_transcripts table must degrade gracefully
	const legacyCtx = await openLibrary({root});
	try {
		legacyCtx.db.exec('DROP TABLE item_transcripts;');
	} finally {
		legacyCtx.db.close();
	}
	const dbFile = path.join(root, 'library.sqlite');
	await chmod(dbFile, 0o400);
	await chmod(root, 0o500);
	try {
		const legacyItem = await getCollectionItem('bilibili:BV1tr0000001', {root, readOnly: true});
		assert.equal(legacyItem.key, 'bilibili:BV1tr0000001');
		assert.equal(legacyItem.transcript, null);
		assert.equal(
			await getCollectionItemTranscript('bilibili:BV1tr0000001', {root, readOnly: true}),
			null,
		);
	} finally {
		await chmod(root, 0o700).catch(() => {});
		await chmod(dbFile, 0o600).catch(() => {});
	}
});

test('exportCollectionsSnapshot produces schema v1 with deterministic sort and strict sanitization', async (t) => {
	const {root} = await setup(t);
	const t1 = Date.parse('2026-07-01T10:00:00.000Z');
	const t2 = Date.parse('2026-07-02T10:00:00.000Z');

	await ingestCollectionPage(
		{
			platform: 'bilibili',
			folder: {id: '10', name: 'Systems'},
			items: [
				{
					id: 'BV1exp000001',
					kind: 'video',
					title: 'Video A',
					author: 'Creator A',
					sourceUrl: 'https://www.bilibili.com/video/BV1exp000001/?p=2',
				},
			],
			pageIndex: 0,
		},
		{root, now: t1},
	);
	await ingestCollectionPage(
		{
			platform: 'x',
			folder: {id: 'bookmarks', name: 'Bookmarks'},
			items: [
				{
					id: '200',
					kind: 'article',
					title: 'Article B',
					author: 'Author B',
					sourceUrl: 'https://x.com/author/status/200',
				},
				{
					id: '100',
					kind: 'text',
					title: 'Note A',
					author: 'Author A',
					sourceUrl: 'https://x.com/author/status/100',
				},
			],
			pageIndex: 0,
		},
		{root, now: t2},
	);

	await saveCollectionItemTranscript(
		'bilibili:BV1exp000001',
		{
			text: 'Spoken transcript content for video A.',
			segments: [{start: 0, end: 2.5, text: 'Spoken transcript content for video A.'}],
			language: 'en',
			method: 'whisper',
			modelId: 'whisper-small',
			durationSec: 2.5,
		},
		{root, now: t2},
	);

	await importLibrary(
		{
			version: 1,
			items: [
				{
					platform: 'x',
					id: '200',
					sourceUrl: 'https://x.com/author/status/200',
					title: 'Article B',
					author: 'Author B',
					body: 'Full offline body for Article B.',
					bodyComplete: true,
				},
			],
		},
		{root},
	);

	// Directly inject tainted local paths & sensitive query parameters into SQLite to prove export strips them
	const ctx = await openLibrary({root});
	try {
		ctx.db
			.prepare(
				`UPDATE collection_items
				 SET cover_path = ?,
				     cover_url = ?,
				     source_url = ?,
				     raw_meta = ?
				 WHERE key = ?`,
			)
			.run(
				'/Users/alice/private/cover.jpg',
				'https://cdn.example.com/pic.jpg?xsec_token=SECRET_XSEC&sig=SECRET_SIG&key=SECRET_KEY&expires=1700000000&w=640',
				'https://www.bilibili.com/video/BV1exp000001/?p=2&xsec_token=SECRET_SRC&token=SECRET_TOK&auth=SECRET_AUTH&signature=SECRET_SIGN&cookie=SECRET_CK&access_token=SECRET_AT&sign=SECRET_SN&x-amz-signature=SECRET_AMZ&key=SECRET_K',
				JSON.stringify({
					safeField: 'ok',
					localPath: '/Users/alice/private/movie.mp4',
					secret_token: 'SECRET_META',
					nestedPath: '/tmp/secret/file.txt',
					fileUrl: 'file:///Users/alice/private/movie.mp4',
					note: 'cached at /Users/alice/cache/a.bin',
				}),
				'bilibili:BV1exp000001',
			);

		ctx.db
			.prepare(
				`UPDATE collection_sync_state
				 SET message = ?
				 WHERE platform = ?`,
			)
			.run(
				'Failed reading /Users/alice/private/cookies.txt for https://api.bilibili.com/x?xsec_token=SECRET123&SESSDATA=COOKIE456&p=1 (Bearer secret_bearer_999)',
				'bilibili',
			);

		const workRow = ctx.db.prepare('SELECT record FROM works WHERE key = ?').get('x:200');
		const work = JSON.parse(workRow.record);
		work.savedDir = '/Users/alice/Downloads/saved-post';
		work.savedFiles = ['/Users/alice/Downloads/saved-post/index.html'];
		work.sourceUrl = 'https://x.com/author/status/200?xsec_token=WORK_SECRET&sig=WORK_SIG';
		work.attachments = [
			{
				kind: 'image',
				name: '/Users/alice/Downloads/photo.jpg',
				mimeType: 'image/jpeg',
				path: 'media/0123456789abcdef.jpg',
			},
		];
		ctx.db.prepare('UPDATE works SET record = ? WHERE key = ?').run(JSON.stringify(work), 'x:200');
	} finally {
		ctx.db.close();
	}

	const snap = await exportCollectionsSnapshot({
		root,
		includeWorks: true,
		includeTranscripts: true,
		now: t2 + 5000,
	});
	assert.equal(snap.schemaVersion, 1);
	assert.equal(snap.source, 'fetchy');
	assert.equal(snap.exportedAt, new Date(t2 + 5000).toISOString());

	// Deterministic ordering: items sorted by updatedAt DESC, key ASC (t2 ties: x:100 before x:200, then t1 bilibili)
	assert.deepEqual(
		snap.items.map((i) => i.key),
		['x:100', 'x:200', 'bilibili:BV1exp000001'],
	);
	assert.deepEqual(
		snap.platforms.map((p) => p.platform),
		COLLECTION_PLATFORMS.map((p) => p.platform).sort(),
	);
	const biliPlatform = snap.platforms.find((p) => p.platform === 'bilibili');
	assert.equal(biliPlatform.message.includes('https://api.bilibili.com/x?p=1'), true);
	assert.equal(biliPlatform.message.includes('[redacted-path]'), true);

	// Verify item sanitization and transcript / archivedText population
	const bili = snap.items.find((i) => i.key === 'bilibili:BV1exp000001');
	assert.equal(bili.coverPath, null);
	assert.equal(bili.archivedFilepath, null);
	assert.equal(bili.archivedPrimaryFile, null);
	assert.equal(bili.archivedSavedDir, null);
	assert.deepEqual(bili.archivedFiles, []);
	assert.deepEqual(bili.archivedAttachments, []);
	assert.equal(bili.coverUrl, 'https://cdn.example.com/pic.jpg?w=640');
	assert.equal(bili.sourceUrl, 'https://www.bilibili.com/video/BV1exp000001/?p=2');
	assert.equal(bili.transcript.text, 'Spoken transcript content for video A.');
	assert.equal(bili.archivedText, 'Spoken transcript content for video A.');
	assert.deepEqual(bili.rawMeta, {safeField: 'ok', note: 'cached at [redacted-path]'});

	const x200 = snap.items.find((i) => i.key === 'x:200');
	assert.equal(x200.archived, true);
	assert.equal(x200.archivedFilepath, null);
	assert.equal(x200.archivedPrimaryFile, null);
	assert.equal(x200.archivedSavedDir, null);
	assert.deepEqual(x200.archivedFiles, []);
	assert.deepEqual(x200.archivedAttachments, []);
	assert.equal(x200.transcript, null);
	assert.equal(x200.archivedText, 'Full offline body for Article B.');

	// Verify work sanitization
	assert.equal(snap.works.length, 1);
	assert.equal(snap.works[0].key, 'x:200');
	assert.equal(snap.works[0].filepath, '');
	assert.equal(snap.works[0].savedDir, null);
	assert.deepEqual(snap.works[0].savedFiles, []);
	assert.equal(snap.works[0].sourceUrl, 'https://x.com/author/status/200');
	assert.equal(snap.works[0].attachments[0].name, 'photo.jpg');
	assert.equal(snap.works[0].attachments[0].path, undefined);

	// Global zero-leak assertion across entire serialized snapshot
	const serialized = JSON.stringify(snap);
	for (const forbidden of [
		'/Users/',
		'file://',
		'/tmp/secret',
		'cookies.txt',
		'cache/a.bin',
		root,
		'xsec_token',
		'SESSDATA',
		'COOKIE456',
		'secret_bearer_999',
		'SECRET_',
		'SECRET123',
		'WORK_SECRET',
		'WORK_SIG',
		'x-amz-signature',
		'access_token',
		'media/0123456789abcdef.jpg',
	]) {
		assert.equal(
			serialized.includes(forbidden),
			false,
			`Export snapshot must not leak "${forbidden}"`,
		);
	}

	// includeTranscripts: false and includeWorks: false (default)
	const compact = await exportCollectionsSnapshot({
		root,
		platform: 'bilibili',
		limit: 1,
		includeTranscripts: false,
	});
	assert.equal(compact.works.length, 0);
	assert.equal(compact.items.length, 1);
	assert.equal(compact.items[0].transcript, null);
	assert.equal(compact.items[0].archivedText, null);
});

test('collections CLI handles transcript (.json/.srt/.vtt/.txt), export (--out), and sync bilibili --mode backfill', async (t) => {
	const {dir, root} = await setup(t);
	const t0 = Date.parse('2026-07-03T10:00:00.000Z');

	await ingestCollectionPage(
		{
			platform: 'bilibili',
			folder: {id: '88', name: 'CLI Test'},
			items: [
				{
					id: 'BV1cli000001',
					kind: 'video',
					title: 'CLI Transcript Item',
					sourceUrl: 'https://www.bilibili.com/video/BV1cli000001/',
				},
			],
			pageIndex: 0,
		},
		{root, now: t0},
	);

	const capture = async (args, store) => {
		const lines = [];
		const result = await runCollectionsCommand(args, {
			...(store ? {store} : {}),
			write: (line) => lines.push(line),
		});
		return {result, text: lines.join('\n')};
	};

	// 1. --set-text and read back
	const setTextOut = await capture([
		'transcript',
		'bilibili:BV1cli000001',
		'--set-text',
		'Direct text transcript',
		'--language',
		'en',
		'--method',
		'manual',
		'--model',
		'none',
		'--duration',
		'42.5',
		'--root',
		root,
		'--json',
	]);
	const setTextJson = JSON.parse(setTextOut.text);
	assert.equal(setTextJson.text, 'Direct text transcript');
	assert.equal(setTextJson.language, 'en');
	assert.equal(setTextJson.durationSec, 42.5);

	const readOut = await capture(['transcript', 'bilibili:BV1cli000001', '--root', root, '--json']);
	assert.equal(JSON.parse(readOut.text).text, 'Direct text transcript');

	// 2. --set-file .srt
	const srtFile = path.join(dir, 'sample.srt');
	await writeFile(
		srtFile,
		`1\n00:00:01,250 --> 00:00:03,500\nFirst subtitle line\n\n2\n00:00:04,000 --> 00:00:06,750\nSecond line\n`,
		'utf8',
	);
	const srtOut = await capture([
		'transcript',
		'bilibili:BV1cli000001',
		'--set-file',
		srtFile,
		'--method',
		'subtitle',
		'--root',
		root,
		'--json',
	]);
	const srtJson = JSON.parse(srtOut.text);
	assert.equal(srtJson.segments.length, 2);
	assert.equal(srtJson.segments[0].start, 1.25);
	assert.equal(srtJson.segments[1].end, 6.75);
	assert.equal(srtJson.durationSec, 6.75);
	assert.equal(srtJson.text, 'First subtitle line\nSecond line');

	// 3. --set-file .vtt
	const vttFile = path.join(dir, 'sample.vtt');
	await writeFile(
		vttFile,
		`WEBVTT\n\nNOTE ignore this\n\n00:00.500 --> 00:02.000 align:start\n<c>Hello</c> VTT\n`,
		'utf8',
	);
	const vttOut = await capture([
		'transcript',
		'bilibili:BV1cli000001',
		'--set-file',
		vttFile,
		'--root',
		root,
		'--json',
	]);
	const vttJson = JSON.parse(vttOut.text);
	assert.equal(vttJson.segments.length, 1);
	assert.equal(vttJson.segments[0].start, 0.5);
	assert.equal(vttJson.segments[0].text, 'Hello VTT');

	// 4. --set-file .json with CLI override
	const jsonFile = path.join(dir, 'sample.json');
	await writeFile(
		jsonFile,
		JSON.stringify({
			text: 'JSON transcript',
			segments: [{start: 0, end: 1, text: 'JSON transcript'}],
			language: 'zh',
			method: 'whisper',
			modelId: 'whisper-v3',
			durationSec: 1,
		}),
		'utf8',
	);
	const jsonOut = await capture([
		'transcript',
		'bilibili:BV1cli000001',
		'--set-file',
		jsonFile,
		'--language',
		'en',
		'--root',
		root,
		'--json',
	]);
	assert.equal(JSON.parse(jsonOut.text).language, 'en');
	assert.equal(JSON.parse(jsonOut.text).modelId, 'whisper-v3');

	// 5. --set-file .txt
	const txtFile = path.join(dir, 'sample.txt');
	await writeFile(txtFile, 'Plain text file transcript\n', 'utf8');
	const txtOut = await capture([
		'transcript',
		'bilibili:BV1cli000001',
		'--set-file',
		txtFile,
		'--root',
		root,
		'--json',
	]);
	assert.equal(JSON.parse(txtOut.text).text, 'Plain text file transcript');

	// 6. export --out <file>
	const exportFile = path.join(dir, 'out', 'snapshot.json');
	const exportOut = await capture([
		'export',
		'--include-works',
		'--include-transcripts',
		'--out',
		exportFile,
		'--root',
		root,
		'--json',
	]);
	const exportSummary = JSON.parse(exportOut.text);
	assert.equal(exportSummary.ok, true);
	assert.equal(exportSummary.schemaVersion, 1);
	assert.equal(exportSummary.items, 1);
	const writtenSnap = JSON.parse(await readFile(exportFile, 'utf8'));
	assert.equal(writtenSnap.schemaVersion, 1);
	assert.equal(writtenSnap.items[0].transcript.text, 'Plain text file transcript');
	assert.equal(writtenSnap.items[0].coverPath, null);

	// 7. --delete transcript
	const delOut = await capture([
		'transcript',
		'bilibili:BV1cli000001',
		'--delete',
		'--root',
		root,
		'--json',
	]);
	assert.equal(JSON.parse(delOut.text).deleted, true);
	await assert.rejects(() => capture(['transcript', 'bilibili:BV1cli000001', '--root', root]), {
		code: 'not_found',
	});

	// 8. sync bilibili --mode backfill / default incremental / strict validation
	const syncCalls = [];
	const mockSyncStore = {
		async syncBilibiliCollections(opts) {
			syncCalls.push(opts);
			return {ok: true, platform: 'bilibili', mode: opts.mode, added: 0};
		},
	};
	const defaultSync = await capture(['sync', 'bilibili', '--json'], mockSyncStore);
	assert.equal(JSON.parse(defaultSync.text).mode, 'incremental');
	assert.equal(syncCalls.at(-1).mode, 'incremental');

	const backfillSync = await capture(
		['sync', 'bilibili', '--mode', 'backfill', '--force', '--json'],
		mockSyncStore,
	);
	assert.equal(JSON.parse(backfillSync.text).mode, 'backfill');
	assert.equal(syncCalls.at(-1).mode, 'backfill');
	assert.equal(syncCalls.at(-1).force, true);

	await assert.rejects(() => capture(['sync', 'bilibili', '--mode', 'full'], mockSyncStore), {
		code: 'invalid_arguments',
	});
});

test('parseYoutubePlaylistUrl accepts valid YouTube playlist URLs and rejects invalid ones', () => {
	assert.deepEqual(
		parseYoutubePlaylistUrl('https://www.youtube.com/playlist?list=PL_abc-123&si=tracking'),
		{
			playlistId: 'PL_abc-123',
			url: 'https://www.youtube.com/playlist?list=PL_abc-123',
		},
	);
	assert.deepEqual(
		parseYoutubePlaylistUrl('https://www.youtube.com/watch?v=dQw4w9WgXcQ&list=WL&index=3'),
		{
			playlistId: 'WL',
			url: 'https://www.youtube.com/playlist?list=WL',
		},
	);
	assert.deepEqual(parseYoutubePlaylistUrl('https://music.youtube.com/playlist?list=OLAK5uy_123'), {
		playlistId: 'OLAK5uy_123',
		url: 'https://www.youtube.com/playlist?list=OLAK5uy_123',
	});
	assert.deepEqual(parseYoutubePlaylistUrl('https://youtu.be/dQw4w9WgXcQ?list=PL_short99'), {
		playlistId: 'PL_short99',
		url: 'https://www.youtube.com/playlist?list=PL_short99',
	});

	for (const bad of [
		'',
		'not-a-url',
		'http://www.youtube.com/playlist?list=PL1234',
		'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
		'https://www.youtube.com/playlist',
		'https://www.youtube.com/playlist?list=x',
		'https://example.com/playlist?list=PL1234',
		'https://user:pass@www.youtube.com/playlist?list=PL1234',
		'https://www.youtube.com:8443/playlist?list=PL1234',
	]) {
		assert.throws(() => parseYoutubePlaylistUrl(bad), {code: 'invalid_url'}, `rejects ${bad}`);
	}
});

test('syncYoutubePlaylistCollections upserts idempotently into SQLite and integrates with list/search/show/status', async (t) => {
	const {root} = await setup(t);
	const t0 = Date.parse('2026-06-20T12:00:00.000Z');
	const runnerCalls = [];

	const playlistJson = {
		_type: 'playlist',
		id: 'PL_SYSTEMS_01',
		title: 'Systems Engineering Talks',
		webpage_url: 'https://www.youtube.com/playlist?list=PL_SYSTEMS_01&si=strip_me',
		playlist_count: 2,
		entries: [
			{
				id: 'vidAlpha001',
				title: 'Distributed Consensus Basics',
				uploader: 'Systems Channel',
				url: 'https://www.youtube.com/watch?v=vidAlpha001',
				duration: 1842,
				thumbnails: [
					{url: 'https://i.ytimg.com/vi/vidAlpha001/default.jpg', width: 120},
					{
						url: 'https://i.ytimg.com/vi/vidAlpha001/hqdefault.jpg?token=secret&w=480',
						width: 480,
					},
				],
			},
			{
				id: 'vidBeta0002',
				title: 'SQLite Internals Deep Dive',
				channel: 'DB Guild',
				webpage_url: 'https://www.youtube.com/watch?v=vidBeta0002&list=PL_SYSTEMS_01',
				duration: 905.4,
				thumbnails: [{url: 'http://insecure.example.com/bad.jpg'}],
			},
			null,
			{title: 'Missing ID Entry'},
		],
	};

	const mockRunner = async (command, args) => {
		runnerCalls.push({command, args});
		return {code: 0, stdout: JSON.stringify(playlistJson), stderr: ''};
	};

	const first = await syncYoutubePlaylistCollections({
		playlistUrl: 'https://www.youtube.com/playlist?list=PL_SYSTEMS_01&si=share',
		root,
		now: t0,
		runner: mockRunner,
	});
	assert.equal(first.ok, true);
	assert.equal(first.platform, 'youtube');
	assert.equal(first.playlistId, 'PL_SYSTEMS_01');
	assert.equal(first.folderKey, 'youtube:PL_SYSTEMS_01');
	assert.equal(first.added, 2);
	assert.equal(first.updated, 0);
	assert.equal(first.itemCount, 2);

	// Verify safe argument-array yt-dlp invocation
	assert.equal(runnerCalls.length, 1);
	const invokedArgs = runnerCalls[0].args;
	assert.ok(invokedArgs.includes('--flat-playlist'));
	assert.ok(invokedArgs.includes('--dump-single-json'));
	assert.ok(invokedArgs.includes('--no-warnings'));
	assert.ok(invokedArgs.includes('--no-cookies'));
	assert.equal(invokedArgs.at(-1), 'https://www.youtube.com/playlist?list=PL_SYSTEMS_01');

	// Verify visibility in listCollectionFolders, queryCollectionItems, getCollectionItem, getSyncStatus
	const listed = await listCollectionFolders({root, platform: 'youtube', now: t0 + 1000});
	assert.equal(listed.platforms.length, 1);
	assert.equal(listed.platforms[0].platform, 'youtube');
	assert.equal(listed.platforms[0].status, 'ok');
	assert.equal(listed.platforms[0].totalItems, 2);
	assert.equal(listed.platforms[0].folders.length, 1);
	assert.equal(listed.platforms[0].folders[0].key, 'youtube:PL_SYSTEMS_01');
	assert.equal(
		listed.platforms[0].folders[0].url,
		'https://www.youtube.com/playlist?list=PL_SYSTEMS_01',
	);

	const queried = await queryCollectionItems(
		{platform: 'youtube', folderKey: 'youtube:PL_SYSTEMS_01', query: 'SQLite'},
		{root, now: t0 + 1000},
	);
	assert.equal(queried.total, 1);
	assert.equal(queried.items[0].key, 'youtube:vidBeta0002');
	assert.equal(queried.items[0].kind, 'video');
	assert.equal(queried.items[0].author, 'DB Guild');
	assert.equal(queried.items[0].sourceUrl, 'https://www.youtube.com/watch?v=vidBeta0002');

	const detail = await getCollectionItem('youtube:vidAlpha001', {root});
	assert.equal(detail.title, 'Distributed Consensus Basics');
	assert.equal(detail.author, 'Systems Channel');
	assert.equal(detail.coverUrl, 'https://i.ytimg.com/vi/vidAlpha001/hqdefault.jpg?w=480');
	assert.equal(detail.sourceUrl, 'https://www.youtube.com/watch?v=vidAlpha001');
	assert.equal(detail.rawMeta.duration, 1842);
	assert.deepEqual(detail.folders, [
		{key: 'youtube:PL_SYSTEMS_01', name: 'Systems Engineering Talks'},
	]);

	const status = await getSyncStatus({root, now: t0 + 1000});
	assert.equal(status.byPlatform.youtube.status, 'ok');
	assert.equal(status.byPlatform.youtube.circuitBroken, false);
	assert.equal(status.byPlatform.youtube.inCooldown, true);

	// Preserve user notes/tags across idempotent force re-sync
	await updateCollectionItemNotes(
		'youtube:vidAlpha001',
		{userNotes: 'Key Raft lecture', userTags: ['consensus']},
		{root, now: t0 + 2000},
	);

	// Re-sync same playlist within cooldown without force -> skipped
	const skipped = await syncYoutubePlaylistCollections({
		playlistUrl: 'https://www.youtube.com/playlist?list=PL_SYSTEMS_01',
		root,
		now: t0 + 3000,
		runner: mockRunner,
	});
	assert.equal(skipped.ok, false);
	assert.equal(skipped.skipped, true);
	assert.equal(skipped.inCooldown, true);
	assert.equal(runnerCalls.length, 1);

	// Force re-sync same playlist -> idempotent update (0 added, 2 updated, user notes preserved)
	const forced = await syncYoutubePlaylistCollections({
		playlistUrl: 'https://www.youtube.com/playlist?list=PL_SYSTEMS_01',
		root,
		force: true,
		cookiesFile: '/mock/yt-cookies.txt',
		now: t0 + 4000,
		runner: mockRunner,
	});
	assert.equal(forced.ok, true);
	assert.equal(forced.added, 0);
	assert.equal(forced.updated, 2);
	assert.equal(forced.itemCount, 2);
	assert.equal(runnerCalls.length, 2);
	assert.equal(
		runnerCalls[1].args[runnerCalls[1].args.indexOf('--cookies') + 1],
		'/mock/yt-cookies.txt',
	);

	const afterForce = await getCollectionItem('youtube:vidAlpha001', {root});
	assert.equal(afterForce.userNotes, 'Key Raft lecture');
	assert.deepEqual(afterForce.userTags, ['consensus']);

	// Syncing a distinct second playlist succeeds without --force
	const secondPlaylist = await syncYoutubePlaylistCollections({
		playlistUrl: 'https://www.youtube.com/playlist?list=PL_SECOND_02',
		root,
		now: t0 + 5000,
		runner: async () => ({
			code: 0,
			stdout: JSON.stringify({
				id: 'PL_SECOND_02',
				title: 'Compilers',
				webpage_url: 'https://www.youtube.com/playlist?list=PL_SECOND_02',
				entries: [{id: 'vidGamma003', title: 'SSA Form', uploader: 'Compiler Lab', duration: 600}],
			}),
			stderr: '',
		}),
	});
	assert.equal(secondPlaylist.ok, true);
	assert.equal(secondPlaylist.folderKey, 'youtube:PL_SECOND_02');
	assert.equal(secondPlaylist.added, 1);

	// Failed yt-dlp run trips circuit breaker with sanitized error
	const failed = await syncYoutubePlaylistCollections({
		playlistUrl: 'https://www.youtube.com/playlist?list=PL_PRIVATE_03',
		root,
		force: true,
		now: t0 + 6000,
		runner: async () => ({
			code: 1,
			stdout: '',
			stderr: 'ERROR: [youtube:tab] PL_PRIVATE_03: Sign in required; Cookie: SECRET_COOKIE=1',
		}),
	});
	assert.equal(failed.ok, false);
	assert.equal(failed.circuitBroken, true);
	assert.equal(failed.status, 'needs_auth');
	assert.doesNotMatch(failed.message, /SECRET_COOKIE/);

	// Invalid playlist URL throws immediately
	await assert.rejects(
		syncYoutubePlaylistCollections({
			playlistUrl: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ',
			root,
			runner: mockRunner,
		}),
		{code: 'invalid_url'},
	);
});

test('CLI collections sync youtube validates --playlist and routes cleanly', async () => {
	assert.match(COLLECTIONS_HELP, /sync \[bilibili\|youtube\]/);
	assert.match(COLLECTIONS_HELP, /--playlist/);

	const syncCalls = [];
	const customStore = {
		async syncYoutubePlaylistCollections(opts) {
			syncCalls.push(opts);
			return {
				ok: true,
				platform: 'youtube',
				playlistId: 'PL_CLI_01',
				folderKey: 'youtube:PL_CLI_01',
				added: 3,
				updated: 0,
				syncedItems: 3,
			};
		},
		async syncBilibiliCollections() {
			throw new Error('must not call bilibili sync');
		},
	};

	const lines = [];
	const res = await runCollectionsCommand(
		[
			'sync',
			'youtube',
			'--playlist',
			'https://www.youtube.com/playlist?list=PL_CLI_01&si=abc',
			'--force',
			'--json',
		],
		{store: customStore, write: (line) => lines.push(line)},
	);
	assert.equal(res.ok, true);
	assert.equal(syncCalls.length, 1);
	assert.equal(syncCalls[0].playlistUrl, 'https://www.youtube.com/playlist?list=PL_CLI_01');
	assert.equal(syncCalls[0].force, true);
	assert.equal(JSON.parse(lines.join('\n')).folderKey, 'youtube:PL_CLI_01');

	// Missing --playlist fails with invalid_arguments
	await assert.rejects(() => runCollectionsCommand(['sync', 'youtube'], {store: customStore}), {
		code: 'invalid_arguments',
	});

	// Invalid --playlist URL fails with invalid_url
	await assert.rejects(
		() =>
			runCollectionsCommand(
				['sync', 'youtube', '--playlist', 'https://www.youtube.com/watch?v=dQw4w9WgXcQ'],
				{store: customStore},
			),
		{code: 'invalid_url'},
	);

	// Passing --playlist to bilibili sync fails with invalid_arguments
	await assert.rejects(
		() =>
			runCollectionsCommand(
				['sync', 'bilibili', '--playlist', 'https://www.youtube.com/playlist?list=PL_CLI_01'],
				{store: customStore},
			),
		{code: 'invalid_arguments'},
	);

	// Passing --mode backfill to youtube sync fails with invalid_arguments
	await assert.rejects(
		() =>
			runCollectionsCommand(
				[
					'sync',
					'youtube',
					'--playlist',
					'https://www.youtube.com/playlist?list=PL_CLI_01',
					'--mode',
					'backfill',
				],
				{store: customStore},
			),
		{code: 'invalid_arguments'},
	);
});

test('archivedPrimaryFile points to primary media file (never directory or sidecar subtitle) when archived with subtitles', async (t) => {
	const {dir, root} = await setup(t);
	const stageDir = path.join(dir, 'stage');
	const outDir = path.join(dir, 'downloads');
	const {mkdir, writeFile} = await import('node:fs/promises');
	await mkdir(stageDir, {recursive: true});

	const mp4Path = path.join(stageDir, 'Demo Video.mp4');
	const {runProcess} = await import('../src/process.mjs');
	const made = await runProcess('ffmpeg', [
		'-v',
		'error',
		'-y',
		'-f',
		'lavfi',
		'-i',
		'color=size=16x16:rate=4',
		'-t',
		'0.5',
		'-c:v',
		'mpeg4',
		mp4Path,
	]);
	assert.equal(made.code, 0);
	await writeFile(
		path.join(stageDir, 'Demo Video.en.vtt'),
		'WEBVTT\n\n00:00:00.000 --> 00:00:01.000\nDemo cue\n',
		'utf8',
	);

	await ingestCollectionPage(
		{
			platform: 'youtube',
			folder: {id: 'PL_PRIMARY', name: 'Primary Check'},
			items: [
				{
					id: 'demoPrimary1',
					kind: 'video',
					title: 'Demo Video',
					sourceUrl: 'https://www.youtube.com/watch?v=demoPrimary1',
				},
				{
					id: 'demoPrimary2',
					kind: 'video',
					title: 'Archive Only Video',
					sourceUrl: 'https://www.youtube.com/watch?v=demoPrimary2',
				},
			],
			pageIndex: 0,
		},
		{root},
	);

	// 1. Published with outputDir: savedDir is null, files are Demo Video.mp4 + Demo Video.en.vtt, archivedPrimaryFile is the .mp4
	await importLibrary(
		{
			version: 1,
			items: [
				{
					platform: 'youtube',
					id: 'demoPrimary1',
					sourceUrl: 'https://www.youtube.com/watch?v=demoPrimary1',
					title: 'Demo Video',
					kind: 'video',
					body: '',
					bodyComplete: true,
					attachments: [
						{kind: 'video', mimeType: 'video/mp4', name: 'Demo Video.mp4', path: 'Demo Video.mp4'},
						{
							kind: 'subtitle',
							mimeType: 'text/vtt',
							name: 'Demo Video.en.vtt',
							path: 'Demo Video.en.vtt',
						},
					],
				},
			],
		},
		{root, sourceDir: stageDir, outputDir: outDir},
	);

	const publishedItem = await getCollectionItem('youtube:demoPrimary1', {root});
	assert.equal(publishedItem.archived, true);
	assert.equal(publishedItem.archivedSavedDir, null);
	assert.equal(path.basename(publishedItem.archivedPrimaryFile), 'Demo Video.mp4');
	assert.deepEqual(
		publishedItem.archivedFiles.map((f) => path.basename(f)),
		['Demo Video.mp4', 'Demo Video.en.vtt'],
	);

	// 2. Archived without outputDir with leading subtitle attachment: archivedPrimaryFile still picks the .mp4
	await importLibrary(
		{
			version: 1,
			items: [
				{
					platform: 'youtube',
					id: 'demoPrimary2',
					sourceUrl: 'https://www.youtube.com/watch?v=demoPrimary2',
					title: 'Archive Only Video',
					kind: 'video',
					body: '',
					bodyComplete: true,
					attachments: [
						{
							kind: 'subtitle',
							mimeType: 'text/vtt',
							name: 'Demo Video.en.vtt',
							path: 'Demo Video.en.vtt',
						},
						{kind: 'video', mimeType: 'video/mp4', name: 'Demo Video.mp4', path: 'Demo Video.mp4'},
					],
				},
			],
		},
		{root, sourceDir: stageDir},
	);

	const archiveOnlyItem = await getCollectionItem('youtube:demoPrimary2', {root});
	assert.equal(archiveOnlyItem.archived, true);
	assert.ok(archiveOnlyItem.archivedPrimaryFile.endsWith('.mp4'));
});
