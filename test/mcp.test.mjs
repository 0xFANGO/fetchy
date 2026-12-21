import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {existsSync} from 'node:fs';
import {chmod, mkdtemp, readdir, readFile, rm, stat} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {PassThrough} from 'node:stream';
import test from 'node:test';
import {fileURLToPath} from 'node:url';
import {runCollectionsCommand} from '../bin/collections.mjs';
import {importLibrary} from '../src/library/index.mjs';
import {
	ingestCollectionPage,
	recordSyncFailure,
	saveCollectionItemTranscript,
} from '../src/library/collections.mjs';
import {
	createMcpServer,
	DOWNLOAD_TOOL_DEFINITIONS,
	JSON_RPC_ERRORS,
	startMcpServer,
	TOOL_DEFINITIONS,
	WRITE_TOOL_DEFINITIONS,
} from '../src/mcp/index.mjs';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CLI_ENTRY = path.join(REPO_ROOT, 'bin/fetchy.mjs');
const MCP_ENTRY = path.join(REPO_ROOT, 'bin/mcp.mjs');

function makeMockStore() {
	const items = new Map([
		[
			'bilibili:BV1xx411c7mD',
			{
				key: 'bilibili:BV1xx411c7mD',
				platform: 'bilibili',
				itemId: 'BV1xx411c7mD',
				kind: 'video',
				title: 'Shader Toy Deep Dive',
				author: 'GraphicsLab',
				summary: 'Raymarching fundamentals in WebGL',
				coverUrl: 'https://example.com/cover1.jpg',
				coverPath: null,
				sourceUrl: 'https://www.bilibili.com/video/BV1xx411c7mD',
				collectedAt: '2026-04-01T10:00:00.000Z',
				firstSeenAt: '2026-04-01T10:00:00.000Z',
				updatedAt: '2026-04-02T10:00:00.000Z',
				userNotes: 'Rewatch chapter 2',
				userTags: ['graphics', 'shader'],
				folders: [{key: 'bilibili:1001', name: 'Graphics'}],
				archived: true,
				archivedFilepath: '/tmp/library/works/bilibili-BV1xx411c7mD/index.html',
				archivedPrimaryFile: '/tmp/library/media/abc.mp4',
				archivedSavedDir: null,
				archivedFiles: ['/tmp/library/media/abc.mp4'],
				isTextOnly: false,
				archivedBody: 'Full offline transcript and notes on SDF raymarching.',
				archivedTitle: 'Shader Toy Deep Dive',
				archivedAuthor: 'GraphicsLab',
				archivedAttachments: [{kind: 'video', path: 'media/abc.mp4'}],
				rawMeta: {bvid: 'BV1xx411c7mD'},
			},
		],
		[
			'x:9876543210',
			{
				key: 'x:9876543210',
				platform: 'x',
				itemId: '9876543210',
				kind: 'post',
				title: 'SQLite WAL tuning thread',
				author: '@dbeng',
				summary: 'Practical SQLite performance defaults',
				coverUrl: null,
				coverPath: null,
				sourceUrl: 'https://x.com/dbeng/status/9876543210',
				collectedAt: '2026-04-05T12:00:00.000Z',
				firstSeenAt: '2026-04-05T12:00:00.000Z',
				updatedAt: '2026-04-05T12:00:00.000Z',
				userNotes: '',
				userTags: ['sqlite'],
				folders: [{key: 'x:bookmarks', name: 'Bookmarks'}],
				archived: false,
				archivedFilepath: null,
				archivedPrimaryFile: null,
				archivedSavedDir: null,
				archivedFiles: [],
				isTextOnly: true,
				archivedBody: '',
				archivedTitle: null,
				archivedAuthor: null,
				archivedAttachments: [],
				rawMeta: {},
			},
		],
	]);

	const transcripts = new Map([
		[
			'bilibili:BV1xx411c7mD',
			{
				text: 'Raymarching uses signed distance functions.',
				segments: [{start: 0, end: 2.5, text: 'Raymarching uses signed distance functions.'}],
				language: 'en',
				method: 'whisper',
				modelId: 'whisper-large-v3',
				durationSec: 2.5,
				updatedAt: '2026-04-03T10:00:00.000Z',
			},
		],
	]);

	const calls = {
		listCollectionFolders: [],
		queryCollectionItems: [],
		getCollectionItem: [],
		getCollectionItemTranscript: [],
		updateCollectionItemNotes: [],
		saveCollectionItemTranscript: [],
		archiveItem: [],
		getSyncStatus: [],
		syncBilibiliCollections: [],
	};

	return {
		calls,
		async listCollectionFolders(options = {}) {
			calls.listCollectionFolders.push(options);
			return {
				platforms: [
					{
						platform: 'bilibili',
						label: 'B站',
						status: 'ok',
						reason: null,
						message: null,
						lastSyncAt: '2026-04-05T12:00:00.000Z',
						lastSuccessAt: '2026-04-05T12:00:00.000Z',
						cooldownUntil: null,
						inCooldown: false,
						circuitBroken: false,
						totalItems: 1,
						folders: [
							{
								key: 'bilibili:1001',
								platform: 'bilibili',
								folderId: '1001',
								name: 'Graphics',
								url: 'https://space.bilibili.com/1/favlist?fid=1001',
								total: 1,
								itemCount: 1,
								anchorId: 'BV1xx411c7mD',
								backfillCursor: null,
								backfillComplete: true,
								lastSyncedAt: '2026-04-05T12:00:00.000Z',
							},
						],
					},
					{
						platform: 'x',
						label: 'X',
						status: 'ok',
						reason: null,
						message: null,
						lastSyncAt: '2026-04-05T12:05:00.000Z',
						lastSuccessAt: '2026-04-05T12:05:00.000Z',
						cooldownUntil: null,
						inCooldown: false,
						circuitBroken: false,
						totalItems: 1,
						folders: [
							{
								key: 'x:bookmarks',
								platform: 'x',
								folderId: 'bookmarks',
								name: 'Bookmarks',
								url: 'https://x.com/i/bookmarks',
								total: 1,
								itemCount: 1,
								anchorId: '9876543210',
								backfillCursor: null,
								backfillComplete: true,
								lastSyncedAt: '2026-04-05T12:05:00.000Z',
							},
						],
					},
				],
				totalItems: 2,
				recentCount: 1,
			};
		},

		async queryCollectionItems(filters = {}, options = {}) {
			calls.queryCollectionItems.push({filters, options});
			const q = String(filters.query ?? '').toLowerCase();
			let list = [...items.values()].map(
				({archivedBody, archivedTitle, archivedAuthor, archivedAttachments, rawMeta, ...row}) =>
					row,
			);
			if (filters.platform) list = list.filter((x) => x.platform === filters.platform);
			if (filters.folder) {
				list = list.filter((x) =>
					x.folders.some((f) => f.name === filters.folder || f.key === filters.folder),
				);
			}
			if (filters.folderKey) {
				list = list.filter((x) => x.folders.some((f) => f.key === filters.folderKey));
			}
			if (filters.kind) list = list.filter((x) => x.kind === filters.kind);
			if (filters.tag) list = list.filter((x) => x.userTags.includes(filters.tag));
			if (filters.archivedOnly) list = list.filter((x) => x.archived);
			if (q) {
				list = list.filter((x) =>
					[x.title, x.author, x.summary, x.userNotes, ...x.userTags].some((v) =>
						String(v).toLowerCase().includes(q),
					),
				);
			}
			const offset = filters.offset ?? 0;
			const limit = filters.limit ?? 20;
			return {
				total: list.length,
				offset,
				limit,
				items: list.slice(offset, offset + limit),
			};
		},

		async getCollectionItem(key, options = {}) {
			calls.getCollectionItem.push({key, options});
			return items.get(key) ?? null;
		},

		async getCollectionItemTranscript(key, options = {}) {
			calls.getCollectionItemTranscript.push({key, options});
			return transcripts.get(key) ?? null;
		},

		async updateCollectionItemNotes(key, patch, options = {}) {
			calls.updateCollectionItemNotes.push({key, patch, options});
			const item = items.get(key);
			if (!item) throw Object.assign(new Error('Not found'), {code: 'not_found'});
			if (patch.userNotes !== undefined) item.userNotes = patch.userNotes;
			if (patch.userTags !== undefined) item.userTags = patch.userTags;
			return item;
		},

		async saveCollectionItemTranscript(key, payload, options = {}) {
			calls.saveCollectionItemTranscript.push({key, payload, options});
			const saved = {
				text: payload.text ?? '',
				segments: payload.segments ?? [],
				language: payload.language ?? '',
				method: payload.method ?? '',
				modelId: payload.modelId ?? '',
				durationSec: payload.durationSec ?? null,
				updatedAt: '2026-04-06T10:00:00.000Z',
			};
			transcripts.set(key, saved);
			return saved;
		},

		async archiveItem(params, options = {}) {
			calls.archiveItem.push({params, options});
			return {
				platform: 'bilibili',
				id: 'BV1xx411c7mD',
				key: 'bilibili:BV1xx411c7mD',
				title: 'Archived Test Item',
				kind: params.audioOnly ? 'audio' : 'video',
				filepath: '/tmp/library/media/archived.mp4',
				offlinePage: '/tmp/library/works/bilibili-BV1xx411c7mD/index.html',
				taskId: 'task-1',
				status: 'added',
			};
		},

		async getSyncStatus(options = {}) {
			calls.getSyncStatus.push(options);
			return {
				platforms: [
					{
						platform: 'bilibili',
						label: 'B站',
						status: 'ok',
						lastSuccessAt: '2026-04-05T12:00:00.000Z',
						inCooldown: false,
						circuitBroken: false,
					},
				],
			};
		},

		async syncBilibiliCollections(options = {}) {
			calls.syncBilibiliCollections.push(options);
			return {
				platform: 'bilibili',
				status: 'ok',
				force: Boolean(options.force),
				syncedItems: 1,
			};
		},
	};
}

