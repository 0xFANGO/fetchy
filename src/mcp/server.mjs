import {readFileSync} from 'node:fs';
import {mkdtemp, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {createInterface} from 'node:readline';
import {downloadAudio} from '../audio.mjs';
import {downloadVideo} from '../index.mjs';
import {
	importLibrary,
	libraryRoot,
	searchLibrary as defaultSearchLibrary,
} from '../library/index.mjs';
import {entryIdentity} from '../library/content.mjs';
import {problem} from '../library/storage.mjs';
import {resolveTarget} from '../urls.mjs';

export const JSON_RPC_ERRORS = Object.freeze({
	PARSE_ERROR: -32700,
	INVALID_REQUEST: -32600,
	METHOD_NOT_FOUND: -32601,
	INVALID_PARAMS: -32602,
	INTERNAL_ERROR: -32603,
});

const DEFAULT_PROTOCOL_VERSION = '2025-03-26';
const SUPPORTED_PROTOCOL_VERSIONS = new Set(['2025-03-26', '2025-06-18', '2024-11-05']);

const READ_ONLY_ANNOTATIONS = Object.freeze({
	readOnlyHint: true,
	destructiveHint: false,
	idempotentHint: true,
	openWorldHint: false,
});

const WRITE_ANNOTATIONS = Object.freeze({
	readOnlyHint: false,
	destructiveHint: false,
	idempotentHint: true,
	openWorldHint: false,
});

const DOWNLOAD_ANNOTATIONS = Object.freeze({
	readOnlyHint: false,
	destructiveHint: false,
	idempotentHint: false,
	openWorldHint: true,
});

export const TOOL_DEFINITIONS = Object.freeze([
	{
		name: 'list_collections',
		description:
			'List synced platforms, sync health/cooldown status, and collection folders with item counts from Fetchy local index.',
		inputSchema: {
			type: 'object',
			properties: {
				platform: {
					type: 'string',
					description: 'Optional platform filter (e.g. bilibili, xiaohongshu, douyin, x, youtube).',
				},
			},
			additionalProperties: false,
		},
		annotations: READ_ONLY_ANNOTATIONS,
	},
	{
		name: 'search_collections',
		description:
			'Search synced bookmarks and collections locally by keyword, platform, folder, media kind, scope, tag, or offline archive status.',
		inputSchema: {
			type: 'object',
			properties: {
				query: {
					type: 'string',
					description: 'Search keyword matching title, author, summary, notes, or tags.',
				},
				platform: {
					type: 'string',
					description: 'Filter by platform id (e.g. bilibili, xiaohongshu, douyin, x, youtube).',
				},
				folder: {
					type: 'string',
					description: 'Filter by collection folder name or id.',
				},
				folderKey: {
					type: 'string',
					description: 'Filter by exact folder key (platform:folderId).',
				},
				kind: {
					type: 'string',
					description: 'Filter by item kind (e.g. video, post, audio).',
				},
				scope: {
					type: 'string',
					description: 'Filter scope (e.g. all, recent).',
				},
				tag: {
					type: 'string',
					description: 'Filter by user tag.',
				},
				archivedOnly: {
					type: 'boolean',
					description: 'When true, only return items already archived offline.',
				},
				limit: {
					type: 'integer',
					minimum: 1,
					maximum: 200,
					description: 'Maximum number of items to return (default 20, max 200).',
				},
				offset: {
					type: 'integer',
					minimum: 0,
					description: 'Pagination offset (default 0).',
				},
			},
			additionalProperties: false,
		},
		annotations: READ_ONLY_ANNOTATIONS,
	},
	{
		name: 'get_collection_item',
		description:
			'Read full details of one bookmarked collection item by key (platform:id), including metadata, user notes, user tags, folder memberships, transcript, archived paths, and full archived text body when available offline.',
		inputSchema: {
			type: 'object',
			properties: {
				key: {
					type: 'string',
					minLength: 1,
					description: 'Item key in platform:id format (e.g. bilibili:BV1xx411c7mD).',
				},
			},
			required: ['key'],
			additionalProperties: false,
		},
		annotations: READ_ONLY_ANNOTATIONS,
	},
	{
		name: 'get_item_transcript',
		description:
			'Read the saved transcript for one item by key (platform:id), including full text, timestamped segments, language, method, modelId, and duration.',
		inputSchema: {
			type: 'object',
			properties: {
				key: {
					type: 'string',
					minLength: 1,
					description: 'Item key in platform:id format (e.g. bilibili:BV1xx411c7mD).',
				},
			},
			required: ['key'],
			additionalProperties: false,
		},
		annotations: READ_ONLY_ANNOTATIONS,
	},
	{
		name: 'search_library',
		description:
			'Search already-archived offline works (videos, audio, posts, web articles) stored in Fetchy local library.',
		inputSchema: {
			type: 'object',
			properties: {
				query: {
					type: 'string',
					description: 'Search keyword matching title, author, body, notes, topics, or folders.',
				},
				platform: {
					type: 'string',
					description:
						'Filter by platform id (e.g. bilibili, youtube, xiaohongshu, douyin, x, web).',
				},
				folder: {
					type: 'string',
					description: 'Filter by folder id or name.',
				},
				topic: {
					type: 'string',
					description: 'Filter by topic tag.',
				},
				limit: {
					type: 'integer',
					minimum: 1,
					maximum: 200,
					description: 'Maximum number of archived works to return (default 20, max 200).',
				},
			},
			additionalProperties: false,
		},
		annotations: READ_ONLY_ANNOTATIONS,
	},
]);

export const WRITE_TOOL_DEFINITIONS = Object.freeze([
	{
		name: 'update_collection_notes',
		description:
			'Update user notes and/or user tags on an existing collection item by key (platform:id). Requires --allow-write.',
		inputSchema: {
			type: 'object',
			properties: {
				key: {
					type: 'string',
					minLength: 1,
					description: 'Item key in platform:id format (e.g. bilibili:BV1xx411c7mD).',
				},
				userNotes: {
					type: 'string',
					description: 'Updated user notes text.',
				},
				userTags: {
					type: 'array',
					items: {type: 'string'},
					description: 'Updated user tags list.',
				},
			},
			required: ['key'],
			additionalProperties: false,
		},
		annotations: WRITE_ANNOTATIONS,
	},
	{
		name: 'save_item_transcript',
		description:
			'Save or update a transcript for one item key (platform:id). Requires --allow-write.',
		inputSchema: {
			type: 'object',
			properties: {
				key: {
					type: 'string',
					minLength: 1,
					description: 'Item key in platform:id format (e.g. bilibili:BV1xx411c7mD).',
				},
				text: {
					type: 'string',
					description: 'Full transcript text.',
				},
				segments: {
					type: 'array',
					description: 'Optional timestamped transcript segments.',
					items: {
						type: 'object',
						properties: {
							start: {type: 'number', minimum: 0},
							end: {type: 'number', minimum: 0},
							text: {type: 'string'},
						},
						required: ['text'],
						additionalProperties: false,
					},
				},
				language: {
					type: 'string',
					description: 'Optional ISO language code (e.g. zh, en).',
				},
				method: {
					type: 'string',
					description: 'Optional transcription method (e.g. whisper, subtitle).',
				},
				modelId: {
					type: 'string',
					description: 'Optional transcription model identifier.',
				},
				durationSec: {
					type: 'number',
					minimum: 0,
					description: 'Optional media duration in seconds.',
				},
			},
			required: ['key'],
			additionalProperties: false,
		},
		annotations: WRITE_ANNOTATIONS,
	},
]);

export const DOWNLOAD_TOOL_DEFINITIONS = Object.freeze([
	{
		name: 'archive_item',
		description:
			'Download and archive a media URL or post into Fetchy local library. Requires --allow-download.',
		inputSchema: {
			type: 'object',
			properties: {
				url: {
					type: 'string',
					minLength: 1,
					description: 'HTTP or HTTPS URL of the media item or post to archive.',
				},
				audioOnly: {
					type: 'boolean',
					description: 'When true, extract audio only (.m4a).',
				},
				fromBrowser: {
					type: 'string',
					description: 'Optional local browser cookie source (e.g. chrome, ego, safari).',
				},
			},
			required: ['url'],
			additionalProperties: false,
		},
		annotations: DOWNLOAD_ANNOTATIONS,
	},
]);

const WRITE_TOOL_NAMES = new Set(WRITE_TOOL_DEFINITIONS.map((t) => t.name));
const DOWNLOAD_TOOL_NAMES = new Set(DOWNLOAD_TOOL_DEFINITIONS.map((t) => t.name));

class RpcError extends Error {
	constructor(code, message) {
		super(message);
		this.name = 'RpcError';
		this.rpcCode = code;
	}
}

const isPlainObject = (value) =>
	value !== null && typeof value === 'object' && !Array.isArray(value);

function readPackageVersion() {
	try {
		const pkg = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8'));
		return typeof pkg.version === 'string' && pkg.version ? pkg.version : '0.0.0';
	} catch {
		return '0.0.0';
	}
}

let collectionsModulePromise = null;
async function loadCollectionsModule() {
	if (!collectionsModulePromise) {
		collectionsModulePromise = import('../library/collections.mjs').catch((err) => {
			collectionsModulePromise = null;
			if (err?.code === 'ERR_MODULE_NOT_FOUND') {
				throw Object.assign(new Error('Collections store is not available yet.'), {
					code: 'unavailable',
				});
			}
			throw err;
		});
	}
	return collectionsModulePromise;
}

async function defaultArchiveItem({url, audioOnly = false, fromBrowser}, options = {}) {
	if (fromBrowser) {
		throw problem('invalid_options', 'fromBrowser requires CLI/desktop browser cookie adapter.');
	}
	const root = libraryRoot(options);
	const tmp = await mkdtemp(path.join(tmpdir(), 'fetchy-mcp-archive-'));
	try {
		const target = await resolveTarget(url);
		const downloaded = audioOnly
			? await downloadAudio(target.url, {outputDir: tmp, audioFromVideo: true})
			: await downloadVideo(target.url, {outputDir: tmp});
		const isAudio = downloaded.kind === 'audio' || audioOnly;
		const kind = isAudio ? 'audio' : 'video';
		const entry = {
			platform: downloaded.platform || target.platform,
			id: downloaded.id || target.id,
			sourceUrl: target.url,
			title:
				downloaded.title || path.basename(downloaded.filepath, path.extname(downloaded.filepath)),
			kind,
			body: '',
			bodyComplete: true,
			attachments: [
				{
					kind,
					mimeType: isAudio ? 'audio/mp4' : 'video/mp4',
					name: path.basename(downloaded.filepath),
					path: path.relative(tmp, downloaded.filepath),
				},
			],
		};
		const task = await importLibrary({version: 1, items: [entry]}, {root, sourceDir: tmp});
		const {key} = entryIdentity(entry);
		const [record] = await defaultSearchLibrary({key}, {root});
		const saved = record?.attachments.find((a) => a.kind === kind && a.path);
		return {
			platform: entry.platform,
			id: record?.id ?? entry.id,
			key,
			title: record?.title || entry.title,
			kind,
			filepath: saved ? path.join(root, saved.path) : (record?.filepath ?? null),
			offlinePage: record?.filepath ?? null,
			taskId: task.id,
			status: task.items[0]?.status ?? 'added',
		};
	} finally {
		await rm(tmp, {recursive: true, force: true});
	}
}

function resolveStore(customStore, customArchiveItem) {
	return {
		async listCollectionFolders(options) {
			if (customStore?.listCollectionFolders) return customStore.listCollectionFolders(options);
			const mod = await loadCollectionsModule();
			return mod.listCollectionFolders(options);
		},
		async queryCollectionItems(filters, options) {
			if (customStore?.queryCollectionItems)
				return customStore.queryCollectionItems(filters, options);
			const mod = await loadCollectionsModule();
			return mod.queryCollectionItems(filters, options);
		},
		async getCollectionItem(key, options) {
			if (customStore?.getCollectionItem) return customStore.getCollectionItem(key, options);
			const mod = await loadCollectionsModule();
			return mod.getCollectionItem(key, options);
		},
		async getCollectionItemTranscript(key, options) {
			if (customStore?.getCollectionItemTranscript)
				return customStore.getCollectionItemTranscript(key, options);
			const mod = await loadCollectionsModule();
			return mod.getCollectionItemTranscript(key, options);
		},
		async updateCollectionItemNotes(key, patch, options) {
			if (customStore?.updateCollectionItemNotes)
				return customStore.updateCollectionItemNotes(key, patch, options);
			const mod = await loadCollectionsModule();
			return mod.updateCollectionItemNotes(key, patch, options);
		},
		async saveCollectionItemTranscript(key, payload, options) {
			if (customStore?.saveCollectionItemTranscript)
				return customStore.saveCollectionItemTranscript(key, payload, options);
			const mod = await loadCollectionsModule();
			return mod.saveCollectionItemTranscript(key, payload, options);
		},
		async searchLibrary(filters, options) {
			if (customStore?.searchLibrary) return customStore.searchLibrary(filters, options);
			return defaultSearchLibrary(filters, options);
		},
		async archiveItem(params, options) {
			if (typeof customArchiveItem === 'function') return customArchiveItem(params, options);
			if (customStore?.archiveItem) return customStore.archiveItem(params, options);
			return defaultArchiveItem(params, options);
		},
	};
}

function assertAllowedKeys(args, allowed, toolName) {
	for (const key of Object.keys(args)) {
		if (!allowed.has(key)) {
			throw new RpcError(
				JSON_RPC_ERRORS.INVALID_PARAMS,
				`Unknown argument "${key}" for tool "${toolName}".`,
			);
		}
	}
}

function optionalString(args, key) {
	const value = args[key];
	if (value === undefined) return undefined;
	if (typeof value !== 'string') {
		throw new RpcError(JSON_RPC_ERRORS.INVALID_PARAMS, `Argument "${key}" must be a string.`);
	}
	const trimmed = value.trim();
	return trimmed ? trimmed : undefined;
}

function optionalBoolean(args, key) {
	const value = args[key];
	if (value === undefined) return undefined;
	if (typeof value !== 'boolean') {
		throw new RpcError(JSON_RPC_ERRORS.INVALID_PARAMS, `Argument "${key}" must be a boolean.`);
	}
	return value;
}

function optionalInt(args, key, {min = 0, max = 200, fallback} = {}) {
	const value = args[key];
	if (value === undefined) return fallback;
	if (!Number.isSafeInteger(value) || value < min || value > max) {
		throw new RpcError(
			JSON_RPC_ERRORS.INVALID_PARAMS,
			`Argument "${key}" must be an integer between ${min} and ${max}.`,
		);
	}
	return value;
}

function summarizeCollectionSearch(result) {
	const items = Array.isArray(result?.items) ? result.items : [];
	const total = Number.isFinite(result?.total) ? result.total : items.length;
	const offset = Number.isFinite(result?.offset) ? result.offset : 0;
	if (!items.length) {
		return total > 0
			? `No collection items at offset ${offset} (${total} total matches).`
			: 'No matching collection items found.';
	}
	const lines = [
		`Showing ${items.length} of ${total} collection item${total === 1 ? '' : 's'}${offset ? ` (offset ${offset})` : ''}:`,
	];
	for (const [index, item] of items.entries()) {
		const parts = [
			`${offset + index + 1}. [${item.platform || 'unknown'}] ${item.title || item.key}`,
		];
		if (item.author) parts.push(`by ${item.author}`);
		parts.push(`(${item.key})`);
		if (item.archived) parts.push('[archived]');
		lines.push(parts.join(' '));
	}
	return lines.join('\n');
}

function formatLibraryWork(work) {
	const body = typeof work.body === 'string' ? work.body : '';
	return {
		key: work.key,
		platform: work.platform,
		id: work.id,
		kind: work.kind ?? 'post',
		title: work.customTitle || work.title || '',
		author: work.author ?? '',
		status: work.status ?? 'complete',
		sourceUrl: work.sourceUrl ?? null,
		savedAt: work.savedAt ?? null,
		folders: Array.isArray(work.folders) ? work.folders.map((f) => ({id: f.id, name: f.name})) : [],
		topics: Array.isArray(work.topics) ? work.topics : [],
		notes: work.notes ?? '',
		summary: work.summary ?? '',
		filepath: work.filepath ?? null,
		savedDir: work.savedDir ?? null,
		savedFiles: Array.isArray(work.savedFiles) ? work.savedFiles : [],
		attachments: Array.isArray(work.attachments)
			? work.attachments.map((a) => ({
					kind: a.kind,
					name: a.name ?? '',
					path: a.path ?? null,
					missing: Boolean(a.missing),
				}))
			: [],
		bodyExcerpt: body.length > 500 ? body.slice(0, 500) + '…' : body,
		bodyLength: body.length,
	};
}

function optionalNumber(args, key, {min = 0} = {}) {
	const value = args[key];
	if (value === undefined) return undefined;
	if (typeof value !== 'number' || !Number.isFinite(value) || value < min) {
		throw new RpcError(
			JSON_RPC_ERRORS.INVALID_PARAMS,
			`Argument "${key}" must be a number >= ${min}.`,
		);
	}
	return value;
}

function optionalStringArray(args, key) {
	const value = args[key];
	if (value === undefined) return undefined;
	if (!Array.isArray(value) || value.some((item) => typeof item !== 'string')) {
		throw new RpcError(
			JSON_RPC_ERRORS.INVALID_PARAMS,
			`Argument "${key}" must be an array of strings.`,
		);
	}
	return value;
}

function optionalSegments(args, key) {
	const value = args[key];
	if (value === undefined) return undefined;
	if (!Array.isArray(value)) {
		throw new RpcError(JSON_RPC_ERRORS.INVALID_PARAMS, `Argument "${key}" must be an array.`);
	}
	return value.map((seg) => {
		if (!isPlainObject(seg)) {
			throw new RpcError(
				JSON_RPC_ERRORS.INVALID_PARAMS,
				`Each entry in "${key}" must be an object.`,
			);
		}
		assertAllowedKeys(seg, new Set(['start', 'end', 'text']), key);
		if (typeof seg.text !== 'string') {
			throw new RpcError(
				JSON_RPC_ERRORS.INVALID_PARAMS,
				`Each entry in "${key}" must include string "text".`,
			);
		}
		const start = optionalNumber(seg, 'start', {min: 0});
		const end = optionalNumber(seg, 'end', {min: 0});
		return {
			...(start !== undefined ? {start} : {}),
			...(end !== undefined ? {end} : {}),
			text: seg.text,
		};
	});
}

function validateHttpUrl(raw) {
	if (typeof raw !== 'string' || !raw.trim() || /[\p{Cc}]/u.test(raw)) {
		throw new RpcError(
			JSON_RPC_ERRORS.INVALID_PARAMS,
			'Argument "url" must be a valid http: or https: URL.',
		);
	}
	let parsed;
	try {
		parsed = new URL(raw.trim());
	} catch {
		throw new RpcError(
			JSON_RPC_ERRORS.INVALID_PARAMS,
			'Argument "url" must be a valid http: or https: URL.',
		);
	}
	if (!['http:', 'https:'].includes(parsed.protocol)) {
		throw new RpcError(
			JSON_RPC_ERRORS.INVALID_PARAMS,
			'Argument "url" must use the http: or https: protocol.',
		);
	}
	if (parsed.username || parsed.password) {
		throw new RpcError(
			JSON_RPC_ERRORS.INVALID_PARAMS,
			'Argument "url" must not contain embedded credentials.',
		);
	}
	return parsed.href;
}

function validateFromBrowser(raw) {
	if (raw === undefined) return undefined;
	const spec = optionalString({fromBrowser: raw}, 'fromBrowser');
	if (!spec) return undefined;
	if (!/^[A-Za-z0-9_-]+(?::[^/\\\0]+)?$/.test(spec)) {
		throw new RpcError(
			JSON_RPC_ERRORS.INVALID_PARAMS,
			'Argument "fromBrowser" must be a valid browser identifier (e.g. chrome or chrome:Profile 1).',
		);
	}
	const colonIdx = spec.indexOf(':');
	if (colonIdx !== -1) {
		const profile = spec.slice(colonIdx + 1);
		if (profile === '.' || profile === '..') {
			throw new RpcError(
				JSON_RPC_ERRORS.INVALID_PARAMS,
				'Argument "fromBrowser" profile name is invalid.',
			);
		}
	}
	return spec;
}

function sanitizePublicErrorMessage(message) {
	if (typeof message !== 'string' || !message.trim()) return 'Tool execution failed.';
	return message
		.replace(/https?:\/\/[^\s"'<>]+/gi, (match) => {
			try {
				const u = new URL(match);
				u.username = '';
				u.password = '';
				u.search = '';
				u.hash = '';
				return u.href;
			} catch {
				return '[redacted-url]';
			}
		})
		.replace(
			/\b(?:xsec_token|access_token|auth_token|token|signature|sig|sign|cookie|sessdata|bili_jct|ct0|web_session|x-amz-signature|x-goog-signature)\s*=\s*[^\s&;"']+/gi,
			'[redacted]',
		);
}

function isDomainError(err) {
	return typeof err?.code === 'string' && /^[a-z][a-z0-9_]*$/.test(err.code);
}

export function createMcpServer({
	root,
	store: customStore,
	archiveItem: customArchiveItem,
	allowWrite = false,
	allowDownload = false,
	version = readPackageVersion(),
	input = process.stdin,
	output = process.stdout,
} = {}) {
	const writeEnabled = allowWrite === true;
	const downloadEnabled = allowDownload === true;
	const activeTools = Object.freeze([
		...TOOL_DEFINITIONS,
		...(writeEnabled ? WRITE_TOOL_DEFINITIONS : []),
		...(downloadEnabled ? DOWNLOAD_TOOL_DEFINITIONS : []),
	]);
	const store = resolveStore(customStore, customArchiveItem);
	const resolvedRoot = root ? libraryRoot({root}) : undefined;
	const storeOptions = () => ({...(resolvedRoot ? {root: resolvedRoot} : {}), readOnly: true});
	const writeStoreOptions = () => (resolvedRoot ? {root: resolvedRoot} : {});

	let initialized = false;
	let rl = null;
	let started = false;
	let closed = false;
	let queue = Promise.resolve();
	let resolveClosed;
	const closedPromise = new Promise((resolve) => {
		resolveClosed = resolve;
	});

	function writeResponse(payload) {
		if (!payload || closed) return;
		output.write(JSON.stringify(payload) + '\n');
	}

	const toolHandlers = {
		async list_collections(args) {
			assertAllowedKeys(args, new Set(['platform']), 'list_collections');
			const platform = optionalString(args, 'platform');
			const opts = {...storeOptions(), ...(platform ? {platform} : {})};
			const raw = await store.listCollectionFolders(opts);
			const allPlatforms = Array.isArray(raw?.platforms) ? raw.platforms : [];
			const filtered = platform
				? allPlatforms.filter(
						(p) => String(p?.platform ?? '').toLowerCase() === platform.toLowerCase(),
					)
				: allPlatforms;
			const totalItems = platform
				? filtered.reduce((sum, p) => sum + (Number(p?.totalItems) || 0), 0)
				: (raw?.totalItems ?? filtered.reduce((sum, p) => sum + (Number(p?.totalItems) || 0), 0));
			const hasPerPlatformRecent = filtered.every((p) => Number.isFinite(p?.recentCount));
			const recentCount = platform
				? hasPerPlatformRecent
					? filtered.reduce((sum, p) => sum + Number(p.recentCount), 0)
					: allPlatforms.length === filtered.length
						? (raw?.recentCount ?? 0)
						: 0
				: (raw?.recentCount ?? 0);
			return {
				platforms: filtered,
				totalItems,
				recentCount,
			};
		},

		async search_collections(args) {
			assertAllowedKeys(
				args,
				new Set([
					'query',
					'platform',
					'folder',
					'folderKey',
					'kind',
					'scope',
					'tag',
					'archivedOnly',
					'limit',
					'offset',
				]),
				'search_collections',
			);
			const filters = {
				...(optionalString(args, 'query') !== undefined
					? {query: optionalString(args, 'query')}
					: {}),
				...(optionalString(args, 'platform') !== undefined
					? {platform: optionalString(args, 'platform')}
					: {}),
				...(optionalString(args, 'folder') !== undefined
					? {folder: optionalString(args, 'folder')}
					: {}),
				...(optionalString(args, 'folderKey') !== undefined
					? {folderKey: optionalString(args, 'folderKey')}
					: {}),
				...(optionalString(args, 'kind') !== undefined ? {kind: optionalString(args, 'kind')} : {}),
				...(optionalString(args, 'scope') !== undefined
					? {scope: optionalString(args, 'scope')}
					: {}),
				...(optionalString(args, 'tag') !== undefined ? {tag: optionalString(args, 'tag')} : {}),
				...(optionalBoolean(args, 'archivedOnly') !== undefined
					? {archivedOnly: optionalBoolean(args, 'archivedOnly')}
					: {}),
				limit: optionalInt(args, 'limit', {min: 1, max: 200, fallback: 20}),
				offset: optionalInt(args, 'offset', {min: 0, max: 100_000, fallback: 0}),
			};
			const raw = await store.queryCollectionItems(filters, storeOptions());
			const items = Array.isArray(raw?.items) ? raw.items : [];
			const structured = {
				total: Number.isFinite(raw?.total) ? raw.total : items.length,
				offset: Number.isFinite(raw?.offset) ? raw.offset : filters.offset,
				limit: Number.isFinite(raw?.limit) ? raw.limit : filters.limit,
				items,
			};
			return {
				summary: summarizeCollectionSearch(structured),
				...structured,
			};
		},

		async get_collection_item(args) {
			assertAllowedKeys(args, new Set(['key']), 'get_collection_item');
			const key = optionalString(args, 'key');
			if (!key) {
				throw new RpcError(
					JSON_RPC_ERRORS.INVALID_PARAMS,
					'Argument "key" is required and must be a non-empty string.',
				);
			}
			const item = await store.getCollectionItem(key, storeOptions());
			if (!item) {
				return {
					__toolError: {
						code: 'not_found',
						message: `Collection item not found: ${key}`,
					},
				};
			}
			return item;
		},

		async get_item_transcript(args) {
			assertAllowedKeys(args, new Set(['key']), 'get_item_transcript');
			const key = optionalString(args, 'key');
			if (!key) {
				throw new RpcError(
					JSON_RPC_ERRORS.INVALID_PARAMS,
					'Argument "key" is required and must be a non-empty string.',
				);
			}
			const transcript = await store.getCollectionItemTranscript(key, storeOptions());
			if (!transcript) {
				return {
					__toolError: {
						code: 'not_found',
						message: `Transcript not found for item: ${key}`,
					},
				};
			}
			return {key, ...transcript};
		},

		async search_library(args) {
			assertAllowedKeys(
				args,
				new Set(['query', 'platform', 'folder', 'topic', 'limit']),
				'search_library',
			);
			const filters = {
				...(optionalString(args, 'query') !== undefined
					? {query: optionalString(args, 'query')}
					: {}),
				...(optionalString(args, 'platform') !== undefined
					? {platform: optionalString(args, 'platform')}
					: {}),
				...(optionalString(args, 'folder') !== undefined
					? {folder: optionalString(args, 'folder')}
					: {}),
				...(optionalString(args, 'topic') !== undefined
					? {topic: optionalString(args, 'topic')}
					: {}),
			};
			const limit = optionalInt(args, 'limit', {min: 1, max: 200, fallback: 20});
			const rows = await store.searchLibrary(filters, storeOptions());
			const list = Array.isArray(rows) ? rows : [];
			return {
				total: list.length,
				limit,
				items: list.slice(0, limit).map(formatLibraryWork),
			};
		},

		async update_collection_notes(args) {
			assertAllowedKeys(args, new Set(['key', 'userNotes', 'userTags']), 'update_collection_notes');
			const key = optionalString(args, 'key');
			if (!key) {
				throw new RpcError(
					JSON_RPC_ERRORS.INVALID_PARAMS,
					'Argument "key" is required and must be a non-empty string.',
				);
			}
			if (args.userNotes !== undefined && typeof args.userNotes !== 'string') {
				throw new RpcError(
					JSON_RPC_ERRORS.INVALID_PARAMS,
					'Argument "userNotes" must be a string.',
				);
			}
			const userTags = optionalStringArray(args, 'userTags');
			if (args.userNotes === undefined && userTags === undefined) {
				throw new RpcError(
					JSON_RPC_ERRORS.INVALID_PARAMS,
					'Provide at least one of "userNotes" or "userTags".',
				);
			}
			const patch = {
				...(args.userNotes !== undefined ? {userNotes: args.userNotes} : {}),
				...(userTags !== undefined ? {userTags} : {}),
			};
			return store.updateCollectionItemNotes(key, patch, writeStoreOptions());
		},

		async save_item_transcript(args) {
			assertAllowedKeys(
				args,
				new Set(['key', 'text', 'segments', 'language', 'method', 'modelId', 'durationSec']),
				'save_item_transcript',
			);
			const key = optionalString(args, 'key');
			if (!key) {
				throw new RpcError(
					JSON_RPC_ERRORS.INVALID_PARAMS,
					'Argument "key" is required and must be a non-empty string.',
				);
			}
			if (args.text !== undefined && typeof args.text !== 'string') {
				throw new RpcError(JSON_RPC_ERRORS.INVALID_PARAMS, 'Argument "text" must be a string.');
			}
			const segments = optionalSegments(args, 'segments');
			if (args.text === undefined && segments === undefined) {
				throw new RpcError(
					JSON_RPC_ERRORS.INVALID_PARAMS,
					'Provide at least one of "text" or "segments".',
				);
			}
			const language = optionalString(args, 'language');
			const method = optionalString(args, 'method');
			const modelId = optionalString(args, 'modelId');
			const durationSec = optionalNumber(args, 'durationSec', {min: 0});
			const payload = {
				...(args.text !== undefined ? {text: args.text} : {}),
				...(segments !== undefined ? {segments} : {}),
				...(language !== undefined ? {language} : {}),
				...(method !== undefined ? {method} : {}),
				...(modelId !== undefined ? {modelId} : {}),
				...(durationSec !== undefined ? {durationSec} : {}),
			};
			const saved = await store.saveCollectionItemTranscript(key, payload, writeStoreOptions());
			return {key, ...saved};
		},

		async archive_item(args) {
			assertAllowedKeys(args, new Set(['url', 'audioOnly', 'fromBrowser']), 'archive_item');
			const url = validateHttpUrl(args.url);
			const audioOnly = optionalBoolean(args, 'audioOnly') ?? false;
			const fromBrowser = validateFromBrowser(args.fromBrowser);
			return store.archiveItem(
				{
					url,
					audioOnly,
					...(fromBrowser ? {fromBrowser} : {}),
				},
				writeStoreOptions(),
			);
		},
	};

	async function handleRequest(msg) {
		if (!isPlainObject(msg)) {
			return {
				jsonrpc: '2.0',
				id: null,
				error: {code: JSON_RPC_ERRORS.INVALID_REQUEST, message: 'Invalid Request'},
			};
		}

		const hasId = Object.hasOwn(msg, 'id') && msg.id !== undefined;
		const validId =
			!hasId || msg.id === null || typeof msg.id === 'string' || typeof msg.id === 'number';
		const id = hasId && validId ? msg.id : null;

		if (!validId || msg.jsonrpc !== '2.0' || typeof msg.method !== 'string' || !msg.method.trim()) {
			return {
				jsonrpc: '2.0',
				id,
				error: {code: JSON_RPC_ERRORS.INVALID_REQUEST, message: 'Invalid Request'},
			};
		}

		// JSON-RPC notifications (no id) must never produce a response.
		if (!hasId) {
			if (msg.method === 'notifications/initialized') {
				initialized = true;
			}
			return null;
		}

		try {
			switch (msg.method) {
				case 'initialize': {
					if (msg.params !== undefined && !isPlainObject(msg.params)) {
						throw new RpcError(
							JSON_RPC_ERRORS.INVALID_PARAMS,
							'initialize params must be an object.',
						);
					}
					const requested = msg.params?.protocolVersion;
					const protocolVersion =
						typeof requested === 'string' && SUPPORTED_PROTOCOL_VERSIONS.has(requested)
							? requested
							: DEFAULT_PROTOCOL_VERSION;
					return {
						jsonrpc: '2.0',
						id,
						result: {
							protocolVersion,
							capabilities: {tools: {}},
							serverInfo: {
								name: 'fetchy',
								version,
							},
						},
					};
				}

				case 'ping':
					return {jsonrpc: '2.0', id, result: {}};

				case 'tools/list': {
					if (msg.params !== undefined && !isPlainObject(msg.params)) {
						throw new RpcError(
							JSON_RPC_ERRORS.INVALID_PARAMS,
							'tools/list params must be an object.',
						);
					}
					return {
						jsonrpc: '2.0',
						id,
						result: {tools: activeTools},
					};
				}

				case 'tools/call': {
					if (!isPlainObject(msg.params)) {
						throw new RpcError(
							JSON_RPC_ERRORS.INVALID_PARAMS,
							'tools/call params must be an object.',
						);
					}
					const {name, arguments: rawArgs} = msg.params;
					if (typeof name !== 'string' || !name.trim()) {
						throw new RpcError(
							JSON_RPC_ERRORS.INVALID_PARAMS,
							'tools/call requires a non-empty tool name.',
						);
					}
					if (rawArgs !== undefined && !isPlainObject(rawArgs)) {
						throw new RpcError(
							JSON_RPC_ERRORS.INVALID_PARAMS,
							'tools/call arguments must be an object.',
						);
					}
					if (WRITE_TOOL_NAMES.has(name) && !writeEnabled) {
						return {
							jsonrpc: '2.0',
							id,
							result: {
								isError: true,
								content: [
									{
										type: 'text',
										text: JSON.stringify(
											{
												error: {
													code: 'tool_disabled',
													message: `Tool "${name}" is disabled in read-only mode. Start fetchy mcp with --allow-write to enable write tools.`,
												},
											},
											null,
											2,
										),
									},
								],
							},
						};
					}
					if (DOWNLOAD_TOOL_NAMES.has(name) && !downloadEnabled) {
						return {
							jsonrpc: '2.0',
							id,
							result: {
								isError: true,
								content: [
									{
										type: 'text',
										text: JSON.stringify(
											{
												error: {
													code: 'tool_disabled',
													message: `Tool "${name}" is disabled by default. Start fetchy mcp with --allow-download to enable download tools.`,
												},
											},
											null,
											2,
										),
									},
								],
							},
						};
					}
					const handler = Object.hasOwn(toolHandlers, name) ? toolHandlers[name] : null;
					if (!handler) {
						throw new RpcError(JSON_RPC_ERRORS.INVALID_PARAMS, `Unknown tool: ${name}`);
					}
					let result;
					try {
						result = await handler(rawArgs ?? {});
					} catch (err) {
						if (err instanceof RpcError) throw err;
						if (isDomainError(err)) {
							return {
								jsonrpc: '2.0',
								id,
								result: {
									isError: true,
									content: [
										{
											type: 'text',
											text: JSON.stringify(
												{
													error: {
														code: err.code,
														message: sanitizePublicErrorMessage(err.message),
													},
												},
												null,
												2,
											),
										},
									],
								},
							};
						}
						throw err;
					}

					if (result && result.__toolError) {
						return {
							jsonrpc: '2.0',
							id,
							result: {
								isError: true,
								content: [
									{
										type: 'text',
										text: JSON.stringify({error: result.__toolError}, null, 2),
									},
								],
							},
						};
					}

					return {
						jsonrpc: '2.0',
						id,
						result: {
							content: [{type: 'text', text: JSON.stringify(result, null, 2)}],
							structuredContent: result,
						},
					};
				}

				default:
					throw new RpcError(JSON_RPC_ERRORS.METHOD_NOT_FOUND, `Method not found: ${msg.method}`);
			}
		} catch (err) {
			if (err instanceof RpcError) {
				return {
					jsonrpc: '2.0',
					id,
					error: {code: err.rpcCode, message: err.message},
				};
			}
			return {
				jsonrpc: '2.0',
				id,
				error: {code: JSON_RPC_ERRORS.INTERNAL_ERROR, message: 'Internal error'},
			};
		}
	}

	async function handleMessage(msg) {
		if (Array.isArray(msg)) {
			if (msg.length === 0) {
				return {
					jsonrpc: '2.0',
					id: null,
					error: {code: JSON_RPC_ERRORS.INVALID_REQUEST, message: 'Invalid Request'},
				};
			}
			const responses = [];
			for (const entry of msg) {
				const res = await handleRequest(entry);
				if (res !== null) responses.push(res);
			}
			return responses.length > 0 ? responses : null;
		}
		return handleRequest(msg);
	}

	async function handleLine(line) {
		const trimmed = String(line ?? '').trim();
		if (!trimmed) return null;
		let parsed;
		try {
			parsed = JSON.parse(trimmed);
		} catch {
			return {
				jsonrpc: '2.0',
				id: null,
				error: {code: JSON_RPC_ERRORS.PARSE_ERROR, message: 'Parse error'},
			};
		}
		return handleMessage(parsed);
	}

	function finish() {
		if (closed) return;
		closed = true;
		resolveClosed();
	}

	function start() {
		if (started) return;
		started = true;
		rl = createInterface({input, crlfDelay: Infinity});
		rl.on('line', (line) => {
			queue = queue
				.then(async () => {
					const response = await handleLine(line);
					if (response) writeResponse(response);
				})
				.catch(() => {});
		});
		rl.on('close', () => {
			queue.finally(finish);
		});
		input.on('error', () => {
			rl?.close();
		});
	}

	function close() {
		if (rl) {
			rl.close();
		} else {
			finish();
		}
		return closedPromise;
	}

	return {
		start,
		close,
		closed: closedPromise,
		handleMessage,
		handleLine,
		get initialized() {
			return initialized;
		},
		tools: activeTools,
	};
}

export {createMcpServer as createMcpHandler};

export async function startMcpServer(options = {}) {
	const server = createMcpServer(options);
	const useProcessSignals = !options.input || options.input === process.stdin;
	const onSignal = () => {
		server.close();
	};
	if (useProcessSignals) {
		process.once('SIGINT', onSignal);
		process.once('SIGTERM', onSignal);
	}
	try {
		server.start();
		await server.closed;
		return server;
	} finally {
		if (useProcessSignals) {
			process.removeListener('SIGINT', onSignal);
			process.removeListener('SIGTERM', onSignal);
		}
	}
}
