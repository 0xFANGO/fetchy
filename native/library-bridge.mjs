import {createHash, randomUUID} from 'node:crypto';
import {readdir, rm, stat} from 'node:fs/promises';
import path from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {
	cancelQueuedLibraryItem,
	createDownloadFolder,
	deleteDownloadFolder,
	dismissFailedLibraryItems,
	getLibraryTask,
	isEmptyPartialShell,
	libraryRoot,
	listDownloadFolders,
	listLibraryTasks,
	listRecoverableNativeTasks,
	markLibraryTaskInterrupted,
	markLibraryTaskQueued,
	matchesLocalFolderFilter,
	moveLibraryWorksToFolder,
	normalizeRelativeFolder,
	prepareLibraryTask,
	recoverPendingMigration,
	removeLibraryWorks,
	renameDownloadFolder,
	renameLibraryWork,
	resolveDownloadTargetDir,
	runLibraryTask,
	searchLibrary,
	workLocalFolder,
} from '../src/library/index.mjs';
import {
	clearSyncCircuitBreaker,
	getCollectionItem,
	getSyncStatus,
	ingestCollectionPage,
	listCollectionFolders,
	parseInterceptedCollectionResponse,
	queryCollectionItems,
	recordSyncFailure,
	syncBilibiliCollections,
	updateCollectionItemNotes,
} from '../src/library/collections.mjs';
import {openLibrary} from '../src/library/storage.mjs';
import {downloadAttachment, entryIdentity} from '../src/library/content.mjs';
import {
	PAGE_LIMIT,
	browserHeaders,
	fetchPostPage,
	matchXTarget,
	parsePostPage,
	preferRicherXEntry,
} from '../src/library/post-pages.mjs';
import {saveWebFile} from '../src/public-http.mjs';
import {siteForHost} from '../src/sites/index.mjs';
import {matchingTarget} from '../src/urls.mjs';
import {defaultOutputDirectory} from './settings.mjs';
import {LibraryUploads} from './library-upload.mjs';
import {EngineError, runProcess} from '../src/process.mjs';

const fail = () => {
	throw new EngineError('invalid_request', '收藏输入无效或过大。');
};
function checkEntry(entry) {
	if (
		!entry ||
		typeof entry !== 'object' ||
		typeof entry.id !== 'string' ||
		typeof entry.platform !== 'string'
	)
		fail();
	if (
		entry.attachments !== undefined &&
		(!Array.isArray(entry.attachments) || entry.attachments.length > 100)
	)
		fail();
}
function allEntries(manifest) {
	if (
		!manifest ||
		manifest.version !== 1 ||
		(manifest.folders !== undefined && !Array.isArray(manifest.folders))
	)
		fail();
	if (manifest.items !== undefined && !Array.isArray(manifest.items)) fail();
	const entries = [...(manifest.items ?? [])];
	for (const folder of manifest.folders ?? []) {
		if (!folder || folder.source) fail();
		if (Array.isArray(folder.items) && folder.pages === undefined) {
			entries.push(...folder.items);
			continue;
		}
		if (!Array.isArray(folder.pages) || folder.items !== undefined) fail();
		for (const page of folder.pages) {
			if (!Array.isArray(page.items)) fail();
			entries.push(...page.items);
		}
	}
	if (entries.length > 5000) fail();
	for (const entry of entries) checkEntry(entry);
	return entries;
}
function boundedRows(rows, budget) {
	let used = 0;
	return rows.filter((row) => {
		used += Buffer.byteLength(JSON.stringify(row)) + 1;
		return used <= budget;
	});
}

const COLLECTION_FRAME_BUDGET = 320 * 1024;
const COLLECTION_DETAIL_BODY_CAP = 200 * 1024;

function compactCollectionItem(item) {
	if (!item || typeof item !== 'object') return item;
	const summary =
		typeof item.summary === 'string' && item.summary.length > 600
			? item.summary.slice(0, 600) + '…'
			: (item.summary ?? '');
	const userNotes =
		typeof item.userNotes === 'string' && item.userNotes.length > 600
			? item.userNotes.slice(0, 600) + '…'
			: (item.userNotes ?? '');
	const title =
		typeof item.title === 'string' && item.title.length > 300
			? item.title.slice(0, 300) + '…'
			: (item.title ?? '');
	return {
		...item,
		title,
		summary,
		userNotes,
		archivedFiles: Array.isArray(item.archivedFiles) ? item.archivedFiles.slice(0, 16) : [],
		folders: Array.isArray(item.folders) ? item.folders.slice(0, 24) : [],
		userTags: Array.isArray(item.userTags) ? item.userTags.slice(0, 32) : [],
	};
}

function boundedCollectionsList(result, budget = COLLECTION_FRAME_BUDGET) {
	const platforms = Array.isArray(result?.platforms) ? result.platforms : [];
	let remaining = Math.max(32 * 1024, budget - 4096);
	let truncated = false;
	const boundedPlatforms = platforms.map((p) => {
		const {folders = [], ...rest} = p;
		const shellBytes = Buffer.byteLength(JSON.stringify(rest)) + 32;
		const folderBudget = Math.max(0, remaining - shellBytes);
		const keptFolders = boundedRows(folders, folderBudget);
		if (keptFolders.length < folders.length) truncated = true;
		const used =
			shellBytes +
			keptFolders.reduce((sum, f) => sum + Buffer.byteLength(JSON.stringify(f)) + 1, 0);
		remaining = Math.max(0, remaining - used);
		return {...rest, folders: keptFolders};
	});
	return {
		...result,
		platforms: boundedPlatforms,
		...(truncated ? {truncated: true} : {}),
	};
}

function boundedCollectionDetail(item) {
	if (!item || typeof item !== 'object') return item;
	const out = {...item};
	if (
		typeof out.archivedBody === 'string' &&
		out.archivedBody.length > COLLECTION_DETAIL_BODY_CAP
	) {
		out.archivedBody = out.archivedBody.slice(0, COLLECTION_DETAIL_BODY_CAP) + '…';
		out.archivedBodyTruncated = true;
	}
	if (Buffer.byteLength(JSON.stringify(out)) > COLLECTION_FRAME_BUDGET) {
		out.archivedBody =
			typeof out.archivedBody === 'string' ? out.archivedBody.slice(0, 32 * 1024) + '…' : null;
		out.archivedBodyTruncated = true;
		out.archivedAttachments = Array.isArray(out.archivedAttachments)
			? out.archivedAttachments.slice(0, 32)
			: [];
		out.archivedFiles = Array.isArray(out.archivedFiles) ? out.archivedFiles.slice(0, 32) : [];
	}
	return out;
}
/** video, post (images and text) or article (long text), for the desktop filters. */
function desktopKind({kind, platform, bodyFormat, attachments}) {
	if (kind === 'video' || kind === 'audio') return kind;
	return bodyFormat === 'markdown' ||
		(platform === 'zhihu' && !attachments.some((a) => a.kind === 'video'))
		? 'article'
		: 'post';
}
function summary(task, offset = 0) {
	const {items, folders, ...record} = task;
	return {
		...record,
		totalFolders: folders.length,
		folders: boundedRows(folders.slice(offset, offset + 100), 100 * 1024),
	};
}
function stagingBudget(options = {}) {
	const deadline = AbortSignal.timeout(10 * 60_000);
	return {
		remaining: options.maxBytes ?? 1024 ** 3,
		sequence: 0,
		files: new Map(),
		signal: options.signal ? AbortSignal.any([deadline, options.signal]) : deadline,
	};
}
function checkAttachment(a) {
	if (!a || !['image', 'video', 'audio'].includes(a.kind) || a.path !== undefined) fail();
	if (a.url !== undefined && (typeof a.url !== 'string' || a.url.length > 16384)) fail();
	if (
		a.candidates !== undefined &&
		(!Array.isArray(a.candidates) ||
			a.candidates.length > 32 ||
			!a.candidates.every((u) => typeof u === 'string' && u.length > 0 && u.length <= 16384))
	)
		fail();
	if (
		a.fallbackUrls !== undefined &&
		(!Array.isArray(a.fallbackUrls) ||
			a.fallbackUrls.length > 32 ||
			!a.fallbackUrls.every((u) => typeof u === 'string' && u.length > 0 && u.length <= 16384))
	)
		fail();
	if (a.expectAudio !== undefined && typeof a.expectAudio !== 'boolean') fail();
}