function runSubprocess(script, args, {env = process.env, stdinLines = null} = {}) {
	return new Promise((resolve, reject) => {
		const child = spawn(process.execPath, [script, ...args], {
			cwd: REPO_ROOT,
			env: {NODE_NO_WARNINGS: '1', ...env},
			stdio: [stdinLines === null ? 'ignore' : 'pipe', 'pipe', 'pipe'],
		});
		const stdout = [];
		const stderr = [];
		const timer = setTimeout(() => {
			child.kill('SIGKILL');
			reject(new Error('Subprocess timed out'));
		}, 15_000);
		child.stdout.on('data', (chunk) => stdout.push(chunk));
		child.stderr.on('data', (chunk) => stderr.push(chunk));
		child.on('error', (err) => {
			clearTimeout(timer);
			reject(err);
		});
		child.on('close', (code) => {
			clearTimeout(timer);
			resolve({
				code,
				stdout: Buffer.concat(stdout).toString('utf8'),
				stderr: Buffer.concat(stderr).toString('utf8'),
			});
		});
		if (stdinLines !== null) {
			for (const line of stdinLines) {
				child.stdin.write(typeof line === 'string' ? line + '\n' : JSON.stringify(line) + '\n');
			}
			child.stdin.end();
		}
	});
}

test('MCP JSON-RPC 2.0 handshake, ping, notifications silence, and read-only tools/list', async () => {
	const input = new PassThrough();
	const output = new PassThrough();
	const chunks = [];
	output.on('data', (c) => chunks.push(c));

	const store = makeMockStore();
	const done = startMcpServer({store, version: '0.5.0-test', input, output});

	input.write(
		JSON.stringify({
			jsonrpc: '2.0',
			id: 1,
			method: 'initialize',
			params: {protocolVersion: '2025-03-26', capabilities: {}, clientInfo: {name: 'test'}},
		}) + '\n',
	);
	input.write(JSON.stringify({jsonrpc: '2.0', method: 'notifications/initialized'}) + '\n');
	input.write(
		JSON.stringify({jsonrpc: '2.0', method: 'notifications/cancelled', params: {requestId: 99}}) +
			'\n',
	);
	input.write(JSON.stringify({jsonrpc: '2.0', id: 2, method: 'ping'}) + '\n');
	input.write(JSON.stringify({jsonrpc: '2.0', id: 3, method: 'tools/list'}) + '\n');
	input.write(
		JSON.stringify({
			jsonrpc: '2.0',
			id: 4,
			method: 'initialize',
			params: {protocolVersion: '2024-11-05'},
		}) + '\n',
	);
	input.end();

	const server = await done;
	assert.equal(server.initialized, true);

	const lines = Buffer.concat(chunks)
		.toString('utf8')
		.trim()
		.split('\n')
		.map((l) => JSON.parse(l));

	// Exactly 4 responses — notifications produced zero output!
	assert.equal(lines.length, 4);
	assert.deepEqual(lines[0], {
		jsonrpc: '2.0',
		id: 1,
		result: {
			protocolVersion: '2025-03-26',
			capabilities: {tools: {}},
			serverInfo: {name: 'fetchy', version: '0.5.0-test'},
		},
	});
	assert.deepEqual(lines[1], {jsonrpc: '2.0', id: 2, result: {}});

	const listedTools = lines[2].result.tools;
	assert.deepEqual(
		listedTools.map((t) => t.name),
		[
			'list_collections',
			'search_collections',
			'get_collection_item',
			'get_item_transcript',
			'search_library',
		],
	);
	for (const tool of listedTools) {
		assert.equal(tool.inputSchema.type, 'object');
		assert.deepEqual(tool.annotations, {
			readOnlyHint: true,
			destructiveHint: false,
			idempotentHint: true,
			openWorldHint: false,
		});
	}
	assert.equal(lines[3].result.protocolVersion, '2024-11-05');
});

test('MCP tools/call executes all 4 read-only tools including real SQLite search_library', async (t) => {
	const dir = await mkdtemp(path.join(tmpdir(), 'fy-mcp-lib-'));
	t.after(() => rm(dir, {recursive: true, force: true}));

	// Seed a real SQLite library work for search_library
	await importLibrary(
		{
			version: 1,
			items: [
				{
					platform: 'x',
					id: '555001',
					sourceUrl: 'https://x.com/example/status/555001',
					title: 'Zero Dependency MCP Guide',
					author: 'Jane Doe',
					body: 'Implementing JSON-RPC 2.0 over stdio using node:readline without external packages.',
					bodyComplete: true,
					topics: ['mcp', 'nodejs'],
					folders: [{platform: 'x', id: 'f1', name: 'Engineering'}],
					attachments: [],
				},
			],
		},
		{root: dir},
	);

	const store = makeMockStore();
	const server = createMcpServer({root: dir, store});

	// 1. list_collections (all + filtered)
	const listAll = await server.handleMessage({
		jsonrpc: '2.0',
		id: 10,
		method: 'tools/call',
		params: {name: 'list_collections', arguments: {}},
	});
	assert.equal(listAll.result.structuredContent.totalItems, 2);
	assert.equal(listAll.result.structuredContent.platforms.length, 2);
	assert.deepEqual(JSON.parse(listAll.result.content[0].text), listAll.result.structuredContent);

	const listFiltered = await server.handleMessage({
		jsonrpc: '2.0',
		id: 11,
		method: 'tools/call',
		params: {name: 'list_collections', arguments: {platform: 'bilibili'}},
	});
	assert.equal(listFiltered.result.structuredContent.platforms.length, 1);
	assert.equal(listFiltered.result.structuredContent.platforms[0].platform, 'bilibili');
	assert.equal(listFiltered.result.structuredContent.totalItems, 1);

	// 2. search_collections (structured JSON + concise human-readable summary)
	const searchRes = await server.handleMessage({
		jsonrpc: '2.0',
		id: 12,
		method: 'tools/call',
		params: {
			name: 'search_collections',
			arguments: {
				query: 'shader',
				platform: 'bilibili',
				folder: 'Graphics',
				folderKey: 'bilibili:1001',
				kind: 'video',
				scope: 'all',
				tag: 'graphics',
				archivedOnly: true,
				limit: 10,
				offset: 0,
			},
		},
	});
	const searchData = searchRes.result.structuredContent;
	assert.equal(searchData.total, 1);
	assert.equal(searchData.items[0].key, 'bilibili:BV1xx411c7mD');
	assert.match(searchData.summary, /Showing 1 of 1/);
	assert.match(searchData.summary, /Shader Toy Deep Dive/);
	assert.deepEqual(JSON.parse(searchRes.result.content[0].text), searchData);

	// 3. get_collection_item (found + not_found domain error)
	const detailRes = await server.handleMessage({
		jsonrpc: '2.0',
		id: 13,
		method: 'tools/call',
		params: {name: 'get_collection_item', arguments: {key: 'bilibili:BV1xx411c7mD'}},
	});
	assert.equal(detailRes.result.isError, undefined);
	assert.equal(detailRes.result.structuredContent.userNotes, 'Rewatch chapter 2');
	assert.match(detailRes.result.structuredContent.archivedBody, /raymarching/);

	const missingRes = await server.handleMessage({
		jsonrpc: '2.0',
		id: 14,
		method: 'tools/call',
		params: {name: 'get_collection_item', arguments: {key: 'bilibili:BVmissing'}},
	});
	assert.equal(missingRes.result.isError, true);
	assert.equal(JSON.parse(missingRes.result.content[0].text).error.code, 'not_found');

	// 4. search_library (hits real SQLite library at `dir`)
	const libRes = await server.handleMessage({
		jsonrpc: '2.0',
		id: 15,
		method: 'tools/call',
		params: {
			name: 'search_library',
			arguments: {query: 'JSON-RPC', platform: 'x', folder: 'Engineering', topic: 'mcp', limit: 5},
		},
	});
	const libData = libRes.result.structuredContent;
	assert.equal(libData.total, 1);
	assert.equal(libData.items.length, 1);
	assert.equal(libData.items[0].key, 'x:555001');
	assert.equal(libData.items[0].title, 'Zero Dependency MCP Guide');
	assert.match(libData.items[0].bodyExcerpt, /node:readline/);
	assert.ok(libData.items[0].filepath.startsWith(dir));
});

test('MCP enforces JSON-RPC error codes (-32700, -32600, -32601, -32602, -32603)', async () => {
	const store = {
		...makeMockStore(),
		async listCollectionFolders() {
			throw new TypeError('unexpected boom');
		},
	};
	const server = createMcpServer({store});

	// -32700 Parse error
	const parseErr = await server.handleLine('{not valid json');
	assert.equal(parseErr.error.code, JSON_RPC_ERRORS.PARSE_ERROR);
	assert.equal(parseErr.id, null);

	// Blank lines are ignored silently
	assert.equal(await server.handleLine('   \t  '), null);

	// -32600 Invalid Request
	const invalidReq = await server.handleMessage({jsonrpc: '1.0', id: 1, method: 'ping'});
	assert.equal(invalidReq.error.code, JSON_RPC_ERRORS.INVALID_REQUEST);

	// -32601 Method not found
	const notFoundMethod = await server.handleMessage({
		jsonrpc: '2.0',
		id: 2,
		method: 'resources/list',
	});
	assert.equal(notFoundMethod.error.code, JSON_RPC_ERRORS.METHOD_NOT_FOUND);

	// -32602 Unknown tool
	const unknownTool = await server.handleMessage({
		jsonrpc: '2.0',
		id: 3,
		method: 'tools/call',
		params: {name: 'delete_everything', arguments: {}},
	});
	assert.equal(unknownTool.error.code, JSON_RPC_ERRORS.INVALID_PARAMS);
	assert.match(unknownTool.error.message, /Unknown tool/);

	// -32602 Invalid tool arguments (missing required key, invalid type, extra property)
	const missingKey = await server.handleMessage({
		jsonrpc: '2.0',
		id: 4,
		method: 'tools/call',
		params: {name: 'get_collection_item', arguments: {}},
	});
	assert.equal(missingKey.error.code, JSON_RPC_ERRORS.INVALID_PARAMS);

	const badLimit = await server.handleMessage({
		jsonrpc: '2.0',
		id: 5,
		method: 'tools/call',
		params: {name: 'search_collections', arguments: {limit: 999}},
	});
	assert.equal(badLimit.error.code, JSON_RPC_ERRORS.INVALID_PARAMS);

	const extraProp = await server.handleMessage({
		jsonrpc: '2.0',
		id: 6,
		method: 'tools/call',
		params: {name: 'list_collections', arguments: {write: true}},
	});
	assert.equal(extraProp.error.code, JSON_RPC_ERRORS.INVALID_PARAMS);

	// -32603 Internal error (never leaks raw error message)
	const internalErr = await server.handleMessage({
		jsonrpc: '2.0',
		id: 7,
		method: 'tools/call',
		params: {name: 'list_collections', arguments: {}},
	});
	assert.equal(internalErr.error.code, JSON_RPC_ERRORS.INTERNAL_ERROR);
	assert.doesNotMatch(internalErr.error.message, /boom/);
});