export async function stageAttachments(entries, directory, selected, options = {}) {
	const state = options.staging ?? stagingBudget(options);
	const selectedSet =
		selected instanceof Set ? selected : Array.isArray(selected) ? new Set(selected) : null;
	for (const entry of entries) {
		if (selectedSet && !selectedSet.has(entryIdentity(entry).key)) continue;
		for (const attachment of entry.attachments ?? []) {
			checkAttachment(attachment);
			if (attachment.url === undefined) continue;
			const uri = attachment.url;
			delete attachment.url;
			try {
				if (!state.files.has(uri)) {
					if (state.remaining <= 0 || state.signal.aborted) throw Error('exhausted');
					const localName = 'attachment-' + ++state.sequence;
					const file = path.join(directory, localName);
					const limit = Math.min(state.remaining, 256 * 1024 ** 2);
					let mime;
					try {
						mime = await saveWebFile(uri, file, {
							signal: state.signal,
							localOrigin: options.localOrigin,
							headers: options.headers,
							maxBytes: limit,
						});
					} catch (error) {
						// A truncated transfer still consumes the same per-task budget.
						state.remaining -=
							error.code === 'size_limit'
								? limit
								: await stat(file).then(
										(s) => s.size,
										() => 0,
									);
						await rm(file, {force: true});
						throw error;
					}
					state.remaining -= mime.bytes;
					state.files.set(uri, {path: localName, mimeType: mime.mimeType});
				}
				const stored = state.files.get(uri);
				if (!stored.mimeType.startsWith(attachment.kind + '/')) throw Error('type');
				Object.assign(attachment, stored);
			} catch {
				options.signal?.throwIfAborted();
				attachment.missing = true;
			}
		}
	}
}

function captureTransfers(entries) {
	const transfers = new WeakMap(),
		pending = new Map();
	for (const entry of entries) {
		for (const a of entry.attachments ?? []) {
			checkAttachment(a);
			const candidates = [];
			const addUrl = (value) => {
				if (typeof value === 'string' && value && !candidates.includes(value))
					candidates.push(value);
			};
			addUrl(a.url);
			if (Array.isArray(a.candidates)) a.candidates.forEach(addUrl);
			if (Array.isArray(a.fallbackUrls)) a.fallbackUrls.forEach(addUrl);
			const expectAudio =
				a.expectAudio === true ? true : a.expectAudio === false ? false : undefined;
			delete a.url;
			delete a.candidates;
			delete a.fallbackUrls;
			delete a.expectAudio;
			if (candidates.length) {
				transfers.set(a, {
					url: candidates[0],
					candidates,
					expectAudio,
				});
			}
		}
	}
	return {
		pending,
		deferAttachment(a) {
			const transfer = transfers.get(a);
			if (!transfer) return;
			const id = pending.size + 1;
			pending.set(id, transfer);
			return id;
		},
	};
}

async function clearAbandonedDownloads(root) {
	let entries;
	try {
		entries = await readdir(root, {withFileTypes: true});
	} catch (error) {
		if (error.code === 'ENOENT') return;
		throw error;
	}
	for (const entry of entries) {
		const match = /^\.download-(\d+)-[A-Za-z0-9]{6}$/.exec(entry.name);
		if (!match || !entry.isDirectory()) continue;
		try {
			process.kill(Number(match[1]), 0);
		} catch (error) {
			if (error.code === 'ESRCH')
				await rm(path.join(root, entry.name), {recursive: true, force: true});
		}
	}
}

async function clearAbandonedAttachments(directory) {
	let entries;
	try {
		entries = await readdir(directory, {withFileTypes: true});
	} catch (error) {
		if (error.code === 'ENOENT') return;
		throw error;
	}
	for (const entry of entries) {
		const match = /^\.native-attachments-(\d+)-[A-Za-z0-9]{6}$/.exec(entry.name);
		if (!match || !entry.isDirectory()) continue;
		try {
			process.kill(Number(match[1]), 0);
		} catch (error) {
			if (error.code === 'ESRCH')
				await rm(path.join(directory, entry.name), {recursive: true, force: true});
		}
	}
}

const FEED_IDLE_MS = 20_000;
const FEED_WAIT_MS = 120_000;
const sameSite = (a, b) => {
	const tail = (u) => new URL(u).hostname.split('.').slice(-2).join('.');
	try {
		return new URL(a).protocol === 'https:' && tail(a) === tail(b);
	} catch {
		return false;
	}
};