test('bin/mcp.mjs and fetchy mcp preserve strict stdout JSON-RPC purity in child process', async (t) => {
	const dir = await mkdtemp(path.join(tmpdir(), 'fy-mcp-proc-'));
	t.after(() => rm(dir, {recursive: true, force: true}));

	await importLibrary(
		{
			version: 1,
			items: [
				{
					platform: 'bilibili',
					id: 'BV1aa411c7mD',
					sourceUrl: 'https://www.bilibili.com/video/BV1aa411c7mD',
					title: 'Stdio Purity Check',
					body: 'Verified over child process pipes.',
					bodyComplete: true,
					attachments: [],
				},
			],
		},
		{root: dir},
	);

	const messages = [
		{jsonrpc: '2.0', id: 1, method: 'initialize', params: {protocolVersion: '2025-03-26'}},
		{jsonrpc: '2.0', method: 'notifications/initialized'},
		{jsonrpc: '2.0', id: 2, method: 'ping'},
		{jsonrpc: '2.0', id: 3, method: 'tools/list'},
		{
			jsonrpc: '2.0',
			id: 4,
			method: 'tools/call',
			params: {name: 'search_library', arguments: {query: 'Purity'}},
		},
	];

	for (const [script, args] of [
		[MCP_ENTRY, ['--root', dir]],
		[CLI_ENTRY, ['mcp', '--root', dir]],
	]) {
		const res = await runSubprocess(script, args, {stdinLines: messages});
		assert.equal(res.code, 0, res.stderr);
		const rawLines = res.stdout.trim().split('\n');
		assert.equal(rawLines.length, 4, `unexpected stdout lines: ${res.stdout}`);
		const parsed = rawLines.map((line) => JSON.parse(line));
		assert.equal(parsed[0].result.serverInfo.name, 'fetchy');
		assert.deepEqual(parsed[1].result, {});
		assert.equal(parsed[2].result.tools.length, TOOL_DEFINITIONS.length);
		assert.equal(parsed[3].result.structuredContent.items[0].key, 'bilibili:BV1aa411c7mD');
	}
});

test('MCP collections round-trip against real SQLite store when collections.mjs is present', async (t) => {
	const dir = await mkdtemp(path.join(tmpdir(), 'fy-mcp-col-real-'));
	t.after(() => rm(dir, {recursive: true, force: true}));

	const collectionsPath = path.join(REPO_ROOT, 'src/library/collections.mjs');
	const server = createMcpServer({root: dir});
	const res = await server.handleMessage({
		jsonrpc: '2.0',
		id: 1,
		method: 'tools/call',
		params: {name: 'list_collections', arguments: {}},
	});

	if (existsSync(collectionsPath)) {
		assert.equal(res.result.isError, undefined);
		assert.ok(Array.isArray(res.result.structuredContent.platforms));
	} else {
		assert.equal(res.result.isError, true);
		assert.equal(JSON.parse(res.result.content[0].text).error.code, 'unavailable');
	}
});

test('fetchy collections CLI subcommands and fetchy mcp/collections --help dispatch cleanly', async () => {
	// Help checks through bin/fetchy.mjs
	for (const sub of ['mcp', 'collections']) {
		for (const flag of ['--help', '-h']) {
			const res = await runSubprocess(CLI_ENTRY, [sub, flag]);
			assert.equal(res.code, 0, `${sub} ${flag} failed: ${res.stderr}`);
			assert.match(res.stdout, /用法:/);
		}
	}

	const topHelp = await runSubprocess(CLI_ENTRY, ['--help']);
	assert.equal(topHelp.code, 0);
	assert.match(topHelp.stdout, /fetchy collections/);
	assert.match(topHelp.stdout, /fetchy mcp/);

	// Functional subcommands with injected store
	const store = makeMockStore();
	const capture = async (args) => {
		const lines = [];
		const result = await runCollectionsCommand(args, {
			store,
			write: (line) => lines.push(line),
		});
		return {result, text: lines.join('\n')};
	};

	const listOut = await capture(['list', '--platform', 'bilibili', '--json']);
	assert.equal(JSON.parse(listOut.text).platforms.length, 1);
	assert.equal(JSON.parse(listOut.text).platforms[0].platform, 'bilibili');

	const searchOut = await capture([
		'search',
		'shader',
		'--platform',
		'bilibili',
		'--folder',
		'Graphics',
		'--kind',
		'video',
		'--tag',
		'shader',
		'--recent',
		'--archived',
		'--limit',
		'5',
		'--json',
	]);
	assert.equal(JSON.parse(searchOut.text).total, 1);
	assert.equal(store.calls.queryCollectionItems.at(-1).filters.scope, 'recent');
	assert.equal(store.calls.queryCollectionItems.at(-1).filters.archivedOnly, true);
	assert.equal(store.calls.queryCollectionItems.at(-1).filters.limit, 5);

	const showOut = await capture(['show', 'bilibili:BV1xx411c7mD', '--json']);
	assert.equal(JSON.parse(showOut.text).key, 'bilibili:BV1xx411c7mD');

	await assert.rejects(() => capture(['show', 'bilibili:missing', '--json']), {code: 'not_found'});

	const notesOut = await capture([
		'notes',
		'bilibili:BV1xx411c7mD',
		'--note',
		'Updated note',
		'--tags',
		'webgl, shader, webgl',
		'--json',
	]);
	const updated = JSON.parse(notesOut.text);
	assert.equal(updated.userNotes, 'Updated note');
	assert.deepEqual(updated.userTags, ['webgl', 'shader']);

	await assert.rejects(() => capture(['notes', 'bilibili:BV1xx411c7mD']), {
		code: 'invalid_arguments',
	});

	const statusOut = await capture(['status', '--json']);
	assert.equal(JSON.parse(statusOut.text).platforms[0].status, 'ok');

	const syncOut = await capture(['sync', 'bilibili', '--force', '--json']);
	assert.equal(JSON.parse(syncOut.text).force, true);
	assert.equal(JSON.parse(syncOut.text).syncedItems, 1);

	// Search defaults to limit 20 matching help text
	await capture(['search', '--json']);
	assert.equal(store.calls.queryCollectionItems.at(-1).filters.limit, 20);

	// Failed sync (ok: false) sets non-zero exitCode and prints failure status
	const prevExitCode = process.exitCode;
	try {
		const cooldownStore = {
			...store,
			async syncBilibiliCollections() {
				return {
					ok: false,
					skipped: true,
					platform: 'bilibili',
					inCooldown: true,
					reason: 'cooldown',
					message: 'In cooldown window',
				};
			},
		};
		const lines = [];
		const failedSync = await runCollectionsCommand(['sync', 'bilibili', '--json'], {
			store: cooldownStore,
			write: (l) => lines.push(l),
		});
		assert.equal(failedSync.ok, false);
		assert.equal(process.exitCode, 1);
		assert.equal(JSON.parse(lines.join('\n')).reason, 'cooldown');
	} finally {
		process.exitCode = prevExitCode;
	}

	await assert.rejects(() => capture(['sync', 'unknownsite']), {code: 'unsupported_platform'});
});

test('MCP read-only tools create zero files on missing dir and mutate nothing on read-only DB dir', async (t) => {
	// 1. Non-existent root directory: must NOT create dir or sqlite file
	const parentDir = await mkdtemp(path.join(tmpdir(), 'fy-mcp-ro-missing-'));
	t.after(() => rm(parentDir, {recursive: true, force: true}));
	const missingRoot = path.join(parentDir, 'does-not-exist');
	const missingServer = createMcpServer({root: missingRoot});

	for (const [name, args] of [
		['list_collections', {}],
		['search_collections', {query: 'anything'}],
		['get_collection_item', {key: 'x:1'}],
		['get_item_transcript', {key: 'x:1'}],
		['search_library', {query: 'anything'}],
	]) {
		const res = await missingServer.handleMessage({
			jsonrpc: '2.0',
			id: name,
			method: 'tools/call',
			params: {name, arguments: args},
		});
		assert.equal(res.error, undefined, `tool ${name} should not RPC-error on missing root`);
	}
	assert.equal(existsSync(missingRoot), false, 'MCP reads must never create missing root dir');

	// 2. Immutable / read-only DB directory: zero new files, zero mtime/mode mutations
	const roRoot = await mkdtemp(path.join(tmpdir(), 'fy-mcp-ro-immutable-'));
	t.after(async () => {
		await chmod(roRoot, 0o700).catch(() => {});
		await chmod(path.join(roRoot, 'library.sqlite'), 0o600).catch(() => {});
		await rm(roRoot, {recursive: true, force: true});
	});

	await ingestCollectionPage(
		{
			platform: 'x',
			folder: {id: 'bookmarks', name: 'Bookmarks'},
			items: [
				{
					id: 'ro1',
					kind: 'text',
					title: 'Read Only Note',
					summary: 'Immutable check',
					sourceUrl: 'https://x.com/ro/status/ro1',
					coverUrl:
						'https://cdn.example.com/a.jpg?X-Goog-Signature=bad&wsSecret=bad&wsTime=1&SESSDATA=bad',
				},
			],
			pageIndex: 0,
		},
		{root: roRoot},
	);
	await importLibrary(
		{
			version: 1,
			items: [
				{
					platform: 'x',
					id: 'ro1',
					sourceUrl: 'https://x.com/ro/status/ro1',
					title: 'Read Only Note',
					body: 'Offline immutable text',
					bodyComplete: true,
					attachments: [],
				},
			],
		},
		{root: roRoot},
	);

	const dbFile = path.join(roRoot, 'library.sqlite');
	await chmod(dbFile, 0o400);
	await chmod(roRoot, 0o500);

	const beforeDirEntries = (await readdir(roRoot)).sort();
	const beforeDbStat = await stat(dbFile, {bigint: true});

	const roServer = createMcpServer({root: roRoot});
	const listRes = await roServer.handleMessage({
		jsonrpc: '2.0',
		id: 1,
		method: 'tools/call',
		params: {name: 'list_collections', arguments: {}},
	});
	assert.equal(listRes.result.structuredContent.totalItems, 1);

	const searchRes = await roServer.handleMessage({
		jsonrpc: '2.0',
		id: 2,
		method: 'tools/call',
		params: {name: 'search_collections', arguments: {query: 'Read Only'}},
	});
	assert.equal(searchRes.result.structuredContent.total, 1);

	const itemRes = await roServer.handleMessage({
		jsonrpc: '2.0',
		id: 3,
		method: 'tools/call',
		params: {name: 'get_collection_item', arguments: {key: 'x:ro1'}},
	});
	assert.equal(itemRes.result.structuredContent.key, 'x:ro1');
	const itemJson = JSON.stringify(itemRes.result.structuredContent);
	assert.doesNotMatch(itemJson, /X-Goog-Signature|wsSecret|wsTime|SESSDATA/);

	const libRes = await roServer.handleMessage({
		jsonrpc: '2.0',
		id: 4,
		method: 'tools/call',
		params: {name: 'search_library', arguments: {query: 'immutable'}},
	});
	assert.equal(libRes.result.structuredContent.total, 1);

	const afterDirEntries = (await readdir(roRoot)).sort();
	const afterDbStat = await stat(dbFile, {bigint: true});
	assert.deepEqual(afterDirEntries, beforeDirEntries);
	assert.equal(afterDbStat.mtimeNs, beforeDbStat.mtimeNs);
	assert.equal(afterDbStat.mode, beforeDbStat.mode);
});