function extractHttpUrl(raw) {
	if (typeof raw !== 'string') return null;
	const trimmed = raw.trim();
	if (!trimmed || trimmed.length > 4096) return null;
	const match = /https?:\/\/[^\s<>'"\u3000\uFF0C\u3002\uFF01\uFF1F]+/i.exec(trimmed);
	const candidate = match ? match[0] : trimmed;
	try {
		const u = new URL(candidate);
		if (!['http:', 'https:'].includes(u.protocol) || u.username || u.password) return null;
		return u;
	} catch {
		return null;
	}
}

function batchFingerprint(entries, selected) {
	const keys = selected ? [...selected].sort() : entries.map((e) => e.platform + ':' + e.id).sort();
	return createHash('sha256').update(JSON.stringify(keys)).digest('hex');
}

function workFiles(root, work) {
	if (Array.isArray(work.savedFiles) && work.savedFiles.length) return work.savedFiles;
	return (work.attachments ?? []).filter((a) => a.path).map((a) => path.join(root, a.path));
}

function primaryFileFor(root, work) {
	if (typeof work.savedDir === 'string' && work.savedDir) return work.savedDir;
	if (Array.isArray(work.savedFiles) && work.savedFiles.length) return work.savedFiles[0];
	const media = (work.attachments ?? []).find((a) => a.path);
	if (media) return path.join(root, media.path);
	return work.filepath;
}

const STATE_PUSH_INTERVAL_MS = 200;

export class LibraryBridge {
	constructor(
		directory,
		{
			session,
			getOutputDir,
			readOutputDir,
			hasActiveDownloads,
			engineOptions,
			onState,
			onCollectionsState,
		} = {},
	) {
		this.directory = directory;
		this.engineOptions = engineOptions ?? {};
		this.options = {
			...this.engineOptions,
			root: process.env.FETCHY_LIBRARY_DIR || path.join(directory, 'library'),
		};
		this.getOutputDir = getOutputDir ?? null;
		this.readOutputDir = readOutputDir ?? null;
		this.hasActiveDownloads =
			typeof hasActiveDownloads === 'function'
				? hasActiveDownloads
				: () => this.active.size + this.preparing + this.urlDownloads.size > 0;
		this.onState = typeof onState === 'function' ? onState : null;
		this.onCollectionsState = typeof onCollectionsState === 'function' ? onCollectionsState : null;
		this.active = new Map();
		this.preparing = 0;
		this.uploads = new LibraryUploads();
		this.tail = Promise.resolve();
		// Post pages read by the extension, parsed on arrival: task\nkey -> {entry|error|skip}.
		this.pages = new Map();
		// Last time the extension reported that it is still reading a task's pages.
		this.feeders = new Map();
		// Post links that carry a viewer token stay in memory only.
		this.visits = new Map();
		// Listing media URLs per task, kept in memory so a retry in this session can fetch them again.
		this.transfers = new Map();
		// Live per-item progress state for running library task items: taskId::key -> state.
		this.liveItems = new Map();
		this.itemControllers = new Map();
		this.cancelledItems = new Set();
		// Tracked single-URL / browser-sniffed media downloads.
		this.urlDownloads = new Map();
		this.urlFailures = new Map();
		// Deduplicate rapid repeated submissions of the exact same batch.
		this.recentStarts = new Map();
		this.nextXhsFetchAt = 0;
		this.sessionApi = session;
		// Cache for read-only DB summary polls, invalidated on local writes or SQLite file change.
		this.writeGeneration = 0;
		this.dbSummaryCache = null;
		// Throttled live push state for Unix socket subscribers.
		this.statePushTimer = null;
		this.lastStatePushAt = 0;
		this.pushingState = false;
		this.statePushQueued = false;
		this.mutationInFlight = 0;
		this.mutationTail = Promise.resolve();
		this.closed = false;
	}
	async withMutationLock(fn) {
		const prev = this.mutationTail;
		let release;
		this.mutationTail = new Promise((r) => {
			release = r;
		});
		await prev;
		this.mutationInFlight++;
		try {
			return await fn();
		} finally {
			this.mutationInFlight--;
			release();
		}
	}
	assertNotMutating() {
		if (this.mutationInFlight > 0) {
			throw new EngineError('busy', '当前正在调整或迁移下载目录，请稍后再试。');
		}
	}
	markDirty() {
		this.writeGeneration++;
		this.dbSummaryCache = null;
	}
	async readConfiguredOutputDir() {
		if (this.options.outputDir) return this.options.outputDir;
		if (this.readOutputDir) {
			try {
				const configured = await this.readOutputDir();
				if (configured) return configured;
			} catch {}
		} else if (this.getOutputDir) {
			try {
				const configured = await this.getOutputDir();
				if (configured) return configured;
			} catch {}
		}
		return defaultOutputDirectory();
	}
	async resolveOutputDir() {
		if (this.options.outputDir) return this.options.outputDir;
		if (!this.getOutputDir) return undefined;
		try {
			return await this.getOutputDir();
		} catch {
			return undefined;
		}
	}
	async readDbSummary() {
		const root = libraryRoot(this.options);
		const dbPath = path.join(root, 'library.sqlite');
		const walPath = dbPath + '-wal';
		let info;
		try {
			info = await stat(dbPath, {bigint: true});
		} catch (error) {
			if (error.code === 'ENOENT') {
				return {queued: [], dbFailed: [], total: 0, kinds: {}, platforms: {}, folders: {}};
			}
			throw error;
		}
		const walInfo = await stat(walPath, {bigint: true}).catch(() => null);
		const walMtimeNs = walInfo?.mtimeNs ?? 0n;
		const walSize = walInfo?.size ?? 0n;
		const cached = this.dbSummaryCache;
		if (
			cached &&
			cached.generation === this.writeGeneration &&
			cached.mtimeNs === info.mtimeNs &&
			cached.size === info.size &&
			cached.walMtimeNs === walMtimeNs &&
			cached.walSize === walSize
		) {
			return cached;
		}
		const generation = this.writeGeneration;
		const ctx = await openLibrary(this.options);
		try {
			const queuedRows = ctx.db
				.prepare(
					`SELECT i.task, i.key, i.input, i.status, t.status AS taskStatus, t.created
					 FROM items i JOIN tasks t ON t.id = i.task
					 WHERE t.status IN ('queued','running','interrupted') AND i.status = 'pending'
					 ORDER BY t.created ASC, i.rowid ASC
					 LIMIT 300`,
				)
				.all();
			const queued = queuedRows.map((r) => {
				const entry = JSON.parse(r.input);
				return {
					id: r.task + '::' + r.key,
					taskId: r.task,
					key: r.key,
					title: entry.customTitle || entry.title || r.key,
					platform: entry.platform ?? r.key.split(':')[0],
					kind: entry.kind || 'post',
					folder: entry.folders?.[0]?.name || '',
					sourceUrl: entry.sourceUrl ?? null,
					status: r.taskStatus === 'interrupted' ? 'interrupted' : 'queued',
					stage: r.taskStatus === 'interrupted' ? 'interrupted' : 'waiting',
					downloadedBytes: 0,
					totalBytes: 0,
				};
			});
			const failedRows = ctx.db
				.prepare(
					`SELECT i.task, i.key, i.input, i.status, i.reason, t.created, w.record
					 FROM items i
					 JOIN tasks t ON t.id = i.task
					 LEFT JOIN works w ON w.key = i.key
					 WHERE i.status IN ('failed','partial')
					 ORDER BY t.created DESC, i.rowid DESC
					 LIMIT 500`,
				)
				.all();
			const seenFailed = new Set();
			const dbFailed = [];
			for (const r of failedRows) {
				if (seenFailed.has(r.key)) continue;
				seenFailed.add(r.key);
				const work = r.record ? JSON.parse(r.record) : null;
				if (work && work.status === 'complete') continue;
				const entry = work ?? JSON.parse(r.input);
				dbFailed.push({
					id: r.task + '::' + r.key,
					taskId: r.task,
					key: r.key,
					title: entry.customTitle || entry.title || '',
					author: entry.author ?? '',
					platform: entry.platform ?? r.key.split(':')[0],
					status: r.status,
					reason: r.reason || 'save_failed',
					sourceUrl: entry.sourceUrl ?? null,
					createdAt: r.created ?? null,
				});
			}
			const kinds = {};
			const platforms = {};
			const folders = {};
			let total = 0;
			for (const row of ctx.db.prepare('SELECT record FROM works').all()) {
				const work = JSON.parse(row.record);
				if (isEmptyPartialShell(work)) continue;
				total++;
				const k = desktopKind(work);
				kinds[k] = (kinds[k] ?? 0) + 1;
				platforms[work.platform] = (platforms[work.platform] ?? 0) + 1;
				for (const name of new Set((work.folders ?? []).map((f) => f.name).filter(Boolean))) {
					folders[name] = (folders[name] ?? 0) + 1;
				}
			}
			const freshInfo = await stat(dbPath, {bigint: true}).catch(() => info);
			const freshWal = await stat(walPath, {bigint: true}).catch(() => null);
			const snapshot = {
				generation,
				mtimeNs: freshInfo.mtimeNs,
				size: freshInfo.size,
				walMtimeNs: freshWal?.mtimeNs ?? 0n,
				walSize: freshWal?.size ?? 0n,
				queued,
				dbFailed,
				total,
				kinds,
				platforms,
				folders,
			};
			if (this.writeGeneration === generation) this.dbSummaryCache = snapshot;
			return snapshot;
		} finally {
			ctx.db.close();
		}
	}
	async buildDownloadsState() {
		const downloadsDir = await this.readConfiguredOutputDir();
		const liveById = new Map();
		for (const item of this.urlDownloads.values()) {
			liveById.set(item.id, this.publicLiveItem(item));
		}
		for (const item of this.liveItems.values()) {
			liveById.set(item.id, this.publicLiveItem(item));
		}
		const dbSummary = await this.readDbSummary();
		const active = [...liveById.values()];
		const activeKeys = new Set(active.map((a) => a.key));
		for (const row of dbSummary.queued) {
			if (liveById.has(row.id) || this.cancelledItems.has(row.id)) continue;
			active.push(row);
			activeKeys.add(row.key);
		}
		const failed = [
			...this.urlFailures.values(),
			...dbSummary.dbFailed.filter((f) => !activeKeys.has(f.key)),
		];
		return {
			downloadsDir,
			active: boundedRows(active, 200 * 1024),
			failed: boundedRows(failed, 200 * 1024),
			stats: {
				total: dbSummary.total,
				activeCount: active.length,
				failedCount: failed.length,
				kinds: {...dbSummary.kinds},
				platforms: {...dbSummary.platforms},
			},
		};
	}
	scheduleStatePush({immediate = false} = {}) {
		if (!this.onState || this.closed) return;
		if (this.pushingState) {
			this.statePushQueued = true;
			return;
		}
		const now = Date.now();
		const elapsed = now - this.lastStatePushAt;
		if (immediate || elapsed >= STATE_PUSH_INTERVAL_MS) {
			if (this.statePushTimer) {
				clearTimeout(this.statePushTimer);
				this.statePushTimer = null;
			}
			void this.emitStateNow();
			return;
		}
		if (!this.statePushTimer) {
			const waitMs = Math.max(10, STATE_PUSH_INTERVAL_MS - elapsed);
			this.statePushTimer = setTimeout(() => {
				this.statePushTimer = null;
				void this.emitStateNow();
			}, waitMs);
			this.statePushTimer.unref();
		}
	}
	async emitStateNow() {
		if (!this.onState || this.closed || this.pushingState) return;
		this.pushingState = true;
		this.statePushQueued = false;
		this.lastStatePushAt = Date.now();
		try {
			const state = await this.buildDownloadsState();
			if (!this.closed) this.onState(state);
		} catch {
		} finally {
			this.pushingState = false;
			if (this.statePushQueued && !this.closed) {
				this.statePushQueued = false;
				this.scheduleStatePush();
			}
		}
	}
	async emitCollectionsState() {
		if (!this.onCollectionsState || this.closed) return;
		try {
			const state = boundedCollectionsList(await listCollectionFolders(this.options));
			if (!this.closed) this.onCollectionsState(state);
		} catch {}
	}
	close() {
		this.closed = true;
		if (this.statePushTimer) {
			clearTimeout(this.statePushTimer);
			this.statePushTimer = null;
		}
		for (const item of this.urlDownloads.values()) item.controller?.abort();
		for (const controller of this.itemControllers.values()) controller.abort();
	}
	async session() {
		if (!this.sessionApi) {
			const accounts = await import('../bin/accounts.mjs');
			this.sessionApi = {
				cookieHeader: (url) => accounts.siteCookieHeader(url),
				withCookies: (url, action) => accounts.withSiteCookies(url, action),
			};
		}
		return this.sessionApi;
	}
	updateLiveItem(event) {
		const id = event.taskId + '::' + event.key;
		if (['done', 'failed', 'cancelled'].includes(event.stage)) {
			this.liveItems.delete(id);
			this.itemControllers.delete(id);
			this.markDirty();
			this.scheduleStatePush({immediate: true});
			return;
		}
		const now = Date.now();
		const prev = this.liveItems.get(id);
		const downloadedBytes = Number.isFinite(event.downloadedBytes) ? event.downloadedBytes : 0;
		const totalBytes = Number.isFinite(event.totalBytes) ? event.totalBytes : 0;
		let speedBytesPerSec = prev?.speedBytesPerSec ?? 0;
		if (prev && downloadedBytes > prev._lastBytes && now - prev._lastAt >= 200) {
			speedBytesPerSec = Math.round(
				((downloadedBytes - prev._lastBytes) * 1000) / (now - prev._lastAt),
			);
		} else if (!prev || downloadedBytes < (prev._lastBytes ?? 0)) {
			speedBytesPerSec = 0;
		}
		this.liveItems.set(id, {
			id,
			taskId: event.taskId,
			key: event.key,
			title: event.title || prev?.title || event.key,
			platform: event.platform || prev?.platform || event.key.split(':')[0],
			kind: event.kind || prev?.kind || 'post',
			folder: event.folder ?? prev?.folder ?? '',
			sourceUrl: event.sourceUrl ?? prev?.sourceUrl ?? null,
			status: 'running',
			stage: event.stage || 'downloading',
			downloadedBytes,
			totalBytes,
			speedBytesPerSec,
			attachmentIndex: event.attachmentIndex ?? prev?.attachmentIndex ?? 0,
			attachmentTotal: event.attachmentTotal ?? prev?.attachmentTotal ?? 0,
			_lastBytes: downloadedBytes,
			_lastAt: prev && now - prev._lastAt < 200 ? prev._lastAt : now,
		});
		this.scheduleStatePush();
	}
	publicLiveItem(item) {
		const {_lastBytes, _lastAt, controller, ...rest} = item;
		return rest;
	}
	async readDetails(taskId, item, signal) {
		const k = taskId + '\n' + item.key;
		const started = Date.now();
		let fedEntry = null;
		let fedError = null;
		for (;;) {
			const fed = this.pages.get(k);
			if (fed) {
				this.pages.delete(k);
				if (item.platform === 'x') {
					if (fed.error === 'identity_mismatch') throw new EngineError(fed.error, '无法读取原帖。');
					if (fed.entry?.bodyComplete) return fed.entry;
					if (fed.entry) fedEntry = fed.entry;
					if (fed.error) fedError = fed.error;
					break;
				}
				if (fed.error) throw new EngineError(fed.error, '无法读取原帖。');
				if (fed.entry) return fed.entry;
				break;
			}
			const last = this.feeders.get(taskId);
			if (!last || Date.now() - last > FEED_IDLE_MS || Date.now() - started > FEED_WAIT_MS) break;
			await delay(250, undefined, {signal});
		}
		if (item.platform === 'xiaohongshu' && !this.options.localOrigin) {
			const now = Date.now();
			const slot = Math.max(now, this.nextXhsFetchAt);
			this.nextXhsFetchAt = slot + 400;
			const waitMs = slot - now;
			if (waitMs > 0) await delay(waitMs, undefined, {signal});
		}
		const url = this.visits.get(k) ?? item.sourceUrl;
		const session = await this.session();
		const capturePage =
			item.platform === 'x'
				? typeof session.capturePage === 'function'
					? (targetUrl, opts) => session.capturePage(targetUrl, opts)
					: async (targetUrl, opts) => {
							const {capturePostPage} = await import('../bin/get.mjs');
							return capturePostPage(targetUrl, opts);
						}
				: undefined;
		try {
			const fetched = await fetchPostPage(item, {
				url,
				cookieHeader: (href) => session.cookieHeader(href),
				signal,
				localOrigin: this.options.localOrigin,
				capturePage,
			});
			return fedEntry && item.platform === 'x' ? preferRicherXEntry(fedEntry, fetched) : fetched;
		} catch (error) {
			if (error?.code === 'identity_mismatch') throw error;
			if (fedEntry) return fedEntry;
			if (fedError) throw new EngineError(fedError, '无法读取原帖。');
			throw error;
		}
	}
	async run(task, options, pending) {
		const root = libraryRoot(options);
		const outputDir = await this.resolveOutputDir();
		const session = await this.session();
		const downloads = new Map();
		return runLibraryTask(task.id, {
			...options,
			outputDir,
			readDetails: (item, ctx) => this.readDetails(task.id, item, ctx?.signal ?? options.signal),
			isItemCancelled: (key) => this.cancelledItems.has(task.id + '::' + key),
			itemController: (key) => {
				const id = task.id + '::' + key;
				const controller = new AbortController();
				this.itemControllers.set(id, controller);
				return controller;
			},
			onItemEvent: (event) => this.updateLiveItem(event),
			// Whatever the worker did with an entry, a page fed for it is no longer needed.
			onItemDone: (key) => {
				this.pages.delete(task.id + '\n' + key);
				const id = task.id + '::' + key;
				this.liveItems.delete(id);
				this.itemControllers.delete(id);
				this.cancelledItems.delete(id);
				this.markDirty();
				this.scheduleStatePush({immediate: true});
			},
			withSiteCookies: (url, action) => session.withCookies(url, action),
			resolveAttachment: pending?.size
				? (id, kind, item, onProgress, itemSignal, onVerified) => {
						const entry = pending.get(id);
						if (!entry) return;
						const transfer =
							typeof entry === 'string'
								? {url: entry, candidates: [entry], expectAudio: undefined}
								: entry;
						// One file can fill several slots; fetch it once per task.
						const key =
							kind +
							' ' +
							(transfer.expectAudio === true
								? 'audio '
								: transfer.expectAudio === false
									? 'silent '
									: '') +
							transfer.candidates.join('\n');
						if (!downloads.has(key))
							downloads.set(
								key,
								downloadAttachment(root, transfer.url, kind, {
									signal: itemSignal ?? options.signal,
									localOrigin: options.localOrigin,
									maxBytes: options.maxBytes,
									ffprobePath: options.ffprobePath,
									referer: new URL(item.sourceUrl).origin + '/',
									candidates: transfer.candidates,
									expectAudio: transfer.expectAudio,
									onVerified,
									onProgress,
								}),
							);
						return downloads.get(key);
					}
				: undefined,
		});
	}
	queue(task, retryFailed, selected, pending = this.transfers.get(task.id)) {
		if (pending?.size) {
			// Most recent tasks only; the URLs are temporary and live in memory.
			this.transfers.delete(task.id);
			this.transfers.set(task.id, pending);
			while (this.transfers.size > 20) this.transfers.delete(this.transfers.keys().next().value);
		}
		if (!this.active.has(task.id)) {
			const work = this.tail.then(() =>
				this.run(task, {...this.options, retryFailed, selected}, pending),
			);
			this.tail = work
				.then((result) => {
					if (!result?.counts?.partial && !result?.counts?.failed) this.transfers.delete(task.id);
				})
				.catch(() => markLibraryTaskInterrupted(task.id, this.options).catch(() => {}))
				.finally(() => {
					this.active.delete(task.id);
					for (const k of this.pages.keys()) if (k.startsWith(task.id + '\n')) this.pages.delete(k);
					for (const k of this.liveItems.keys())
						if (k.startsWith(task.id + '::')) this.liveItems.delete(k);
					for (const k of this.itemControllers.keys())
						if (k.startsWith(task.id + '::')) this.itemControllers.delete(k);
					this.markDirty();
					this.scheduleStatePush({immediate: true});
				});
			this.active.set(task.id, work);
		}
		return summary(task);
	}
	async startUrlDownload(params) {
		const url = extractHttpUrl(params?.url);
		if (!url) throw new EngineError('invalid_url', '请输入有效的 HTTP 或 HTTPS 链接。');
		const href = url.href;
		// Deduplicate rapid clicks for the exact same active URL.
		for (const existing of this.urlDownloads.values()) {
			if (existing.sourceUrl === href) return this.publicLiveItem(existing);
		}
		const id = 'url::' + randomUUID();
		const key = 'url:' + createHash('sha256').update(href).digest('hex').slice(0, 16);
		const platform = siteForHost(url.hostname)?.platform ?? 'web';
		const cleanTitle =
			typeof params.title === 'string' && params.title.trim()
				? params.title.trim().slice(0, 200)
				: decodeURIComponent(path.basename(url.pathname) || url.hostname);
		const referer =
			typeof params.referer === 'string' && /^https?:\/\//i.test(params.referer)
				? params.referer
				: typeof params.pageUrl === 'string' && /^https?:\/\//i.test(params.pageUrl)
					? params.pageUrl
					: undefined;
		this.assertNotMutating();
		this.preparing++;
		let baseOutputDir;
		let targetSubfolder;
		let outputDir;
		try {
			baseOutputDir = (await this.resolveOutputDir()) || defaultOutputDirectory();
			targetSubfolder = normalizeRelativeFolder(params?.subfolder ?? '');
			outputDir = targetSubfolder
				? await resolveDownloadTargetDir(baseOutputDir, targetSubfolder, this.options)
				: baseOutputDir;
		} finally {
			this.preparing--;
		}
		const controller = new AbortController();
		const state = {
			id,
			taskId: 'url',
			key,
			title: cleanTitle,
			platform,
			kind: params.kind === 'audio' ? 'audio' : 'video',
			folder: targetSubfolder,
			sourceUrl: href,
			referer: referer ?? null,
			status: 'running',
			stage: 'resolving',
			downloadedBytes: 0,
			totalBytes: 0,
			speedBytesPerSec: 0,
			attachmentIndex: 0,
			attachmentTotal: 0,
			_lastBytes: 0,
			_lastAt: Date.now(),
			controller,
		};
		this.urlDownloads.set(id, state);
		this.urlFailures.delete(key);
		this.scheduleStatePush({immediate: true});
		const run = async () => {
			try {
				const {getOne} = await import('../bin/get.mjs');
				const headers = {
					'user-agent': browserHeaders()['user-agent'],
					...(referer ? {referer} : {}),
				};
				await getOne('get', href, {
					...this.engineOptions,
					outputDir,
					root: libraryRoot(this.options),
					directFiles: true,
					title:
						typeof params.title === 'string' && params.title.trim()
							? params.title.trim()
							: undefined,
					headers,
					signal: controller.signal,
					onProgress: ({stage, bytes, downloadedBytes, totalBytes}) => {
						const cur = Number.isFinite(downloadedBytes)
							? downloadedBytes
							: Number.isFinite(bytes)
								? bytes
								: state.downloadedBytes;
						const now = Date.now();
						if (cur > state._lastBytes && now - state._lastAt >= 200) {
							state.speedBytesPerSec = Math.round(
								((cur - state._lastBytes) * 1000) / (now - state._lastAt),
							);
							state._lastBytes = cur;
							state._lastAt = now;
						}
						state.downloadedBytes = cur;
						if (Number.isFinite(totalBytes) && totalBytes > 0) state.totalBytes = totalBytes;
						if (stage === 'postprocessing') state.stage = 'merging';
						else if (stage === 'validating') state.stage = 'verifying';
						else if (stage === 'resolving') state.stage = 'resolving';
						else state.stage = 'downloading';
						this.scheduleStatePush();
					},
				});
				this.urlFailures.delete(key);
			} catch (error) {
				if (!controller.signal.aborted && error?.code !== 'cancelled') {
					const reason =
						typeof error?.code === 'string' && !error.code.startsWith('ERR_')
							? error.code
							: 'save_failed';
					this.urlFailures.set(key, {
						id: 'url::' + key,
						taskId: 'url',
						key,
						title: state.title,
						author: '',
						platform,
						folder: targetSubfolder,
						status: 'failed',
						reason,
						sourceUrl: href,
						referer: referer ?? null,
						createdAt: new Date().toISOString(),
					});
				}
			} finally {
				this.urlDownloads.delete(id);
				this.markDirty();
				this.scheduleStatePush({immediate: true});
				void this.emitCollectionsState();
			}
		};
		void run();
		return this.publicLiveItem(state);
	}
	feedPage(params) {
		const {id, key, url, html, userAgent, skip} = params;
		if (
			typeof id !== 'string' ||
			typeof key !== 'string' ||
			!/^[\w-]{1,61}:./.test(key) ||
			(!skip && (typeof url !== 'string' || typeof html !== 'string' || html.length > PAGE_LIMIT))
		)
			fail();
		// The task already finished or never ran here: nothing will read this page.
		if (!this.active.has(id)) return {ok: true, skipped: true};
		this.feeders.set(id, Date.now());
		if (this.pages.size >= 200) throw new EngineError('busy', '本机仍在处理之前读取的原帖。');
		const k = id + '\n' + key;
		if (skip) {
			this.pages.set(k, {skip: true});
			return {ok: true, skipped: true};
		}
		const at = key.indexOf(':');
		try {
			const entry = parsePostPage(
				{platform: key.slice(0, at), id: key.slice(at + 1), sourceUrl: url},
				html,
				url,
				{localOrigin: this.options.localOrigin},
			);
			this.pages.set(k, {entry: {...entry, userAgent}});
			return {
				ok: true,
				title: entry.title,
				bodyComplete: entry.bodyComplete,
				attachments: entry.attachments.length,
			};
		} catch (error) {
			const code = typeof error.code === 'string' ? error.code : 'source_unavailable';
			this.pages.set(k, {error: code});
			return {ok: false, code};
		}
	}
	async request(method, params) {
		if (!this.recovery) {
			this.recovery = clearAbandonedAttachments(this.directory)
				.then(() => clearAbandonedDownloads(libraryRoot(this.options)))
				.then(() => recoverPendingMigration(this.options).catch(() => {}))
				.then(() => listRecoverableNativeTasks(this.options))
				.then((tasks) => {
					for (const task of tasks)
						this.queue(task, Boolean(task.retry), task.retry?.selected ?? undefined);
				})
				.catch((error) => {
					this.recovery = null;
					throw error;
				});
		}
		await this.recovery;
		switch (method) {
			case 'libraryPage':
				return this.feedPage(params);
			case 'libraryFeed':
				if (typeof params.id !== 'string') fail();
				if (params.active === true) this.feeders.set(params.id, Date.now());
				else {
					this.feeders.delete(params.id);
					if (!this.active.has(params.id))
						for (const k of this.pages.keys())
							if (k.startsWith(params.id + '\n')) this.pages.delete(k);
				}
				return {ok: true};
			case 'libraryUploadStart':
				return this.uploads.start();
			case 'libraryUploadPart':
				return this.uploads.part(params);
			case 'libraryUploadFinish':
				return this.request('libraryStart', this.uploads.finish(params));
			case 'libraryOpen': {
				if (typeof params.key !== 'string' || !params.key) fail();
				const [record] = await searchLibrary({key: params.key}, this.options);
				if (!record) fail();
				const target = primaryFileFor(libraryRoot(this.options), record);
				const result = await runProcess('/usr/bin/open', [target], {timeoutMs: 10000});
				if (result.code !== 0) throw new EngineError('file_missing', '未能打开文件。');
				return {opened: true};
			}
			case 'libraryDownloadUrl':
				return this.startUrlDownload(params);
			case 'libraryCancelItem': {
				const taskId = typeof params.taskId === 'string' ? params.taskId : '';
				const key = typeof params.key === 'string' ? params.key : '';
				const itemId = typeof params.id === 'string' ? params.id : taskId + '::' + key;
				if (this.urlDownloads.has(itemId)) {
					this.urlDownloads.get(itemId).controller.abort();
					this.urlDownloads.delete(itemId);
					this.markDirty();
					this.scheduleStatePush({immediate: true});
					return {cancelled: true};
				}
				if (!taskId || !key) fail();
				const fullId = taskId + '::' + key;
				this.cancelledItems.add(fullId);
				const running = this.itemControllers.get(fullId);
				if (running) {
					running.abort();
					this.markDirty();
					this.scheduleStatePush({immediate: true});
					return {cancelled: true};
				}
				const cancelled = await cancelQueuedLibraryItem(taskId, key, this.options);
				this.markDirty();
				this.scheduleStatePush({immediate: true});
				return cancelled;
			}
			case 'libraryDismissFailed': {
				const keys = Array.isArray(params.keys) ? params.keys : null;
				if (keys && keys.length) {
					for (const k of keys) this.urlFailures.delete(k);
				} else {
					this.urlFailures.clear();
				}
				const res = await dismissFailedLibraryItems(keys, this.options);
				this.markDirty();
				this.scheduleStatePush({immediate: true});
				return res;
			}
			case 'libraryDownloads':
				return this.buildDownloadsState();
			case 'libraryTasks':
				return boundedRows(
					(await listLibraryTasks(this.options))
						.slice(params.offset || 0)
						.slice(0, 200)
						.map((t) => summary(t)),
					460 * 1024,
				);
			case 'libraryTask': {
				const task = await getLibraryTask(params.id, this.options);
				const offset = Math.max(0, Number(params.offset) || 0);
				// `problems`: 'failed' lists failed and partial entries; true also lists pending ones.
				const wanted =
					params.problems === 'failed'
						? ['failed', 'partial']
						: params.problems === true
							? ['failed', 'partial', 'pending']
							: null;
				const items = wanted ? task.items.filter((i) => wanted.includes(i.status)) : task.items;
				return {
					...summary(task, Math.max(0, Number(params.folderOffset) || 0)),
					totalItems: items.length,
					items: boundedRows(items.slice(offset, offset + 100), 350 * 1024),
				};
			}
			case 'librarySearch': {
				const rawFilters =
					params.filters && typeof params.filters === 'object' ? params.filters : {};
				const {
					limit: filterLimit,
					sort: filterSort,
					kind,
					localFolder: filterLocalFolder,
					...dbFilters
				} = rawFilters;
				const localFolder =
					typeof params.localFolder === 'string'
						? params.localFolder
						: typeof filterLocalFolder === 'string'
							? filterLocalFolder
							: '';
				const baseOutputDir = await this.readConfiguredOutputDir();
				const baseOutputReal = await import('node:fs/promises').then(({realpath}) =>
					realpath(baseOutputDir).catch(() => path.resolve(baseOutputDir)),
				);
				const results = (await searchLibrary(dbFilters, this.options)).filter(
					(w) => !isEmptyPartialShell(w),
				);
				const root = libraryRoot(this.options);
				const localFolderScope =
					typeof params.localFolderScope === 'string' ? params.localFolderScope : null;
				const matched = results.filter((work) => {
					if (
						(localFolder || localFolderScope) &&
						!matchesLocalFolderFilter(work, localFolder, baseOutputReal, {
							scope: localFolderScope,
						})
					) {
						return false;
					}
					const k = desktopKind(work);
					if (!kind) return true;
					if (kind === 'video') return k === 'video' || k === 'audio';
					if (kind === 'post') return k === 'post' || k === 'article';
					return k === kind;
				});
				const wantEnvelope = params.paginated === true;
				const sort = String(params.sort ?? filterSort ?? 'newest').toLowerCase();
				if (sort === 'oldest') {
					matched.reverse();
				} else if (sort === 'title') {
					matched.sort((a, b) =>
						String(a.customTitle || a.title || '').localeCompare(
							String(b.customTitle || b.title || ''),
							'zh-CN',
							{numeric: true, sensitivity: 'base'},
						),
					);
				} else if (sort === 'platform') {
					matched.sort(
						(a, b) =>
							String(a.platform || '').localeCompare(String(b.platform || '')) ||
							String(a.customTitle || a.title || '').localeCompare(
								String(b.customTitle || b.title || ''),
								'zh-CN',
								{numeric: true, sensitivity: 'base'},
							),
					);
				}
				if (!wantEnvelope && kind === 'post') {
					matched.sort(
						(a, b) => Number(desktopKind(a) !== 'post') - Number(desktopKind(b) !== 'post'),
					);
				}
				const rawOffset = Number(params.offset);
				const offset = Number.isFinite(rawOffset) && rawOffset > 0 ? Math.floor(rawOffset) : 0;
				const rawLimit = Number(params.limit ?? filterLimit);
				const limit =
					Number.isFinite(rawLimit) && rawLimit > 0 ? Math.min(200, Math.floor(rawLimit)) : 100;
				const total = matched.length;
				const page = boundedRows(
					matched.slice(offset, offset + limit).map((work) => {
						const {
							platform,
							id,
							key,
							title,
							customTitle,
							author,
							filepath,
							status,
							sourceUrl,
							folders,
							topics,
							kind: workKind,
							bodyFormat,
							attachments,
							missing,
						} = work;
						const cover =
							attachments.find((a) => a.path && a.kind === 'image') ??
							attachments.find((a) => a.path && a.kind === 'video');
						const files = workFiles(root, work);
						return {
							platform,
							id,
							key,
							title: customTitle || title,
							author,
							filepath,
							primaryFile: primaryFileFor(root, work),
							savedDir: work.savedDir ?? null,
							localFolder: workLocalFolder(work, baseOutputReal),
							status,
							sourceUrl,
							kind: desktopKind({kind: workKind, platform, bodyFormat, attachments}),
							cover: cover ? path.join(root, cover.path) : null,
							files,
							mediaCount: files.length,
							coverKind: cover?.kind ?? null,
							missing: missing ?? [],
							folders: boundedRows(folders, 32768),
							topics: boundedRows(topics, 8192),
						};
					}),
					460 * 1024,
				);
				const hasMore = offset + page.length < total;
				if (wantEnvelope) return {items: page, hasMore, total};
				Object.defineProperties(page, {
					items: {value: page},
					hasMore: {value: hasMore},
					total: {value: total},
				});
				return page;
			}
			case 'libraryStats': {
				const dbSummary = await this.readDbSummary();
				return {
					root: libraryRoot(this.options),
					total: dbSummary.total,
					kinds: {...dbSummary.kinds},
					platforms: {...dbSummary.platforms},
					folders: {...dbSummary.folders},
				};
			}
			case 'libraryFolders': {
				const outputDir = await this.readConfiguredOutputDir();
				return listDownloadFolders(outputDir, this.options);
			}
			case 'libraryFolderCreate': {
				return this.withMutationLock(async () => {
					const outputDir =
						(await this.resolveOutputDir()) || (await this.readConfiguredOutputDir());
					const res = await createDownloadFolder(
						outputDir,
						{
							parent: typeof params.parent === 'string' ? params.parent : '',
							name: params.name,
						},
						this.options,
					);
					this.markDirty();
					this.scheduleStatePush({immediate: true});
					return res;
				});
			}
			case 'libraryFolderRename': {
				return this.withMutationLock(async () => {
					if (this.hasActiveDownloads()) {
						throw new EngineError('busy', '当前有进行中的下载任务，请等待完成后再重命名子文件夹。');
					}
					const outputDir =
						(await this.resolveOutputDir()) || (await this.readConfiguredOutputDir());
					const res = await renameDownloadFolder(
						outputDir,
						{folderPath: params.path, newName: params.newName},
						this.options,
					);
					this.markDirty();
					this.scheduleStatePush({immediate: true});
					return res;
				});
			}
			case 'libraryFolderDelete': {
				return this.withMutationLock(async () => {
					if (this.hasActiveDownloads()) {
						throw new EngineError('busy', '当前有进行中的下载任务，请等待完成后再删除子文件夹。');
					}
					const outputDir =
						(await this.resolveOutputDir()) || (await this.readConfiguredOutputDir());
					const res = await deleteDownloadFolder(
						outputDir,
						{
							folderPath: params.path,
							mode: params.mode === 'trash' ? 'trash' : 'move_to_root',
						},
						this.options,
					);
					this.markDirty();
					this.scheduleStatePush({immediate: true});
					return res;
				});
			}
			case 'libraryMoveWorks': {
				return this.withMutationLock(async () => {
					const keys = Array.isArray(params.keys) ? params.keys : [];
					const dbSummary = await this.readDbSummary();
					const activeKeys = new Set([
						...[...this.liveItems.values()].map((i) => i.key),
						...[...this.urlDownloads.values()].map((i) => i.key),
						...dbSummary.queued.map((i) => i.key),
					]);
					if (keys.some((k) => activeKeys.has(k))) {
						throw new EngineError('busy', '选中的条目正在下载或排队中，请等待完成后再移动。');
					}
					const outputDir =
						(await this.resolveOutputDir()) || (await this.readConfiguredOutputDir());
					const res = await moveLibraryWorksToFolder(
						outputDir,
						keys,
						typeof params.targetFolder === 'string' ? params.targetFolder : '',
						this.options,
					);
					this.markDirty();
					this.scheduleStatePush({immediate: true});
					return res;
				});
			}
			case 'libraryRemove': {
				return this.withMutationLock(async () => {
					const res = await removeLibraryWorks(params.keys, this.options);
					this.markDirty();
					this.scheduleStatePush({immediate: true});
					return res;
				});
			}
			case 'libraryRename': {
				return this.withMutationLock(async () => {
					const res = await renameLibraryWork(params.key, params.title, this.options);
					this.markDirty();
					this.scheduleStatePush({immediate: true});
					return res;
				});
			}
			case 'libraryRetry':
			case 'libraryResume': {
				this.assertNotMutating();
				if (params.id === 'url' && method === 'libraryRetry') {
					const key = Array.isArray(params.selected) ? params.selected[0] : null;
					const failed = key ? this.urlFailures.get(key) : [...this.urlFailures.values()][0];
					if (!failed) throw new EngineError('not_found', '找不到要重试的下载项。');
					return this.startUrlDownload({
						url: failed.sourceUrl,
						title: failed.title,
						referer: failed.referer,
						subfolder: failed.folder || '',
					});
				}
				this.preparing++;
				try {
					const task = await getLibraryTask(params.id, this.options);
					if (
						params.selected !== undefined &&
						(!Array.isArray(params.selected) ||
							!params.selected.every((k) => typeof k === 'string'))
					)
						fail();
					if (this.active.has(task.id)) throw new EngineError('busy', '这个任务还在保存中。');
					await markLibraryTaskQueued(
						task.id,
						this.options,
						method === 'libraryRetry' ? {selected: params.selected} : undefined,
					);
					this.markDirty();
					const queuedTask = this.queue(
						{...task, status: 'queued'},
						method === 'libraryRetry',
						params.selected,
					);
					this.scheduleStatePush({immediate: true});
					return queuedTask;
				} finally {
					this.preparing--;
				}
			}
			case 'libraryStart': {
				this.assertNotMutating();
				this.preparing++;
				try {
					const manifest = structuredClone(params.manifest);
					const entries = allEntries(manifest);
					const selected = params.selected;
					if (
						selected !== undefined &&
						(!Array.isArray(selected) || !selected.every((key) => typeof key === 'string'))
					)
						fail();
					// Deduplicate rapid repeated clicks on the exact same selection while active.
					const fp = batchFingerprint(entries, selected);
					const recent = this.recentStarts.get(fp);
					if (
						recent &&
						(this.active.has(recent.taskId) || Date.now() - recent.createdAt < 10_000)
					) {
						try {
							const existing = await getLibraryTask(recent.taskId, this.options);
							if (['queued', 'running'].includes(existing.status)) return summary(existing);
						} catch {}
					}
					const transfers = captureTransfers(entries);
					const visits = new Map();
					for (const entry of entries) {
						const visit = entry.visitUrl;
						delete entry.visitUrl;
						if (typeof visit !== 'string' || visit.length > 4096) continue;
						const local =
							this.options.localOrigin && visit.startsWith(this.options.localOrigin + '/');
						const accepted =
							entry.platform === 'xiaohongshu'
								? matchingTarget(entry.sourceUrl, entry) && matchingTarget(visit, entry)
								: entry.platform === 'x'
									? Boolean(
											matchXTarget(entry.sourceUrl, entry.id, this.options.localOrigin) &&
											matchXTarget(visit, entry.id, this.options.localOrigin),
										)
									: sameSite(visit, entry.sourceUrl);
						if (!local && !accepted) continue;
						try {
							visits.set(entryIdentity(entry).key, visit);
						} catch {
							/* prepareLibraryTask reports invalid entries */
						}
					}
					const targetSubfolder = normalizeRelativeFolder(params.subfolder ?? '');
					const task = await prepareLibraryTask(manifest, {
						...this.options,
						selected,
						nativeQueue: true,
						subfolder: targetSubfolder || undefined,
						deferAttachment: transfers.deferAttachment,
					});
					this.recentStarts.set(fp, {taskId: task.id, createdAt: Date.now()});
					while (this.recentStarts.size > 32)
						this.recentStarts.delete(this.recentStarts.keys().next().value);
					for (const [key, visit] of visits) this.visits.set(task.id + '\n' + key, visit);
					// The extension reads pages after the task exists; the worker waits for them.
					if (params.feed === true) this.feeders.set(task.id, Date.now());
					this.markDirty();
					const started = this.queue(task, false, undefined, transfers.pending);
					this.scheduleStatePush({immediate: true});
					return started;
				} finally {
					this.preparing--;
				}
			}
			case 'collectionsList':
				return boundedCollectionsList(
					await listCollectionFolders({
						...this.options,
						...(typeof params.platform === 'string' && params.platform.trim()
							? {platform: params.platform.trim()}
							: {}),
					}),
				);
			case 'collectionsQuery': {
				const filters =
					params.filters && typeof params.filters === 'object'
						? {...params.filters, ...params}
						: params;
				const rawResult = await queryCollectionItems(filters, this.options);
				const compactItems = rawResult.items.map(compactCollectionItem);
				const items = boundedRows(compactItems, COLLECTION_FRAME_BUDGET);
				const truncated = items.length < rawResult.items.length;
				const nextOffset = rawResult.offset + items.length;
				return {
					...rawResult,
					items,
					...(truncated ? {truncated: true} : {}),
					...(truncated || nextOffset < rawResult.total ? {nextOffset} : {}),
				};
			}
			case 'collectionsGet': {
				if (typeof params.key !== 'string' || !params.key.trim()) fail();
				return boundedCollectionDetail(await getCollectionItem(params.key, this.options));
			}
			case 'collectionsUpdateNotes': {
				if (typeof params.key !== 'string' || !params.key.trim()) fail();
				const updated = await updateCollectionItemNotes(
					params.key,
					{userNotes: params.userNotes, userTags: params.userTags},
					this.options,
				);
				void this.emitCollectionsState();
				return updated;
			}
			case 'collectionsSyncBilibili': {
				const runSync = (cookiesFile) =>
					syncBilibiliCollections({
						...this.options,
						...(cookiesFile ? {cookiesFile} : {}),
						force: params.force === true,
						mode: params.mode === 'backfill' ? 'backfill' : 'incremental',
						...(typeof params.folderId === 'string' && params.folderId.trim()
							? {folderId: params.folderId.trim()}
							: {}),
						...(Number.isSafeInteger(params.maxPages) && params.maxPages > 0
							? {maxPages: params.maxPages}
							: {}),
					});
				let syncResult;
				if (
					this.options.cookiesFile ||
					this.options.discoverFolders ||
					this.options.readPage ||
					this.options.fetchImpl
				) {
					syncResult = await runSync(this.options.cookiesFile);
				} else {
					const session = await this.session();
					syncResult = await session.withCookies('https://www.bilibili.com/', runSync);
				}
				void this.emitCollectionsState();
				return syncResult;
			}
			case 'collectionsIngestPage': {
				let ingestPayload = params;
				if (typeof params.rawBody === 'string' && !Array.isArray(params.items)) {
					const rawUrl =
						typeof params.interceptedUrl === 'string'
							? params.interceptedUrl
							: typeof params.rawUrl === 'string'
								? params.rawUrl
								: typeof params.url === 'string'
									? params.url
									: '';
					const parsed = parseInterceptedCollectionResponse(
						params.platform,
						rawUrl,
						params.rawBody,
						{status: params.httpStatus ?? params.status},
					);
					if (!parsed.ok) {
						const failure = await recordSyncFailure(
							params.platform,
							{reason: parsed.risk, message: parsed.message},
							this.options,
						);
						void this.emitCollectionsState();
						return {
							ok: false,
							circuitBroken: true,
							anomaly: parsed.risk,
							reason: failure.reason,
							status: failure.status,
							message: failure.message,
							cooldownUntil: failure.cooldownUntil,
							added: 0,
							updated: 0,
							skipped: 0,
							hitAnchor: false,
							shouldContinue: false,
							nextCursor: null,
						};
					}
					if (parsed.ignored) {
						return {
							ok: true,
							ignored: true,
							circuitBroken: false,
							platform: params.platform,
							added: 0,
							updated: 0,
							skipped: 0,
							hitAnchor: false,
							shouldContinue: true,
							hasMore: true,
							nextCursor: null,
						};
					}
					let resolvedFolder = parsed.folder;
					if (params.folder && typeof params.folder === 'object') {
						resolvedFolder = {
							...parsed.folder,
							...(params.folder.id ? {id: params.folder.id} : {}),
							...(params.folder.name && !parsed.folder?.name ? {name: params.folder.name} : {}),
							...(params.folder.url ? {url: params.folder.url} : {}),
						};
					} else if (
						typeof params.pageUrl === 'string' &&
						params.pageUrl.startsWith('https://') &&
						parsed.folder?.id === 'collected'
					) {
						resolvedFolder = {
							...parsed.folder,
							url: params.pageUrl,
						};
					}
					ingestPayload = {
						platform: params.platform,
						folder: resolvedFolder,
						items: parsed.items,
						cursor: params.cursor,
						resumeCursor: params.resumeCursor,
						nextCursor: params.nextCursor ?? parsed.nextCursor,
						hasMore: parsed.hasMore,
						mode: params.mode,
						pageIndex: params.pageIndex,
						maxPages: params.maxPages,
						syncStartedAt: params.syncStartedAt,
						force: params.force,
					};
				}
				const res = await ingestCollectionPage(ingestPayload, this.options);
				void this.emitCollectionsState();
				return res;
			}
			case 'collectionsSyncStatus':
				return getSyncStatus(this.options);
			case 'collectionsRecordFailure': {
				if (typeof params.platform !== 'string' || !params.platform.trim()) fail();
				const res = await recordSyncFailure(
					params.platform,
					{
						reason: params.reason,
						message: params.message,
						cooldownMs: params.cooldownMs,
					},
					this.options,
				);
				void this.emitCollectionsState();
				return res;
			}
			case 'collectionsResetStatus': {
				if (typeof params.platform !== 'string' || !params.platform.trim()) fail();
				const res = await clearSyncCircuitBreaker(params.platform, this.options);
				void this.emitCollectionsState();
				return res;
			}
			case 'collectionsDownloadItem': {
				if (typeof params.key !== 'string' || !params.key.trim()) fail();
				const item = await getCollectionItem(params.key, this.options);
				if (!item) throw new EngineError('not_found', '找不到该收藏条目。');
				return this.startUrlDownload({
					url: item.sourceUrl,
					title: item.title || undefined,
					kind: item.kind === 'audio' ? 'audio' : 'video',
					subfolder: typeof params.subfolder === 'string' ? params.subfolder : undefined,
				});
			}
			default:
				fail();
		}
	}
}