test('MCP JSON-RPC 2.0 batches, filtered recentCount, and CLI failed sync exit status 1', async (t) => {
	// JSON-RPC 2.0 batch support
	const input = new PassThrough();
	const output = new PassThrough();
	const chunks = [];
	output.on('data', (c) => chunks.push(c));

	const store = makeMockStore();
	const done = startMcpServer({store, version: '0.5.0-batch', input, output});

	// Empty batch -> -32600
	input.write(JSON.stringify([]) + '\n');
	// Notification-only batch -> zero output
	input.write(
		JSON.stringify([
			{jsonrpc: '2.0', method: 'notifications/initialized'},
			{jsonrpc: '2.0', method: 'notifications/cancelled'},
		]) + '\n',
	);
	// Mixed batch -> array of responses for requests only
	input.write(
		JSON.stringify([
			{jsonrpc: '2.0', method: 'notifications/initialized'},
			{jsonrpc: '2.0', id: 'b1', method: 'ping'},
			{jsonrpc: '2.0', id: 'b2', method: 'tools/list'},
			{jsonrpc: '1.0', id: 'b3', method: 'ping'},
		]) + '\n',
	);
	input.end();
	const server = await done;
	assert.equal(server.initialized, true);

	const outLines = Buffer.concat(chunks)
		.toString('utf8')
		.trim()
		.split('\n')
		.map((l) => JSON.parse(l));
	assert.equal(outLines.length, 2);
	assert.equal(outLines[0].error.code, JSON_RPC_ERRORS.INVALID_REQUEST);
	assert.ok(Array.isArray(outLines[1]));
	assert.equal(outLines[1].length, 3);
	assert.deepEqual(outLines[1][0], {jsonrpc: '2.0', id: 'b1', result: {}});
	assert.equal(outLines[1][1].id, 'b2');
	assert.equal(outLines[1][1].result.tools.length, TOOL_DEFINITIONS.length);
	assert.equal(outLines[1][2].id, 'b3');
	assert.equal(outLines[1][2].error.code, JSON_RPC_ERRORS.INVALID_REQUEST);

	// Filtered recentCount scoped to platform against real SQLite store
	const dir = await mkdtemp(path.join(tmpdir(), 'fy-mcp-recent-'));
	t.after(() => rm(dir, {recursive: true, force: true}));
	const now = Date.now();
	const old = now - 30 * 24 * 60 * 60 * 1000;

	await ingestCollectionPage(
		{
			platform: 'bilibili',
			folder: {id: '1', name: 'Bili'},
			items: [
				{
					id: 'BV1recent0001',
					kind: 'video',
					title: 'Recent Bili',
					collectedAt: new Date(now - 60_000).toISOString(),
				},
			],
			pageIndex: 0,
		},
		{root: dir, now},
	);
	await ingestCollectionPage(
		{
			platform: 'x',
			folder: {id: 'bookmarks', name: 'Bookmarks'},
			items: [
				{
					id: 'oldtweet1',
					kind: 'text',
					title: 'Old X',
					collectedAt: new Date(old).toISOString(),
				},
			],
			pageIndex: 0,
		},
		{root: dir, now: old},
	);

	const realServer = createMcpServer({root: dir});
	const biliList = await realServer.handleMessage({
		jsonrpc: '2.0',
		id: 1,
		method: 'tools/call',
		params: {name: 'list_collections', arguments: {platform: 'bilibili'}},
	});
	assert.equal(biliList.result.structuredContent.totalItems, 1);
	assert.equal(biliList.result.structuredContent.recentCount, 1);

	const xList = await realServer.handleMessage({
		jsonrpc: '2.0',
		id: 2,
		method: 'tools/call',
		params: {name: 'list_collections', arguments: {platform: 'x'}},
	});
	assert.equal(xList.result.structuredContent.totalItems, 1);
	assert.equal(xList.result.structuredContent.recentCount, 0);

	// Real CLI subprocess exits with code 1 when bilibili sync is in cooldown/circuitBroken
	await recordSyncFailure('bilibili', {reason: 'rate_limited', message: 'HTTP 429'}, {root: dir});
	const syncProc = await runSubprocess(CLI_ENTRY, [
		'collections',
		'sync',
		'bilibili',
		'--root',
		dir,
		'--json',
	]);
	assert.equal(syncProc.code, 1, `expected exit code 1, got ${syncProc.code}: ${syncProc.stdout}`);
	assert.equal(JSON.parse(syncProc.stdout).ok, false);
	assert.equal(JSON.parse(syncProc.stdout).circuitBroken, true);
});

test('Agent Skill, Claude plugin manifests, package.json files, and zero-dependency invariants', async () => {
	const pkg = JSON.parse(await readFile(path.join(REPO_ROOT, 'package.json'), 'utf8'));

	// Zero runtime dependencies & package files include skills and .claude-plugin
	assert.deepEqual(Object.keys(pkg.dependencies ?? {}), []);
	assert.ok(pkg.files.includes('skills'));
	assert.ok(pkg.files.includes('.claude-plugin'));

	// Root .mcp.json MUST NOT exist (inline mcpServers in plugin.json only)
	assert.equal(existsSync(path.join(REPO_ROOT, '.mcp.json')), false);

	// .claude-plugin/plugin.json
	const plugin = JSON.parse(
		await readFile(path.join(REPO_ROOT, '.claude-plugin/plugin.json'), 'utf8'),
	);
	assert.equal(plugin.name, 'fetchy');
	assert.equal(plugin.version, pkg.version);
	assert.equal(plugin.license, 'AGPL-3.0-only');
	assert.equal(plugin.skills, './skills/fetchy');
	assert.deepEqual(plugin.mcpServers, {
		fetchy: {
			command: 'fetchy',
			args: ['mcp'],
		},
	});

	// .claude-plugin/marketplace.json
	const marketplace = JSON.parse(
		await readFile(path.join(REPO_ROOT, '.claude-plugin/marketplace.json'), 'utf8'),
	);
	assert.equal(marketplace.name, 'fetchy');
	assert.ok(marketplace.owner?.name);
	assert.ok(Array.isArray(marketplace.plugins) && marketplace.plugins.length >= 1);
	const entry = marketplace.plugins.find((p) => p.name === 'fetchy');
	assert.ok(entry);
	assert.equal(entry.source, './');
	assert.equal(entry.version, pkg.version);

	// skills/fetchy/SKILL.md YAML frontmatter + references/cli-reference.md
	const skillMd = await readFile(path.join(REPO_ROOT, 'skills/fetchy/SKILL.md'), 'utf8');
	const fmMatch = /^---\r?\n([\s\S]*?)\r?\n---\r?\n/.exec(skillMd);
	assert.ok(fmMatch, 'SKILL.md must start with YAML frontmatter');
	const fm = fmMatch[1];
	assert.match(fm, /^name:\s*fetchy\s*$/m);
	assert.match(fm, /^description:\s*.{20,}$/m);
	assert.match(skillMd, /fetchy mcp/);
	assert.match(skillMd, /fetchy collections/);
	assert.match(skillMd, /references\/cli-reference\.md/);

	const refMd = await readFile(
		path.join(REPO_ROOT, 'skills/fetchy/references/cli-reference.md'),
		'utf8',
	);
	assert.ok(refMd.trim().length > 500);
	for (const cmd of [
		'fetchy get',
		'fetchy info',
		'fetchy batch',
		'fetchy auth',
		'fetchy accounts',
		'fetchy collections',
		'fetchy library',
		'fetchy mcp',
		'fetchy doctor',
	]) {
		assert.ok(refMd.includes(cmd), `cli-reference.md must document ${cmd}`);
	}
	assert.match(refMd, /EngineError/);

	// Open-source hygiene: no personal filesystem paths or private internal prefixes in public dirs
	async function collectFiles(dir) {
		const out = [];
		for (const item of await readdir(dir, {withFileTypes: true})) {
			const full = path.join(dir, item.name);
			if (item.isDirectory()) out.push(...(await collectFiles(full)));
			else out.push(full);
		}
		return out;
	}
	const publicFiles = [
		...(await collectFiles(path.join(REPO_ROOT, 'skills'))),
		...(await collectFiles(path.join(REPO_ROOT, '.claude-plugin'))),
		...(await collectFiles(path.join(REPO_ROOT, 'src/mcp'))),
	];
	for (const file of publicFiles) {
		const content = await readFile(file, 'utf8');
		assert.doesNotMatch(
			content,
			/\/Users\/|\/home\/|file:\/\/|router\/feat\/|router\/fix\//i,
			`Unexpected local or private path in ${path.relative(REPO_ROOT, file)}`,
		);
		const urls = content.match(/https?:\/\/[^\s)"'`>]+/g) ?? [];
		for (const url of urls) {
			const host = new URL(url.replace(/[.,;:]+$/, '')).hostname.toLowerCase();
			assert.ok(
				[
					'github.com',
					'0xfango.github.io',
					'www.bilibili.com',
					'space.bilibili.com',
					'x.com',
					'www.youtube.com',
					'example.com',
				].includes(host) || host.endsWith('.bilibili.com'),
				`Unexpected external host "${host}" in ${path.relative(REPO_ROOT, file)}`,
			);
		}
	}
});

test('MCP read-only default gating vs --allow-write and --allow-download opt-in tools', async (t) => {
	const dir = await mkdtemp(path.join(tmpdir(), 'fy-mcp-optin-'));
	t.after(() => rm(dir, {recursive: true, force: true}));

	await ingestCollectionPage(
		{
			platform: 'bilibili',
			folder: {id: '2001', name: 'OptIn'},
			items: [
				{
					id: 'BV1opt000001',
					kind: 'video',
					title: 'Opt-in Test Video',
					author: 'Author',
					sourceUrl: 'https://www.bilibili.com/video/BV1opt000001/',
				},
			],
			pageIndex: 0,
		},
		{root: dir},
	);
	await saveCollectionItemTranscript(
		'bilibili:BV1opt000001',
		{text: 'Initial transcript text', language: 'en', method: 'whisper'},
		{root: dir},
	);

	// 1. Default read-only server: get_item_transcript works, write/download tools are hidden and rejected
	const roServer = createMcpServer({root: dir});
	const roTools = (await roServer.handleMessage({jsonrpc: '2.0', id: 1, method: 'tools/list'}))
		.result.tools;
	assert.equal(roTools.length, TOOL_DEFINITIONS.length);
	assert.ok(roTools.some((tool) => tool.name === 'get_item_transcript'));
	assert.ok(!roTools.some((tool) => tool.name === 'update_collection_notes'));
	assert.ok(!roTools.some((tool) => tool.name === 'save_item_transcript'));
	assert.ok(!roTools.some((tool) => tool.name === 'archive_item'));

	const readTr = await roServer.handleMessage({
		jsonrpc: '2.0',
		id: 2,
		method: 'tools/call',
		params: {name: 'get_item_transcript', arguments: {key: 'bilibili:BV1opt000001'}},
	});
	assert.equal(readTr.result.isError, undefined);
	assert.equal(readTr.result.structuredContent.text, 'Initial transcript text');

	const missingTr = await roServer.handleMessage({
		jsonrpc: '2.0',
		id: 3,
		method: 'tools/call',
		params: {name: 'get_item_transcript', arguments: {key: 'bilibili:missing'}},
	});
	assert.equal(missingTr.result.isError, true);
	assert.equal(JSON.parse(missingTr.result.content[0].text).error.code, 'not_found');

	for (const [disabledName, disabledArgs] of [
		['update_collection_notes', {key: 'bilibili:BV1opt000001', userNotes: 'nope'}],
		['save_item_transcript', {key: 'bilibili:BV1opt000001', text: 'nope'}],
		['archive_item', {url: 'https://www.bilibili.com/video/BV1opt000001/'}],
	]) {
		const res = await roServer.handleMessage({
			jsonrpc: '2.0',
			id: disabledName,
			method: 'tools/call',
			params: {name: disabledName, arguments: disabledArgs},
		});
		assert.equal(res.result.isError, true, `${disabledName} must be rejected when disabled`);
		assert.equal(JSON.parse(res.result.content[0].text).error.code, 'tool_disabled');
	}

	// 2. allowWrite: true exposes write tools with readOnlyHint: false and persists to real SQLite
	const writeServer = createMcpServer({root: dir, allowWrite: true});
	const writeTools = (
		await writeServer.handleMessage({jsonrpc: '2.0', id: 10, method: 'tools/list'})
	).result.tools;
	assert.equal(writeTools.length, TOOL_DEFINITIONS.length + WRITE_TOOL_DEFINITIONS.length);
	for (const writeName of ['update_collection_notes', 'save_item_transcript']) {
		const def = writeTools.find((tool) => tool.name === writeName);
		assert.ok(def, `expected ${writeName} in tools/list`);
		assert.equal(def.annotations.readOnlyHint, false);
	}
	assert.ok(!writeTools.some((tool) => tool.name === 'archive_item'));

	const notesRes = await writeServer.handleMessage({
		jsonrpc: '2.0',
		id: 11,
		method: 'tools/call',
		params: {
			name: 'update_collection_notes',
			arguments: {
				key: 'bilibili:BV1opt000001',
				userNotes: 'Written via MCP',
				userTags: ['mcp', 'notes'],
			},
		},
	});
	assert.equal(notesRes.result.isError, undefined);
	assert.equal(notesRes.result.structuredContent.userNotes, 'Written via MCP');
	assert.deepEqual(notesRes.result.structuredContent.userTags, ['mcp', 'notes']);

	const saveTrRes = await writeServer.handleMessage({
		jsonrpc: '2.0',
		id: 12,
		method: 'tools/call',
		params: {
			name: 'save_item_transcript',
			arguments: {
				key: 'bilibili:BV1opt000001',
				text: 'Updated transcript via MCP',
				segments: [{start: 0, end: 3.5, text: 'Updated transcript via MCP'}],
				language: 'en',
				method: 'whisper',
				modelId: 'whisper-large-v3',
				durationSec: 3.5,
			},
		},
	});
	assert.equal(saveTrRes.result.isError, undefined);
	assert.equal(saveTrRes.result.structuredContent.text, 'Updated transcript via MCP');

	// Verify persisted via read-only server
	const verifyItem = await roServer.handleMessage({
		jsonrpc: '2.0',
		id: 13,
		method: 'tools/call',
		params: {name: 'get_collection_item', arguments: {key: 'bilibili:BV1opt000001'}},
	});
	assert.equal(verifyItem.result.structuredContent.userNotes, 'Written via MCP');
	assert.equal(verifyItem.result.structuredContent.transcript.text, 'Updated transcript via MCP');

	// 3. allowDownload: true exposes archive_item, validates URLs, delegates cleanly, and never leaks signed URLs
	const archiveCalls = [];
	const downloadServer = createMcpServer({
		root: dir,
		allowDownload: true,
		archiveItem: async (params, opts) => {
			archiveCalls.push({params, opts});
			if (params.url.includes('fail-signed')) {
				throw Object.assign(
					new Error(
						'Download failed for https://cdn.example.com/v.mp4?xsec_token=TOPSECRET&sig=BADSIG&x-amz-signature=AMZSECRET',
					),
					{code: 'network_error'},
				);
			}
			return {
				platform: 'bilibili',
				id: 'BV1opt000001',
				key: 'bilibili:BV1opt000001',
				title: 'Opt-in Test Video',
				kind: params.audioOnly ? 'audio' : 'video',
				filepath: path.join(dir, 'media', 'test.m4a'),
				offlinePage: path.join(dir, 'works', 'bilibili-BV1opt000001', 'index.html'),
				taskId: 'task-99',
				status: 'added',
			};
		},
	});
	const dlTools = (
		await downloadServer.handleMessage({jsonrpc: '2.0', id: 20, method: 'tools/list'})
	).result.tools;
	assert.equal(dlTools.length, TOOL_DEFINITIONS.length + DOWNLOAD_TOOL_DEFINITIONS.length);
	const archiveDef = dlTools.find((tool) => tool.name === 'archive_item');
	assert.ok(archiveDef);
	assert.equal(archiveDef.annotations.readOnlyHint, false);

	// Reject non-http(s) URLs and URLs with embedded credentials
	for (const badUrl of [
		'file:///etc/passwd',
		'javascript:alert(1)',
		'not a url',
		'https://user:pass@example.com/video',
		'https://tokenonly@example.com/video',
	]) {
		const badRes = await downloadServer.handleMessage({
			jsonrpc: '2.0',
			id: badUrl,
			method: 'tools/call',
			params: {name: 'archive_item', arguments: {url: badUrl}},
		});
		assert.equal(badRes.error.code, JSON_RPC_ERRORS.INVALID_PARAMS);
	}

	// Reject malformed fromBrowser specs
	for (const badBrowser of ['../chrome', 'chrome:..', 'chrome:.', 'chrome:a/b', 'chrome;id']) {
		const badRes = await downloadServer.handleMessage({
			jsonrpc: '2.0',
			id: badBrowser,
			method: 'tools/call',
			params: {
				name: 'archive_item',
				arguments: {url: 'https://www.bilibili.com/video/BV1opt000001/', fromBrowser: badBrowser},
			},
		});
		assert.equal(badRes.error.code, JSON_RPC_ERRORS.INVALID_PARAMS);
	}

	// Default Node API archive_item without browser adapter rejects fromBrowser explicitly
	const defaultDownloadServer = createMcpServer({root: dir, allowDownload: true});
	const noAdapterRes = await defaultDownloadServer.handleMessage({
		jsonrpc: '2.0',
		id: 'no-adapter',
		method: 'tools/call',
		params: {
			name: 'archive_item',
			arguments: {
				url: 'https://www.bilibili.com/video/BV1opt000001/',
				fromBrowser: 'chrome',
			},
		},
	});
	assert.equal(noAdapterRes.result.isError, true);
	assert.equal(JSON.parse(noAdapterRes.result.content[0].text).error.code, 'invalid_options');

	// Clean delegation
	const dlRes = await downloadServer.handleMessage({
		jsonrpc: '2.0',
		id: 21,
		method: 'tools/call',
		params: {
			name: 'archive_item',
			arguments: {
				url: 'https://www.bilibili.com/video/BV1opt000001/',
				audioOnly: true,
				fromBrowser: 'chrome',
			},
		},
	});
	assert.equal(dlRes.result.isError, undefined);
	assert.equal(dlRes.result.structuredContent.kind, 'audio');
	assert.equal(archiveCalls[0].params.audioOnly, true);
	assert.equal(archiveCalls[0].params.fromBrowser, 'chrome');
	assert.equal(archiveCalls[0].opts.root, dir);

	// Signed URL leakage guard in error messages
	const errRes = await downloadServer.handleMessage({
		jsonrpc: '2.0',
		id: 22,
		method: 'tools/call',
		params: {
			name: 'archive_item',
			arguments: {url: 'https://example.com/fail-signed'},
		},
	});
	assert.equal(errRes.result.isError, true);
	const errText = errRes.result.content[0].text;
	assert.equal(JSON.parse(errText).error.code, 'network_error');
	assert.doesNotMatch(errText, /TOPSECRET|BADSIG|AMZSECRET|xsec_token|x-amz-signature/);

	// 4. Child process CLI flag forwarding (--allow-write, --allow-download)
	const listReq = [{jsonrpc: '2.0', id: 1, method: 'tools/list'}];
	const cliWrite = await runSubprocess(CLI_ENTRY, ['mcp', '--root', dir, '--allow-write'], {
		stdinLines: listReq,
	});
	assert.equal(cliWrite.code, 0, cliWrite.stderr);
	const cliWriteNames = JSON.parse(cliWrite.stdout.trim()).result.tools.map((x) => x.name);
	assert.ok(cliWriteNames.includes('update_collection_notes'));
	assert.ok(cliWriteNames.includes('save_item_transcript'));
	assert.ok(!cliWriteNames.includes('archive_item'));

	const cliBoth = await runSubprocess(
		MCP_ENTRY,
		['--root', dir, '--allow-write', '--allow-download'],
		{stdinLines: listReq},
	);
	assert.equal(cliBoth.code, 0, cliBoth.stderr);
	const cliBothNames = JSON.parse(cliBoth.stdout.trim()).result.tools.map((x) => x.name);
	assert.ok(cliBothNames.includes('update_collection_notes'));
	assert.ok(cliBothNames.includes('save_item_transcript'));
	assert.ok(cliBothNames.includes('archive_item'));

	// 5. End-to-end bin/fetchy.mjs CLI routing for collections transcript & export
	const cliTr = await runSubprocess(CLI_ENTRY, [
		'collections',
		'transcript',
		'bilibili:BV1opt000001',
		'--root',
		dir,
		'--json',
	]);
	assert.equal(cliTr.code, 0, cliTr.stderr);
	assert.equal(JSON.parse(cliTr.stdout).text, 'Updated transcript via MCP');

	const cliExport = await runSubprocess(CLI_ENTRY, ['collections', 'export', '--root', dir]);
	assert.equal(cliExport.code, 0, cliExport.stderr);
	const exportedSnap = JSON.parse(cliExport.stdout);
	assert.equal(exportedSnap.schemaVersion, 1);
	assert.equal(exportedSnap.items[0].key, 'bilibili:BV1opt000001');
	assert.equal(exportedSnap.items[0].transcript.text, 'Updated transcript via MCP');
});
