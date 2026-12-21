import {chmod, copyFile, mkdtemp, rm, stat} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {ytDlpCommand} from '../dependencies.mjs';
import {runProcess} from '../process.mjs';
import {classifyEngineError} from '../yt-dlp.mjs';
import {discoverBilibiliFolders, readBilibiliPage} from './bilibili.mjs';
import {displayTitle, keyFor, publicUrl, workFile} from './content.mjs';
import {hasTable, openLibrary, openLibraryReadOnly, problem, transaction} from './storage.mjs';

export const DEFAULT_SYNC_COOLDOWN_MS = 6 * 60 * 60 * 1000;
export const DEFAULT_MAX_INCREMENTAL_PAGES = 5;
export const DEFAULT_MAX_BACKFILL_PAGES = 3;
export const MAX_ALLOWED_PAGES = 10;
export const DEFAULT_MAX_TOTAL_PAGES = 10;
export const HUMAN_DELAY_MIN_MS = 2000;
export const HUMAN_DELAY_MAX_MS = 5000;

const RECENT_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;
const VALID_KINDS = new Set(['video', 'audio', 'post', 'article', 'text']);
const AUTH_FAILURE_REASONS = new Set([
	'login_expired',
	'auth_required',
	'verification_required',
	'forbidden',
	'access_restricted',
]);
const SENSITIVE_QUERY_PARAM_RE =
	/^(?:.*(?:token|secret|cookie|session|credential|password|passwd|auth|signature).*|(?:.*[_-])?(?:sig|sign)(?:[_-].*)?|x-(?:amz|goog|oss|cos|bce|qiniu)-.*|ossaccesskeyid|api[_-]?key|access[_-]?key|key[_-]?pair[_-]?id|key|policy|expires?|wstime|ticket|pwd|sessdata|bili_jct|ct0|web_session)$/i;
const MAX_TRANSCRIPT_TEXT_LENGTH = 2_000_000;
const MAX_TRANSCRIPT_SEGMENTS = 50_000;
const LOCAL_PATH_KEY_RE = /(?:path|filepath|saveddir|savedfiles|filename|(?:^|[_-])dir$)/i;
const ABSOLUTE_FS_PATH_RE = /^(?:\/(?!\/)|~\/|[A-Za-z]:[\\/]|\\\\)/;
const EMBEDDED_LOCAL_PATH_RE =
	/(^|[\s"'=(])(?:file:\/\/[^\s"')<>]*|\/(?:Users|home|var|tmp|private|etc|opt|mnt|Volumes)\/[^\s"')<>]*|~\/[^\s"')<>]*|[A-Za-z]:[\\/][^\s"')<>]*|\\\\[^\s"')<>]+)/gi;
const EXPORT_SENSITIVE_KV_RE =
	/\b(?:xsec_token|access_token|auth_token|token|signature|sig|sign|cookie|sessdata|bili_jct|ct0|web_session|x-amz-signature|x-goog-signature|wssecret|wstime|api[_-]?key|access[_-]?key|password|passwd|auth)\s*[:=]\s*[^\s&;"',)]+/gi;
const EXPORT_BEARER_RE = /\bbearer\s+[A-Za-z0-9._~+/-]{4,}/gi;
const SENSITIVE_META_KEY_RE =
	/(?:token|cookie|auth|secret|signature|password|passwd|session|credential|header|sessdata|bili_jct|ct0|wssecret|wstime|policy|key[_-]?pair[_-]?id|x-(?:amz|goog|oss|cos|bce|qiniu)-|(?:^|[_-])(?:sig|sign|pwd|expires?)(?:$|[_-]))/i;
const SENSITIVE_VALUE_RE =
	/(?:\b(?:sessdata|bili_jct|auth_token|web_session|ct0|wssecret|wstime|x-goog-signature|x-amz-signature|x-amz-credential|x-amz-security-token|set-cookie|authorization|key-pair-id)\s*[:=]|\bbearer\s+[A-Za-z0-9._~+/-]{8,})/i;
const SAFE_FOLDER_QUERY_PARAMS = Object.freeze({
	xiaohongshu: ['tab', 'subTab', 'board_id'],
	bilibili: ['fid'],
	youtube: ['list'],
	default: ['fid', 'tab', 'subTab'],
});

const YOUTUBE_PLAYLIST_HOSTS = new Set([
	'youtube.com',
	'www.youtube.com',
	'm.youtube.com',
	'music.youtube.com',
	'youtu.be',
]);

export const COLLECTION_PLATFORMS = Object.freeze([
	Object.freeze({
		platform: 'bilibili',
		label: 'B站',
		englishLabel: 'Bilibili',
		syncMode: 'api',
		collectionsUrl: 'https://www.bilibili.com/',
	}),
	Object.freeze({
		platform: 'xiaohongshu',
		label: '小红书',
		englishLabel: 'Xiaohongshu',
		syncMode: 'browser_intercept',
		collectionsUrl: 'https://www.xiaohongshu.com/user/profile/me',
	}),
	Object.freeze({
		platform: 'x',
		label: 'X',
		englishLabel: 'X',
		syncMode: 'browser_intercept',
		collectionsUrl: 'https://x.com/i/bookmarks',
	}),
	Object.freeze({
		platform: 'youtube',
		label: 'YouTube',
		englishLabel: 'YouTube',
		syncMode: 'yt-dlp',
		collectionsUrl: 'https://www.youtube.com/feed/playlists',
	}),
]);

const PLATFORM_META = new Map(COLLECTION_PLATFORMS.map((p) => [p.platform, p]));

function nowTimestamp(options) {
	const raw = typeof options?.now === 'function' ? options.now() : options?.now;
	const ms = typeof raw === 'number' && Number.isFinite(raw) ? raw : Date.now();
	return {ms, iso: new Date(ms).toISOString()};
}

function validatePlatform(platform) {
	if (typeof platform !== 'string' || !/^[a-z0-9][a-z0-9_-]{0,60}$/i.test(platform.trim())) {
		throw problem('invalid_options', 'Collection platform must be a valid platform identifier.');
	}
	return platform.trim().toLowerCase();
}

function platformLabel(platform) {
	return PLATFORM_META.get(platform)?.label ?? platform;
}

function boundedText(value, max = 4096) {
	return typeof value === 'string' ? value.trim().slice(0, max) : '';
}

function finiteNonNegInt(value) {
	const n = Number(value);
	return Number.isSafeInteger(n) && n >= 0 ? n : null;
}

function parseIsoDate(value) {
	if (value === null || value === undefined || value === '') return null;
	if (typeof value === 'number' && Number.isFinite(value) && value > 0) {
		const ms = value < 1e12 ? value * 1000 : value;
		const d = new Date(ms);
		return Number.isNaN(d.getTime()) ? null : d.toISOString();
	}
	if (typeof value === 'string') {
		const trimmed = value.trim();
		if (!trimmed) return null;
		const ms = Date.parse(trimmed);
		if (!Number.isNaN(ms)) return new Date(ms).toISOString();
	}
	return null;
}

export function sanitizeCoverUrl(raw) {
	if (typeof raw !== 'string') return null;
	const trimmed = raw.trim();
	if (!trimmed || trimmed.length > 4096) return null;
	let u;
	try {
		u = new URL(trimmed);
	} catch {
		return null;
	}
	if (u.protocol !== 'https:') return null;
	u.username = '';
	u.password = '';
	u.hash = '';
	const paramKeys = Array.from(u.searchParams.keys());
	for (const key of paramKeys) {
		if (SENSITIVE_QUERY_PARAM_RE.test(key)) u.searchParams.delete(key);
	}
	const href = u.href;
	return href.length <= 4096 ? href : null;
}

export function sanitizeFolderUrl(raw, platform = '') {
	if (typeof raw !== 'string') return null;
	const trimmed = raw.trim();
	if (!trimmed || trimmed.length > 4096) return null;
	let u;
	try {
		u = new URL(trimmed);
	} catch {
		return null;
	}
	if (u.protocol !== 'https:' || u.username || u.password) return null;
	const host = u.hostname.toLowerCase();
	let allowed = SAFE_FOLDER_QUERY_PARAMS.default;
	if (
		platform === 'xiaohongshu' ||
		host === 'xiaohongshu.com' ||
		host.endsWith('.xiaohongshu.com')
	) {
		allowed = SAFE_FOLDER_QUERY_PARAMS.xiaohongshu;
	} else if (platform === 'bilibili' || host === 'bilibili.com' || host.endsWith('.bilibili.com')) {
		allowed = SAFE_FOLDER_QUERY_PARAMS.bilibili;
	} else if (platform === 'youtube' || host === 'youtube.com' || host.endsWith('.youtube.com')) {
		allowed = SAFE_FOLDER_QUERY_PARAMS.youtube;
	}
	const qs = new URLSearchParams();
	for (const name of allowed) {
		const value = u.searchParams.get(name);
		if (value && /^[A-Za-z0-9_-]{1,128}$/.test(value) && !SENSITIVE_QUERY_PARAM_RE.test(name)) {
			qs.set(name, value);
		}
	}
	u.hash = '';
	u.search = qs.toString();
	return u.href.length <= 4096 ? u.href : null;
}

function defaultSourceUrl(platform, itemId) {
	const encoded = encodeURIComponent(itemId);
	if (platform === 'bilibili') return `https://www.bilibili.com/video/${encoded}/`;
	if (platform === 'xiaohongshu') return `https://www.xiaohongshu.com/explore/${encoded}`;
	if (platform === 'x') return `https://x.com/i/status/${encoded}`;
	if (platform === 'youtube') return `https://www.youtube.com/watch?v=${encoded}`;
	return '';
}

function sanitizeSourceUrl(raw, platform, itemId) {
	if (typeof raw === 'string' && raw.trim()) {
		const cleaned = publicUrl(raw.trim());
		if (cleaned) return cleaned;
	}
	const fallback = defaultSourceUrl(platform, itemId);
	if (!fallback) throw problem('invalid_entry', 'Each collection item requires a valid sourceUrl.');
	return fallback;
}

function sanitizeUrlInMeta(rawUrl) {
	let u;
	try {
		u = new URL(rawUrl);
	} catch {
		return null;
	}
	if (!['http:', 'https:'].includes(u.protocol)) return null;
	u.username = '';
	u.password = '';
	u.hash = '';
	for (const key of Array.from(u.searchParams.keys())) {
		if (SENSITIVE_QUERY_PARAM_RE.test(key)) u.searchParams.delete(key);
	}
	return u.href.slice(0, 512);
}

function sanitizeMetaValue(value, depth) {
	if (value === null || typeof value === 'boolean') return value;
	if (typeof value === 'number') return Number.isFinite(value) ? value : undefined;
	if (typeof value === 'string') {
		const trimmed = value.trim();
		if (!trimmed) return '';
		if (/^https?:\/\/\S+$/i.test(trimmed)) {
			const cleanedUrl = sanitizeUrlInMeta(trimmed);
			if (!cleanedUrl || SENSITIVE_VALUE_RE.test(cleanedUrl)) return undefined;
			return cleanedUrl;
		}
		if (SENSITIVE_VALUE_RE.test(trimmed)) return undefined;
		const scrubbed = trimmed.replace(/https?:\/\/[^\s"'<>]+/gi, (match) => {
			const cleaned = sanitizeUrlInMeta(match);
			return cleaned ?? '';
		});
		if (SENSITIVE_VALUE_RE.test(scrubbed)) return undefined;
		return scrubbed.slice(0, 512);
	}
	if (depth >= 4) return undefined;
	if (Array.isArray(value)) {
		const out = [];
		for (const item of value.slice(0, 32)) {
			const cleaned = sanitizeMetaValue(item, depth + 1);
			if (cleaned !== undefined) out.push(cleaned);
		}
		return out;
	}
	if (typeof value === 'object') {
		const out = {};
		for (const [k, v] of Object.entries(value)) {
			if (SENSITIVE_META_KEY_RE.test(k)) continue;
			const cleaned = sanitizeMetaValue(v, depth + 1);
			if (cleaned !== undefined) out[k] = cleaned;
		}
		return out;
	}
	return undefined;
}

function sanitizeRawMeta(meta) {
	if (!meta || typeof meta !== 'object' || Array.isArray(meta)) return {};
	const out = sanitizeMetaValue(meta, 0);
	if (!out || typeof out !== 'object' || Array.isArray(out)) return {};
	const json = JSON.stringify(out);
	return json.length <= 4096 ? out : {};
}

function sanitizeExportUrl(raw, {httpsOnly = false} = {}) {
	if (typeof raw !== 'string') return null;
	const trimmed = raw.trim();
	if (!trimmed || trimmed.length > 4096) return null;
	let u;
	try {
		u = new URL(trimmed);
	} catch {
		return null;
	}
	if (httpsOnly ? u.protocol !== 'https:' : !['http:', 'https:'].includes(u.protocol)) return null;
	u.username = '';
	u.password = '';
	u.hash = '';
	for (const key of Array.from(u.searchParams.keys())) {
		if (SENSITIVE_QUERY_PARAM_RE.test(key)) u.searchParams.delete(key);
	}
	const href = u.href;
	return href.length <= 4096 ? href : null;
}

function scrubExportString(raw, {dropOnLocalPath = false} = {}) {
	if (typeof raw !== 'string') return '';
	const trimmed = raw.trim();
	if (!trimmed) return '';
	if (dropOnLocalPath && (ABSOLUTE_FS_PATH_RE.test(trimmed) || /^file:\/\//i.test(trimmed))) {
		return undefined;
	}
	let cleaned = raw.replace(/https?:\/\/[^\s"'<>]+/gi, (match) => {
		const safe = sanitizeExportUrl(match);
		return safe ?? '[redacted-url]';
	});
	cleaned = cleaned.replace(EMBEDDED_LOCAL_PATH_RE, '$1[redacted-path]');
	cleaned = cleaned.replace(EXPORT_SENSITIVE_KV_RE, '[redacted]');
	cleaned = cleaned.replace(EXPORT_BEARER_RE, '[redacted]');
	if (ABSOLUTE_FS_PATH_RE.test(cleaned.trim())) {
		return dropOnLocalPath ? undefined : '[redacted-path]';
	}
	return cleaned;
}

function stripLocalPathsFromMeta(value, depth = 0) {
	if (value === null || typeof value === 'boolean' || typeof value === 'number') return value;
	if (typeof value === 'string') {
		return scrubExportString(value, {dropOnLocalPath: true});
	}
	if (depth >= 4) return undefined;
	if (Array.isArray(value)) {
		const out = [];
		for (const entry of value) {
			const cleaned = stripLocalPathsFromMeta(entry, depth + 1);
			if (cleaned !== undefined) out.push(cleaned);
		}
		return out;
	}
	if (typeof value === 'object') {
		const out = {};
		for (const [k, v] of Object.entries(value)) {
			if (LOCAL_PATH_KEY_RE.test(k)) continue;
			const cleaned = stripLocalPathsFromMeta(v, depth + 1);
			if (cleaned !== undefined) out[k] = cleaned;
		}
		return out;
	}
	return undefined;
}

function normalizeTranscriptSegment(seg) {
	if (!seg || typeof seg !== 'object' || Array.isArray(seg)) {
		throw problem('invalid_options', 'Each transcript segment must be an object.');
	}
	if (typeof seg.text !== 'string') {
		throw problem('invalid_options', 'Each transcript segment must include string text.');
	}
	const out = {text: seg.text};
	if (seg.start !== undefined && seg.start !== null) {
		const start = Number(seg.start);
		if (!Number.isFinite(start) || start < 0) {
			throw problem('invalid_options', 'Transcript segment start must be a non-negative number.');
		}
		out.start = start;
	}
	if (seg.end !== undefined && seg.end !== null) {
		const end = Number(seg.end);
		if (!Number.isFinite(end) || end < 0) {
			throw problem('invalid_options', 'Transcript segment end must be a non-negative number.');
		}
		out.end = end;
	}
	return out;
}

function parseStoredSegments(raw) {
	if (typeof raw !== 'string' || !raw) return [];
	try {
		const parsed = JSON.parse(raw);
		if (!Array.isArray(parsed)) return [];
		const out = [];
		for (const seg of parsed) {
			if (!seg || typeof seg !== 'object' || typeof seg.text !== 'string') continue;
			const entry = {text: seg.text};
			if (typeof seg.start === 'number' && Number.isFinite(seg.start) && seg.start >= 0) {
				entry.start = seg.start;
			}
			if (typeof seg.end === 'number' && Number.isFinite(seg.end) && seg.end >= 0) {
				entry.end = seg.end;
			}
			out.push(entry);
		}
		return out;
	} catch {
		return [];
	}
}

function formatTranscriptRow(row) {
	if (!row) return null;
	const durationSec =
		typeof row.duration_sec === 'number' && Number.isFinite(row.duration_sec)
			? row.duration_sec
			: null;
	return {
		text: typeof row.text === 'string' ? row.text : '',
		segments: parseStoredSegments(row.segments_json),
		language: typeof row.language === 'string' ? row.language : '',
		method: typeof row.method === 'string' ? row.method : '',
		modelId: typeof row.model_id === 'string' ? row.model_id : '',
		durationSec,
		updatedAt: row.updated_at,
	};
}

function loadTranscriptsMap(db, keys) {
	const map = new Map();
	if (!keys.length || !hasTable(db, 'item_transcripts')) return map;
	const chunkSize = 500;
	for (let i = 0; i < keys.length; i += chunkSize) {
		const slice = keys.slice(i, i + chunkSize);
		const placeholders = slice.map(() => '?').join(',');
		const rows = db
			.prepare(`SELECT * FROM item_transcripts WHERE item_key IN (${placeholders})`)
			.all(...slice);
		for (const row of rows) {
			map.set(row.item_key, formatTranscriptRow(row));
		}
	}
	return map;
}

function parseJsonArray(raw) {
	if (typeof raw !== 'string' || !raw) return [];
	try {
		const parsed = JSON.parse(raw);
		return Array.isArray(parsed) ? parsed.filter((v) => typeof v === 'string') : [];
	} catch {
		return [];
	}
}

function parseJsonObject(raw) {
	if (typeof raw !== 'string' || !raw) return {};
	try {
		const parsed = JSON.parse(raw);
		return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
	} catch {
		return {};
	}
}

function isEmptyPartialShell(work) {
	return (
		work?.status === 'partial' &&
		!work.body &&
		!(work.attachments ?? []).some((a) => typeof a.path === 'string' && a.path)
	);
}

function workFiles(root, work) {
	if (Array.isArray(work.savedFiles) && work.savedFiles.length) return work.savedFiles;
	return (work.attachments ?? []).filter((a) => a.path).map((a) => path.join(root, a.path));
}

const SUBTITLE_EXT_RE = /\.(?:vtt|srt)$/i;

function primaryFileFor(root, work) {
	const attachments = work.attachments ?? [];
	const primaryMedia = attachments.find((a) => a.path && a.kind !== 'subtitle');
	if (primaryMedia?.savedPath && !work.savedDir) return primaryMedia.savedPath;
	if (typeof work.savedDir === 'string' && work.savedDir) return work.savedDir;
	if (Array.isArray(work.savedFiles) && work.savedFiles.length) {
		const nonSubtitle = work.savedFiles.find(
			(f) => typeof f === 'string' && !SUBTITLE_EXT_RE.test(f),
		);
		return nonSubtitle ?? work.savedFiles[0];
	}
	if (primaryMedia) return path.join(root, primaryMedia.path);
	const anyAttachment = attachments.find((a) => a.path);
	if (anyAttachment) return path.join(root, anyAttachment.path);
	return workFile(root, work);
}

function formatSyncState(platform, row, nowMs) {
	const cooldownUntil = row?.cooldown_until ?? null;
	const cooldownMs = cooldownUntil ? Date.parse(cooldownUntil) : Number.NaN;
	const inCooldown = Number.isFinite(cooldownMs) && cooldownMs > nowMs;
	return {
		platform,
		label: platformLabel(platform),
		status: row?.status ?? 'idle',
		reason: row?.reason ?? null,
		message: row?.message ?? '',
		lastSyncAt: row?.last_sync_at ?? null,
		lastSuccessAt: row?.last_success_at ?? null,
		cooldownUntil,
		inCooldown,
		lastAdded: Number(row?.last_added ?? 0),
		lastPages: Number(row?.last_pages ?? 0),
		circuitBroken: Boolean(row?.circuit_broken),
		updatedAt: row?.updated_at ?? null,
	};
}

function writeSyncFailure(db, platform, {reason, message, cooldownMs}, now) {
	const safeReason = boundedText(reason || 'rate_limited', 128) || 'rate_limited';
	const status = AUTH_FAILURE_REASONS.has(safeReason) ? 'needs_auth' : 'cooldown';
	const safeMessage = boundedText(message || '', 1024);
	const duration =
		typeof cooldownMs === 'number' && Number.isFinite(cooldownMs) && cooldownMs > 0
			? cooldownMs
			: DEFAULT_SYNC_COOLDOWN_MS;
	const cooldownUntil = new Date(now.ms + duration).toISOString();
	db.prepare(
		`INSERT INTO collection_sync_state (
			platform, status, reason, message, last_sync_at, last_success_at,
			cooldown_until, last_added, last_pages, circuit_broken, updated_at
		) VALUES (?, ?, ?, ?, ?, NULL, ?, 0, 0, 1, ?)
		ON CONFLICT(platform) DO UPDATE SET
			status = excluded.status,
			reason = excluded.reason,
			message = excluded.message,
			last_sync_at = excluded.last_sync_at,
			cooldown_until = excluded.cooldown_until,
			circuit_broken = 1,
			updated_at = excluded.updated_at`,
	).run(platform, status, safeReason, safeMessage, now.iso, cooldownUntil, now.iso);
	const row = db.prepare('SELECT * FROM collection_sync_state WHERE platform = ?').get(platform);
	return formatSyncState(platform, row, now.ms);
}

function writeSyncSuccess(db, platform, {added, pages, cooldownMs, syncStartedAt, force}, now) {
	const existing = db
		.prepare(
			'SELECT status, reason, message, cooldown_until, circuit_broken, updated_at FROM collection_sync_state WHERE platform = ?',
		)
		.get(platform);
	if (existing && Number(existing.circuit_broken) === 1) {
		const existingMs = Date.parse(existing.updated_at ?? '');
		const startedMs = syncStartedAt ? Date.parse(syncStartedAt) : now.ms;
		const trippedAfterStart =
			Number.isFinite(existingMs) &&
			Number.isFinite(startedMs) &&
			(existingMs > startedMs || (!force && existingMs >= startedMs));
		if (trippedAfterStart || !force) {
			return {
				cooldownUntil: existing.cooldown_until ?? null,
				circuitBroken: true,
				preservedBreaker: true,
				status: existing.status ?? 'cooldown',
				reason: existing.reason ?? 'circuit_broken',
				message: existing.message ?? '',
			};
		}
	}

	const duration =
		typeof cooldownMs === 'number' && Number.isFinite(cooldownMs) && cooldownMs > 0
			? cooldownMs
			: DEFAULT_SYNC_COOLDOWN_MS;
	const cooldownUntil = new Date(now.ms + duration).toISOString();
	db.prepare(
		`INSERT INTO collection_sync_state (
			platform, status, reason, message, last_sync_at, last_success_at,
			cooldown_until, last_added, last_pages, circuit_broken, updated_at
		) VALUES (?, 'ok', NULL, '', ?, ?, ?, ?, ?, 0, ?)
		ON CONFLICT(platform) DO UPDATE SET
			status = 'ok',
			reason = NULL,
			message = '',
			last_sync_at = excluded.last_sync_at,
			last_success_at = excluded.last_success_at,
			cooldown_until = excluded.cooldown_until,
			last_added = excluded.last_added,
			last_pages = excluded.last_pages,
			circuit_broken = 0,
			updated_at = excluded.updated_at`,
	).run(platform, now.iso, now.iso, cooldownUntil, added, pages, now.iso);
	return {
		cooldownUntil,
		circuitBroken: false,
		preservedBreaker: false,
		status: 'ok',
		reason: null,
		message: '',
	};
}

function hydrateItem(root, row, folderList, {detailed = false, transcript = undefined} = {}) {
	let work = null;
	if (row.work_record) {
		try {
			const parsed = JSON.parse(row.work_record);
			if (parsed && !isEmptyPartialShell(parsed)) work = parsed;
		} catch {}
	}
	const coverUrl = row.cover_url ?? null;
	const coverPath = row.cover_path ?? null;
	const kind = row.kind || 'post';
	const archived = Boolean(work);
	const item = {
		key: row.key,
		platform: row.platform,
		itemId: row.item_id,
		kind,
		title: row.title ?? '',
		author: row.author ?? '',
		summary: row.summary ?? '',
		coverUrl,
		coverPath,
		sourceUrl: row.source_url,
		collectedAt: row.collected_at ?? null,
		firstSeenAt: row.first_seen_at,
		updatedAt: row.updated_at,
		userNotes: row.user_notes ?? '',
		userTags: parseJsonArray(row.user_tags),
		isTextOnly: !coverUrl && !coverPath && (kind === 'text' || kind === 'post'),
		folders: folderList,
		archived,
		archivedFilepath: work ? workFile(root, work) : null,
		archivedPrimaryFile: work ? primaryFileFor(root, work) : null,
		archivedSavedDir: typeof work?.savedDir === 'string' && work.savedDir ? work.savedDir : null,
		archivedFiles: work ? workFiles(root, work) : [],
	};
	if (detailed) {
		item.archivedBody = typeof work?.body === 'string' ? work.body : null;
		item.archivedTitle = work ? displayTitle(work) : null;
		item.archivedAuthor = typeof work?.author === 'string' ? work.author : null;
		item.archivedAttachments = work
			? (work.attachments ?? []).map((a) => ({
					...a,
					fullPath: a.path ? path.join(root, a.path) : null,
				}))
			: [];
		item.rawMeta = sanitizeRawMeta(parseJsonObject(row.raw_meta));
		item.transcript = transcript ?? null;
	}
	return item;
}

async function openForRead(options = {}) {
	if (options.readOnly === true) return openLibraryReadOnly(options);
	return openLibrary(options);
}

function loadItemFoldersMap(db, keys) {
	const map = new Map();
	if (!keys.length) return map;
	const chunkSize = 500;
	for (let i = 0; i < keys.length; i += chunkSize) {
		const slice = keys.slice(i, i + chunkSize);
		const placeholders = slice.map(() => '?').join(',');
		const rows = db
			.prepare(
				`SELECT cfi.item_key, cf.key AS folder_key, cf.name AS folder_name
				 FROM collection_folder_items cfi
				 JOIN collection_folders cf ON cf.key = cfi.folder_key
				 WHERE cfi.item_key IN (${placeholders})
				 ORDER BY cf.name ASC, cf.key ASC`,
			)
			.all(...slice);
		for (const r of rows) {
			let list = map.get(r.item_key);
			if (!list) {
				list = [];
				map.set(r.item_key, list);
			}
			list.push({key: r.folder_key, name: r.folder_name});
		}
	}
	return map;
}

function isRecentRow(row, cutoffIso) {
	if (row.first_seen_at && row.first_seen_at >= cutoffIso) return true;
	if (row.collected_at && row.collected_at >= cutoffIso) return true;
	return false;
}

export async function listCollectionFolders(options = {}) {
	const now = nowTimestamp(options);
	const cutoffIso = new Date(now.ms - RECENT_WINDOW_MS).toISOString();
	const filterPlatform =
		typeof options.platform === 'string' &&
		options.platform.trim() &&
		options.platform.trim().toLowerCase() !== 'all'
			? options.platform.trim().toLowerCase()
			: null;

	const buildEmptyResult = () => {
		const basePlatforms = COLLECTION_PLATFORMS.map((p) => {
			const state = formatSyncState(p.platform, null, now.ms);
			return {
				platform: state.platform,
				label: state.label,
				status: state.status,
				reason: state.reason,
				message: state.message,
				lastSyncAt: state.lastSyncAt,
				lastSuccessAt: state.lastSuccessAt,
				cooldownUntil: state.cooldownUntil,
				inCooldown: state.inCooldown,
				circuitBroken: state.circuitBroken,
				totalItems: 0,
				recentCount: 0,
				folders: [],
			};
		});
		const platforms = filterPlatform
			? basePlatforms.filter((p) => p.platform === filterPlatform)
			: basePlatforms;
		return {platforms, totalItems: 0, recentCount: 0};
	};

	const ctx = await openForRead(options);
	if (!ctx) return buildEmptyResult();
	try {
		if (
			options.readOnly === true &&
			(!hasTable(ctx.db, 'collection_items') ||
				!hasTable(ctx.db, 'collection_folders') ||
				!hasTable(ctx.db, 'collection_sync_state'))
		) {
			return buildEmptyResult();
		}

		const syncRows = ctx.db.prepare('SELECT * FROM collection_sync_state').all();
		const syncByPlatform = new Map(syncRows.map((r) => [r.platform, r]));

		const folderRows = ctx.db
			.prepare('SELECT * FROM collection_folders ORDER BY platform ASC, name ASC, folder_id ASC')
			.all();
		const foldersByPlatform = new Map();
		for (const f of folderRows) {
			let list = foldersByPlatform.get(f.platform);
			if (!list) {
				list = [];
				foldersByPlatform.set(f.platform, list);
			}
			list.push({
				key: f.key,
				platform: f.platform,
				folderId: f.folder_id,
				name: f.name,
				url: f.url ?? null,
				total: f.total ?? null,
				itemCount: Number(f.item_count ?? 0),
				anchorId: f.anchor_id ?? null,
				backfillCursor: f.backfill_cursor ?? null,
				backfillComplete: Boolean(f.backfill_complete),
				lastSyncedAt: f.last_synced_at ?? null,
			});
		}

		const countRows = ctx.db
			.prepare('SELECT platform, COUNT(*) AS n FROM collection_items GROUP BY platform')
			.all();
		const countsByPlatform = new Map(countRows.map((r) => [r.platform, Number(r.n)]));

		const recentRows = ctx.db
			.prepare(
				'SELECT platform, COUNT(*) AS n FROM collection_items WHERE first_seen_at >= ? OR (collected_at IS NOT NULL AND collected_at >= ?) GROUP BY platform',
			)
			.all(cutoffIso, cutoffIso);
		const recentByPlatform = new Map(recentRows.map((r) => [r.platform, Number(r.n)]));

		const orderedPlatforms = COLLECTION_PLATFORMS.map((p) => p.platform);
		const seen = new Set(orderedPlatforms);
		for (const p of [
			...syncByPlatform.keys(),
			...foldersByPlatform.keys(),
			...countsByPlatform.keys(),
		]) {
			if (!seen.has(p)) {
				seen.add(p);
				orderedPlatforms.push(p);
			}
		}

		const allPlatforms = orderedPlatforms.map((platform) => {
			const state = formatSyncState(platform, syncByPlatform.get(platform), now.ms);
			return {
				platform: state.platform,
				label: state.label,
				status: state.status,
				reason: state.reason,
				message: state.message,
				lastSyncAt: state.lastSyncAt,
				lastSuccessAt: state.lastSuccessAt,
				cooldownUntil: state.cooldownUntil,
				inCooldown: state.inCooldown,
				circuitBroken: state.circuitBroken,
				totalItems: countsByPlatform.get(platform) ?? 0,
				recentCount: recentByPlatform.get(platform) ?? 0,
				folders: foldersByPlatform.get(platform) ?? [],
			};
		});

		const platforms = filterPlatform
			? allPlatforms.filter((p) => p.platform.toLowerCase() === filterPlatform)
			: allPlatforms;
		const totalItems = filterPlatform
			? platforms.reduce((sum, p) => sum + p.totalItems, 0)
			: Number(ctx.db.prepare('SELECT COUNT(*) AS n FROM collection_items').get()?.n ?? 0);
		const recentCount = filterPlatform
			? platforms.reduce((sum, p) => sum + p.recentCount, 0)
			: Number(
					ctx.db
						.prepare(
							'SELECT COUNT(*) AS n FROM collection_items WHERE first_seen_at >= ? OR (collected_at IS NOT NULL AND collected_at >= ?)',
						)
						.get(cutoffIso, cutoffIso)?.n ?? 0,
				);

		return {platforms, totalItems, recentCount};
	} finally {
		ctx.db.close();
	}
}

export async function queryCollectionItems(filters = {}, options = {}) {
	const now = nowTimestamp(options);
	const cutoffIso = new Date(now.ms - RECENT_WINDOW_MS).toISOString();
	const rawOffset = Number(filters.offset);
	const offset = Number.isFinite(rawOffset) && rawOffset > 0 ? Math.floor(rawOffset) : 0;
	const rawLimit = Number(filters.limit);
	const limit =
		Number.isFinite(rawLimit) && rawLimit > 0 ? Math.min(500, Math.floor(rawLimit)) : 50;

	const ctx = await openForRead(options);
	if (!ctx) return {total: 0, offset, limit, items: []};
	try {
		if (
			options.readOnly === true &&
			(!hasTable(ctx.db, 'collection_items') ||
				!hasTable(ctx.db, 'collection_folders') ||
				!hasTable(ctx.db, 'collection_folder_items'))
		) {
			return {total: 0, offset, limit, items: []};
		}

		const rawQuery = typeof filters.query === 'string' ? filters.query.trim().toLowerCase() : '';
		const platform =
			typeof filters.platform === 'string' && filters.platform.trim() && filters.platform !== 'all'
				? filters.platform.trim().toLowerCase()
				: null;
		const folderKey =
			typeof filters.folderKey === 'string' && filters.folderKey.trim()
				? filters.folderKey.trim()
				: null;
		const folder =
			typeof filters.folder === 'string' && filters.folder.trim() ? filters.folder.trim() : null;
		const kind =
			typeof filters.kind === 'string' && filters.kind.trim() && filters.kind !== 'all'
				? filters.kind.trim().toLowerCase()
				: null;
		const scope =
			typeof filters.scope === 'string' && filters.scope.trim() && filters.scope !== 'all'
				? filters.scope.trim().toLowerCase()
				: null;
		const archivedOnly =
			filters.archivedOnly === true || filters.archivedOnly === 'true' || scope === 'archived';
		const unarchivedOnly = scope === 'unarchived';
		const tag =
			typeof filters.tag === 'string' && filters.tag.trim()
				? filters.tag.trim().toLowerCase()
				: null;
		const sort =
			typeof filters.sort === 'string' && filters.sort.trim()
				? filters.sort.trim().toLowerCase()
				: 'newest';

		const where = [];
		const params = [];
		let joinFolder = '';
		let selectPosition = 'NULL AS folder_position';

		if (folderKey) {
			joinFolder =
				'JOIN collection_folder_items cfi_filter ON cfi_filter.item_key = ci.key AND cfi_filter.folder_key = ?';
			params.push(folderKey);
			selectPosition = 'cfi_filter.position AS folder_position';
		} else if (folder) {
			joinFolder = `JOIN collection_folder_items cfi_filter ON cfi_filter.item_key = ci.key
				JOIN collection_folders cf_filter ON cf_filter.key = cfi_filter.folder_key
					AND (cf_filter.key = ? OR cf_filter.folder_id = ? OR cf_filter.name = ?)`;
			params.push(folder, folder, folder);
			selectPosition = 'cfi_filter.position AS folder_position';
		}

		if (platform) {
			where.push('ci.platform = ?');
			params.push(platform);
		}
		if (kind) {
			if (kind === 'post') {
				where.push("ci.kind IN ('post', 'text')");
			} else {
				where.push('ci.kind = ?');
				params.push(kind);
			}
		}

		const hasWorks = hasTable(ctx.db, 'works');
		const sql = `SELECT DISTINCT ci.*, ${hasWorks ? 'w.record AS work_record' : 'NULL AS work_record'}, ${selectPosition}
			FROM collection_items ci
			${joinFolder}
			${hasWorks ? 'LEFT JOIN works w ON w.key = ci.key' : ''}
			${where.length ? 'WHERE ' + where.join(' AND ') : ''}
			ORDER BY COALESCE(ci.collected_at, ci.first_seen_at, ci.updated_at) DESC, ci.updated_at DESC, ci.rowid DESC`;

		const rows = ctx.db.prepare(sql).all(...params);

		// Deduplicate in case a folder name matched multiple folders for the same item.
		const deduped = [];
		const seenKeys = new Set();
		for (const row of rows) {
			if (seenKeys.has(row.key)) continue;
			seenKeys.add(row.key);
			if (scope === 'recent' && !isRecentRow(row, cutoffIso)) continue;
			const tags = parseJsonArray(row.user_tags);
			if (tag && !tags.some((t) => t.toLowerCase() === tag)) continue;
			if (rawQuery) {
				const haystack = [row.title, row.summary, row.author, row.user_notes, ...tags];
				if (
					!haystack.some((v) =>
						String(v ?? '')
							.toLowerCase()
							.includes(rawQuery),
					)
				)
					continue;
			}
			let hasArchivedWork = false;
			if (row.work_record) {
				try {
					const parsed = JSON.parse(row.work_record);
					hasArchivedWork = Boolean(parsed && !isEmptyPartialShell(parsed));
				} catch {}
			}
			if (archivedOnly && !hasArchivedWork) continue;
			if (unarchivedOnly && hasArchivedWork) continue;
			deduped.push(row);
		}

		if (sort === 'oldest') {
			deduped.reverse();
		} else if (sort === 'updated') {
			deduped.sort((a, b) => String(b.updated_at).localeCompare(String(a.updated_at)));
		} else if (sort === 'title') {
			deduped.sort((a, b) =>
				String(a.title || a.summary || a.item_id).localeCompare(
					String(b.title || b.summary || b.item_id),
					'zh-CN',
					{numeric: true, sensitivity: 'base'},
				),
			);
		} else if (sort === 'platform') {
			deduped.sort(
				(a, b) =>
					String(a.platform).localeCompare(String(b.platform)) ||
					String(a.title || '').localeCompare(String(b.title || ''), 'zh-CN', {
						numeric: true,
						sensitivity: 'base',
					}),
			);
		} else if (sort === 'position' && (folderKey || folder)) {
			deduped.sort((a, b) => Number(a.folder_position ?? 0) - Number(b.folder_position ?? 0));
		}

		const total = deduped.length;
		const slice = deduped.slice(offset, offset + limit);
		const foldersMap = loadItemFoldersMap(
			ctx.db,
			slice.map((r) => r.key),
		);
		const items = slice.map((r) => hydrateItem(ctx.root, r, foldersMap.get(r.key) ?? []));
		return {total, offset, limit, items};
	} finally {
		ctx.db.close();
	}
}

export async function getCollectionItem(key, options = {}) {
	if (typeof key !== 'string' || !key.trim()) return null;
	const ctx = await openForRead(options);
	if (!ctx) return null;
	try {
		if (
			options.readOnly === true &&
			(!hasTable(ctx.db, 'collection_items') ||
				!hasTable(ctx.db, 'collection_folders') ||
				!hasTable(ctx.db, 'collection_folder_items'))
		) {
			return null;
		}
		const hasWorks = hasTable(ctx.db, 'works');
		const row = ctx.db
			.prepare(
				`SELECT ci.*, ${hasWorks ? 'w.record AS work_record' : 'NULL AS work_record'}
				 FROM collection_items ci
				 ${hasWorks ? 'LEFT JOIN works w ON w.key = ci.key' : ''}
				 WHERE ci.key = ?`,
			)
			.get(key.trim());
		if (!row) return null;
		const foldersMap = loadItemFoldersMap(ctx.db, [row.key]);
		const transcriptRow = hasTable(ctx.db, 'item_transcripts')
			? ctx.db.prepare('SELECT * FROM item_transcripts WHERE item_key = ?').get(row.key)
			: null;
		return hydrateItem(ctx.root, row, foldersMap.get(row.key) ?? [], {
			detailed: true,
			transcript: formatTranscriptRow(transcriptRow),
		});
	} finally {
		ctx.db.close();
	}
}

export async function getCollectionItemTranscript(key, options = {}) {
	if (typeof key !== 'string' || !key.trim()) return null;
	const ctx = await openForRead(options);
	if (!ctx) return null;
	try {
		if (!hasTable(ctx.db, 'item_transcripts')) return null;
		const row = ctx.db.prepare('SELECT * FROM item_transcripts WHERE item_key = ?').get(key.trim());
		return formatTranscriptRow(row);
	} finally {
		ctx.db.close();
	}
}

export async function saveCollectionItemTranscript(key, payload = {}, options = {}) {
	if (typeof key !== 'string' || !key.trim()) {
		throw problem('invalid_options', 'Collection item key is required.');
	}
	if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
		throw problem('invalid_options', 'Transcript payload must be an object.');
	}
	if (payload.text === undefined && payload.segments === undefined) {
		throw problem('invalid_options', 'Transcript text or segments is required.');
	}
	if (payload.text !== undefined && typeof payload.text !== 'string') {
		throw problem('invalid_options', 'Transcript text must be a string.');
	}
	let segments = [];
	if (payload.segments !== undefined) {
		if (!Array.isArray(payload.segments)) {
			throw problem('invalid_options', 'Transcript segments must be an array.');
		}
		if (payload.segments.length > MAX_TRANSCRIPT_SEGMENTS) {
			throw problem(
				'invalid_options',
				`Transcript segments exceed maximum count of ${MAX_TRANSCRIPT_SEGMENTS}.`,
			);
		}
		segments = payload.segments.map(normalizeTranscriptSegment);
	}
	const text =
		payload.text !== undefined
			? payload.text
			: segments
					.map((s) => s.text.trim())
					.filter(Boolean)
					.join('\n');
	if (text.length > MAX_TRANSCRIPT_TEXT_LENGTH) {
		throw problem(
			'invalid_options',
			`Transcript text exceeds maximum length of ${MAX_TRANSCRIPT_TEXT_LENGTH} characters.`,
		);
	}
	if (payload.language !== undefined && typeof payload.language !== 'string') {
		throw problem('invalid_options', 'Transcript language must be a string.');
	}
	if (payload.method !== undefined && typeof payload.method !== 'string') {
		throw problem('invalid_options', 'Transcript method must be a string.');
	}
	if (payload.modelId !== undefined && typeof payload.modelId !== 'string') {
		throw problem('invalid_options', 'Transcript modelId must be a string.');
	}
	let durationSec = null;
	if (payload.durationSec !== undefined && payload.durationSec !== null) {
		const n = Number(payload.durationSec);
		if (!Number.isFinite(n) || n < 0) {
			throw problem('invalid_options', 'Transcript durationSec must be a non-negative number.');
		}
		durationSec = n;
	}

	const language = boundedText(payload.language ?? '', 64);
	const method = boundedText(payload.method ?? '', 128);
	const modelId = boundedText(payload.modelId ?? '', 256);
	const trimmedKey = key.trim();
	const now = nowTimestamp(options);
	const ctx = await openLibrary(options);
	try {
		transaction(ctx.db, () => {
			ctx.db
				.prepare(
					`INSERT INTO item_transcripts (
						item_key, text, segments_json, language, method, model_id, duration_sec, updated_at
					) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
					ON CONFLICT(item_key) DO UPDATE SET
						text = excluded.text,
						segments_json = excluded.segments_json,
						language = excluded.language,
						method = excluded.method,
						model_id = excluded.model_id,
						duration_sec = excluded.duration_sec,
						updated_at = excluded.updated_at`,
				)
				.run(
					trimmedKey,
					text,
					JSON.stringify(segments),
					language,
					method,
					modelId,
					durationSec,
					now.iso,
				);
		});
		const row = ctx.db.prepare('SELECT * FROM item_transcripts WHERE item_key = ?').get(trimmedKey);
		return formatTranscriptRow(row);
	} finally {
		ctx.db.close();
	}
}

export async function deleteCollectionItemTranscript(key, options = {}) {
	if (typeof key !== 'string' || !key.trim()) {
		throw problem('invalid_options', 'Collection item key is required.');
	}
	const trimmedKey = key.trim();
	const ctx = await openLibrary(options);
	try {
		const info = transaction(ctx.db, () =>
			ctx.db.prepare('DELETE FROM item_transcripts WHERE item_key = ?').run(trimmedKey),
		);
		return {
			key: trimmedKey,
			deleted: Number(info?.changes ?? 0) > 0,
		};
	} finally {
		ctx.db.close();
	}
}

function sanitizeExportWork(work, transcript = null) {
	const rawAttachments = Array.isArray(work.attachments) ? work.attachments : [];
	const attachments = rawAttachments.map((a) => ({
		kind: typeof a?.kind === 'string' ? a.kind : 'file',
		name: typeof a?.name === 'string' && a.name ? path.basename(a.name) : '',
		mimeType: typeof a?.mimeType === 'string' ? a.mimeType : null,
		alt: typeof a?.alt === 'string' ? a.alt : '',
		missing: Boolean(a?.missing),
	}));
	const folders = Array.isArray(work.folders)
		? work.folders
				.map((f) => ({
					platform: typeof f?.platform === 'string' ? f.platform : '',
					id: typeof f?.id === 'string' ? f.id : '',
					name: typeof f?.name === 'string' ? f.name : '',
					savedAt: typeof f?.savedAt === 'string' ? f.savedAt : null,
				}))
				.sort(
					(a, b) =>
						a.platform.localeCompare(b.platform) ||
						a.id.localeCompare(b.id) ||
						a.name.localeCompare(b.name),
				)
		: [];
	return {
		key: String(work.key ?? ''),
		platform: String(work.platform ?? ''),
		id: String(work.id ?? ''),
		kind: typeof work.kind === 'string' ? work.kind : 'post',
		title: typeof work.title === 'string' ? work.title : '',
		...(typeof work.customTitle === 'string' && work.customTitle
			? {customTitle: work.customTitle}
			: {}),
		author: typeof work.author === 'string' ? work.author : '',
		status: typeof work.status === 'string' ? work.status : 'complete',
		sourceUrl: sanitizeExportUrl(work.sourceUrl) ?? '',
		savedAt: typeof work.savedAt === 'string' ? work.savedAt : null,
		body: typeof work.body === 'string' ? work.body : '',
		bodyFormat: typeof work.bodyFormat === 'string' ? work.bodyFormat : 'plain',
		bodyComplete: Boolean(work.bodyComplete),
		notes: typeof work.notes === 'string' ? work.notes : '',
		summary: typeof work.summary === 'string' ? work.summary : '',
		translation: typeof work.translation === 'string' ? work.translation : '',
		coverage: typeof work.coverage === 'string' ? work.coverage : null,
		missing: Array.isArray(work.missing) ? work.missing.filter((m) => typeof m === 'string') : [],
		folders,
		topics: Array.isArray(work.topics) ? work.topics.filter((t) => typeof t === 'string') : [],
		attachments,
		filepath: '',
		savedDir: null,
		savedFiles: [],
		transcript,
	};
}

export async function exportCollectionsSnapshot(options = {}) {
	const now = nowTimestamp(options);
	const filterPlatform =
		typeof options.platform === 'string' &&
		options.platform.trim() &&
		options.platform.trim().toLowerCase() !== 'all'
			? options.platform.trim().toLowerCase()
			: null;
	const includeWorks = options.includeWorks === true;
	const includeTranscripts = options.includeTranscripts !== false;
	const rawLimit = options.limit;
	let limit = null;
	if (rawLimit !== undefined && rawLimit !== null) {
		const n = Number(rawLimit);
		if (!Number.isSafeInteger(n) || n < 1) {
			throw problem('invalid_options', 'Export limit must be a positive integer.');
		}
		limit = n;
	}

	const readOpts = {...options, readOnly: options.readOnly ?? true};
	const listing = await listCollectionFolders({
		...readOpts,
		...(filterPlatform ? {platform: filterPlatform} : {}),
		now: now.ms,
	});
	const platforms = (listing.platforms ?? [])
		.map((p) => ({
			platform: p.platform,
			label: p.label,
			status: p.status,
			reason: p.reason ?? null,
			message: scrubExportString(p.message ?? ''),
			lastSyncAt: p.lastSyncAt ?? null,
			lastSuccessAt: p.lastSuccessAt ?? null,
			cooldownUntil: p.cooldownUntil ?? null,
			inCooldown: Boolean(p.inCooldown),
			circuitBroken: Boolean(p.circuitBroken),
			totalItems: Number(p.totalItems ?? 0),
			recentCount: Number(p.recentCount ?? 0),
			folders: (p.folders ?? [])
				.map((f) => ({
					key: f.key,
					platform: f.platform,
					folderId: f.folderId,
					name: f.name,
					url: sanitizeFolderUrl(f.url, f.platform),
					total: f.total ?? null,
					itemCount: Number(f.itemCount ?? 0),
					anchorId: f.anchorId ?? null,
					backfillCursor: f.backfillCursor ?? null,
					backfillComplete: Boolean(f.backfillComplete),
					lastSyncedAt: f.lastSyncedAt ?? null,
				}))
				.sort((a, b) => String(a.key).localeCompare(String(b.key))),
		}))
		.sort((a, b) => String(a.platform).localeCompare(String(b.platform)));

	const ctx = await openForRead(readOpts);
	if (!ctx) {
		return {
			schemaVersion: 1,
			exportedAt: now.iso,
			source: 'fetchy',
			platforms,
			items: [],
			works: [],
		};
	}

	try {
		const hasWorks = hasTable(ctx.db, 'works');
		const hasCollectionItems = hasTable(ctx.db, 'collection_items');
		const hasFolders =
			hasTable(ctx.db, 'collection_folders') && hasTable(ctx.db, 'collection_folder_items');

		let items = [];
		if (hasCollectionItems) {
			const where = filterPlatform ? 'WHERE ci.platform = ?' : '';
			const params = filterPlatform ? [filterPlatform] : [];
			const sql = `SELECT ci.*, ${hasWorks ? 'w.record AS work_record' : 'NULL AS work_record'}
				FROM collection_items ci
				${hasWorks ? 'LEFT JOIN works w ON w.key = ci.key' : ''}
				${where}
				ORDER BY ci.updated_at DESC, ci.key ASC`;
			const rows = ctx.db.prepare(sql).all(...params);
			const sliced = limit !== null ? rows.slice(0, limit) : rows;
			const keys = sliced.map((r) => r.key);
			const foldersMap = hasFolders ? loadItemFoldersMap(ctx.db, keys) : new Map();
			const transcriptsMap = includeTranscripts ? loadTranscriptsMap(ctx.db, keys) : new Map();

			items = sliced.map((row) => {
				let work = null;
				if (row.work_record) {
					try {
						const parsed = JSON.parse(row.work_record);
						if (parsed && !isEmptyPartialShell(parsed)) work = parsed;
					} catch {}
				}
				const folders = (foldersMap.get(row.key) ?? [])
					.map((f) => ({key: f.key, name: f.name}))
					.sort((a, b) => String(a.key).localeCompare(String(b.key)));
				const transcript = includeTranscripts ? (transcriptsMap.get(row.key) ?? null) : null;
				const archivedBody = typeof work?.body === 'string' && work.body ? work.body : null;
				const transcriptText = transcript?.text?.trim() ? transcript.text : null;
				const archivedText = (includeTranscripts ? transcriptText : null) ?? archivedBody ?? null;
				const cleanCoverUrl = sanitizeExportUrl(row.cover_url, {httpsOnly: true});
				const cleanSourceUrl =
					sanitizeExportUrl(row.source_url) ?? defaultSourceUrl(row.platform, row.item_id);
				const cleanRawMeta =
					stripLocalPathsFromMeta(sanitizeRawMeta(parseJsonObject(row.raw_meta))) ?? {};
				const kind = row.kind || 'post';

				return {
					key: row.key,
					platform: row.platform,
					itemId: row.item_id,
					kind,
					title: row.title ?? '',
					author: row.author ?? '',
					summary: row.summary ?? '',
					coverUrl: cleanCoverUrl,
					coverPath: null,
					sourceUrl: cleanSourceUrl,
					collectedAt: row.collected_at ?? null,
					firstSeenAt: row.first_seen_at,
					updatedAt: row.updated_at,
					userNotes: row.user_notes ?? '',
					userTags: parseJsonArray(row.user_tags),
					isTextOnly: !cleanCoverUrl && (kind === 'text' || kind === 'post'),
					folders,
					archived: Boolean(work),
					archivedFilepath: null,
					archivedPrimaryFile: null,
					archivedSavedDir: null,
					archivedFiles: [],
					archivedAttachments: [],
					archivedBody,
					archivedText,
					archivedTitle: work ? displayTitle(work) : null,
					archivedAuthor: typeof work?.author === 'string' ? work.author : null,
					rawMeta: cleanRawMeta,
					transcript,
				};
			});
		}

		let works = [];
		if (includeWorks && hasWorks) {
			const workRows = ctx.db.prepare('SELECT key, record FROM works').all();
			const parsedWorks = [];
			for (const row of workRows) {
				let work;
				try {
					work = JSON.parse(row.record);
				} catch {
					continue;
				}
				if (!work || isEmptyPartialShell(work)) continue;
				if (filterPlatform && String(work.platform ?? '').toLowerCase() !== filterPlatform)
					continue;
				parsedWorks.push(work);
			}
			parsedWorks.sort(
				(a, b) =>
					String(b.savedAt ?? '').localeCompare(String(a.savedAt ?? '')) ||
					String(a.key ?? '').localeCompare(String(b.key ?? '')),
			);
			const slicedWorks = limit !== null ? parsedWorks.slice(0, limit) : parsedWorks;
			const workTranscripts = includeTranscripts
				? loadTranscriptsMap(
						ctx.db,
						slicedWorks.map((w) => String(w.key ?? '')),
					)
				: new Map();
			works = slicedWorks.map((w) =>
				sanitizeExportWork(w, includeTranscripts ? (workTranscripts.get(w.key) ?? null) : null),
			);
		}

		return {
			schemaVersion: 1,
			exportedAt: now.iso,
			source: 'fetchy',
			platforms,
			items,
			works,
		};
	} finally {
		ctx.db.close();
	}
}

export async function updateCollectionItemNotes(key, patch = {}, options = {}) {
	if (typeof key !== 'string' || !key.trim()) {
		throw problem('invalid_options', 'Collection item key is required.');
	}
	const {userNotes, userTags} = patch ?? {};
	if (userNotes !== undefined && typeof userNotes !== 'string') {
		throw problem('invalid_options', 'userNotes must be a string.');
	}
	if (userNotes !== undefined && userNotes.length > 65536) {
		throw problem('invalid_options', 'userNotes exceeds maximum length of 65536 characters.');
	}
	let cleanedTags;
	if (userTags !== undefined) {
		if (!Array.isArray(userTags) || userTags.some((t) => typeof t !== 'string')) {
			throw problem('invalid_options', 'userTags must be an array of strings.');
		}
		const seen = new Set();
		cleanedTags = [];
		for (const rawTag of userTags) {
			const trimmed = rawTag.trim().slice(0, 128);
			if (!trimmed) continue;
			const lower = trimmed.toLowerCase();
			if (seen.has(lower)) continue;
			seen.add(lower);
			cleanedTags.push(trimmed);
			if (cleanedTags.length >= 100) break;
		}
	}

	const now = nowTimestamp(options);
	const trimmedKey = key.trim();
	const ctx = await openLibrary(options);
	try {
		const existing = ctx.db
			.prepare('SELECT key FROM collection_items WHERE key = ?')
			.get(trimmedKey);
		if (!existing) throw problem('not_found', 'Collection item not found.');
		transaction(ctx.db, () => {
			if (userNotes !== undefined && cleanedTags !== undefined) {
				ctx.db
					.prepare(
						'UPDATE collection_items SET user_notes = ?, user_tags = ?, updated_at = ? WHERE key = ?',
					)
					.run(userNotes, JSON.stringify(cleanedTags), now.iso, trimmedKey);
			} else if (userNotes !== undefined) {
				ctx.db
					.prepare('UPDATE collection_items SET user_notes = ?, updated_at = ? WHERE key = ?')
					.run(userNotes, now.iso, trimmedKey);
			} else if (cleanedTags !== undefined) {
				ctx.db
					.prepare('UPDATE collection_items SET user_tags = ?, updated_at = ? WHERE key = ?')
					.run(JSON.stringify(cleanedTags), now.iso, trimmedKey);
			}
		});
		const row = ctx.db
			.prepare(
				`SELECT ci.*, w.record AS work_record
				 FROM collection_items ci
				 LEFT JOIN works w ON w.key = ci.key
				 WHERE ci.key = ?`,
			)
			.get(trimmedKey);
		const foldersMap = loadItemFoldersMap(ctx.db, [row.key]);
		const transcriptRow = hasTable(ctx.db, 'item_transcripts')
			? ctx.db.prepare('SELECT * FROM item_transcripts WHERE item_key = ?').get(row.key)
			: null;
		return hydrateItem(ctx.root, row, foldersMap.get(row.key) ?? [], {
			detailed: true,
			transcript: formatTranscriptRow(transcriptRow),
		});
	} finally {
		ctx.db.close();
	}
}

export async function recordSyncFailure(platformInput, failure = {}, options = {}) {
	const platform = validatePlatform(platformInput);
	const now = nowTimestamp(options);
	const ctx = await openLibrary(options);
	try {
		return transaction(ctx.db, () => writeSyncFailure(ctx.db, platform, failure, now));
	} finally {
		ctx.db.close();
	}
}

export async function clearSyncCircuitBreaker(platformInput, options = {}) {
	const platform = validatePlatform(platformInput);
	const now = nowTimestamp(options);
	const ctx = await openLibrary(options);
	try {
		transaction(ctx.db, () => {
			ctx.db
				.prepare(
					`INSERT INTO collection_sync_state (
						platform, status, reason, message, last_sync_at, last_success_at,
						cooldown_until, last_added, last_pages, circuit_broken, updated_at
					) VALUES (?, 'idle', NULL, '', NULL, NULL, NULL, 0, 0, 0, ?)
					ON CONFLICT(platform) DO UPDATE SET
						status = 'idle',
						reason = NULL,
						message = '',
						cooldown_until = NULL,
						circuit_broken = 0,
						updated_at = excluded.updated_at`,
				)
				.run(platform, now.iso);
		});
		const row = ctx.db
			.prepare('SELECT * FROM collection_sync_state WHERE platform = ?')
			.get(platform);
		return formatSyncState(platform, row, now.ms);
	} finally {
		ctx.db.close();
	}
}

export async function getSyncStatus(options = {}) {
	const now = nowTimestamp(options);
	const buildEmpty = () => {
		const platforms = COLLECTION_PLATFORMS.map((p) => formatSyncState(p.platform, null, now.ms));
		const byPlatform = Object.fromEntries(platforms.map((s) => [s.platform, s]));
		return {platforms, byPlatform};
	};
	const ctx = await openForRead(options);
	if (!ctx) return buildEmpty();
	try {
		if (options.readOnly === true && !hasTable(ctx.db, 'collection_sync_state')) {
			return buildEmpty();
		}
		const rows = ctx.db.prepare('SELECT * FROM collection_sync_state').all();
		const byPlatformRow = new Map(rows.map((r) => [r.platform, r]));
		const ordered = COLLECTION_PLATFORMS.map((p) => p.platform);
		const seen = new Set(ordered);
		for (const p of byPlatformRow.keys()) {
			if (!seen.has(p)) {
				seen.add(p);
				ordered.push(p);
			}
		}
		const platforms = ordered.map((p) => formatSyncState(p, byPlatformRow.get(p), now.ms));
		const byPlatform = Object.fromEntries(platforms.map((s) => [s.platform, s]));
		return {platforms, byPlatform};
	} finally {
		ctx.db.close();
	}
}

function normalizeCollectionItem(platform, raw) {
	if (!raw || typeof raw !== 'object') return null;
	const itemIdRaw = raw.itemId ?? raw.id;
	if (typeof itemIdRaw !== 'string' || !itemIdRaw.trim()) return null;
	const itemId = itemIdRaw.trim();
	const key = keyFor(platform, itemId);
	const rawKind = typeof raw.kind === 'string' ? raw.kind.trim().toLowerCase() : '';
	const kind = VALID_KINDS.has(rawKind)
		? rawKind
		: platform === 'bilibili' || platform === 'youtube'
			? 'video'
			: 'post';
	const coverUrl = sanitizeCoverUrl(raw.coverUrl ?? raw.cover ?? null);
	const sourceUrl = sanitizeSourceUrl(raw.sourceUrl ?? raw.url ?? '', platform, itemId);
	return {
		key,
		platform,
		itemId,
		kind,
		title: boundedText(raw.title ?? '', 1024),
		author: boundedText(raw.author ?? '', 512),
		summary: boundedText(raw.summary ?? raw.desc ?? '', 4096),
		coverUrl,
		sourceUrl,
		collectedAt: parseIsoDate(raw.collectedAt ?? raw.savedAt ?? null),
		rawMeta: sanitizeRawMeta(raw.rawMeta),
	};
}

export async function ingestCollectionPage(payload, options = {}) {
	if (!payload || typeof payload !== 'object') {
		throw problem('invalid_options', 'Collection page payload is required.');
	}
	const platform = validatePlatform(payload.platform);
	const rawFolder = payload.folder;
	if (
		!rawFolder ||
		typeof rawFolder !== 'object' ||
		typeof rawFolder.id !== 'string' ||
		!rawFolder.id.trim()
	) {
		throw problem('invalid_folder', 'Collection folder must supply a non-empty string id.');
	}
	if (!Array.isArray(payload.items)) {
		throw problem('invalid_options', 'Collection page items must be an array.');
	}

	const folderId = rawFolder.id.trim().slice(0, 256);
	const folderKey = `${platform}:${folderId}`;
	const folderName = boundedText(rawFolder.name || folderId, 512) || folderId;
	const folderUrl = sanitizeFolderUrl(rawFolder.url, platform);
	const declaredTotal = finiteNonNegInt(rawFolder.total);
	const mode = payload.mode === 'backfill' ? 'backfill' : 'incremental';
	const pageIndex = finiteNonNegInt(payload.pageIndex) ?? 0;
	const defaultMaxPages =
		mode === 'backfill' ? DEFAULT_MAX_BACKFILL_PAGES : DEFAULT_MAX_INCREMENTAL_PAGES;
	const rawMaxPages =
		Number.isSafeInteger(payload.maxPages) && payload.maxPages > 0
			? payload.maxPages
			: defaultMaxPages;
	const maxPages = Math.min(MAX_ALLOWED_PAGES, rawMaxPages);
	const hasNextCursor =
		payload.nextCursor !== null &&
		payload.nextCursor !== undefined &&
		String(payload.nextCursor).trim() !== '';
	const explicitNextCursor = hasNextCursor ? String(payload.nextCursor).trim() : null;
	const nextCursor =
		explicitNextCursor ??
		(payload.hasMore === true && payload.items.length > 0 ? `dom:page-${pageIndex + 1}` : null);
	const resumeCursor =
		typeof payload.resumeCursor === 'string' && payload.resumeCursor.trim()
			? payload.resumeCursor.trim()
			: null;
	const force = payload.force === true || options.force === true;

	const now = nowTimestamp(options);
	const syncStartedAt =
		parseIsoDate(payload.syncStartedAt ?? options.syncStartedAt ?? null) ?? now.iso;
	const ctx = await openLibrary(options);
	try {
		return transaction(ctx.db, () => {
			const existingFolder = ctx.db
				.prepare('SELECT * FROM collection_folders WHERE key = ?')
				.get(folderKey);
			const existingMemberCount = Number(
				ctx.db
					.prepare('SELECT COUNT(*) AS n FROM collection_folder_items WHERE folder_key = ?')
					.get(folderKey)?.n ?? 0,
			);
			const previousItemCount = Math.max(
				Number(existingFolder?.item_count ?? 0),
				existingMemberCount,
			);
			const expectedTotal = declaredTotal ?? finiteNonNegInt(existingFolder?.total) ?? 0;
			const hasCursor =
				payload.cursor !== null &&
				payload.cursor !== undefined &&
				String(payload.cursor).trim() !== '';
			const expectedMoreOnNonZeroPage =
				pageIndex > 0 &&
				(payload.hasMore === true ||
					payload.expectMore === true ||
					hasCursor ||
					(expectedTotal > 0 && existingMemberCount < expectedTotal));

			if (
				payload.items.length === 0 &&
				((pageIndex === 0 && (previousItemCount > 0 || expectedTotal > 0)) ||
					expectedMoreOnNonZeroPage)
			) {
				const failureState = writeSyncFailure(
					ctx.db,
					platform,
					{
						reason: 'empty_anomaly',
						message: `Unexpected empty collection page for ${folderKey} (page ${pageIndex}, expected ${Math.max(previousItemCount, expectedTotal)} items).`,
						cooldownMs: options.cooldownMs,
					},
					now,
				);
				return {
					ok: false,
					anomaly: 'empty_anomaly',
					circuitBroken: true,
					platform,
					folderKey,
					mode,
					pageIndex,
					maxPages,
					added: 0,
					updated: 0,
					skipped: 0,
					hitAnchor: false,
					reachedPageCap: false,
					shouldContinue: false,
					nextCursor: null,
					cooldownUntil: failureState.cooldownUntil,
					message: failureState.message,
				};
			}

			const normalizedItems = [];
			let skipped = 0;
			for (const raw of payload.items) {
				try {
					const norm = normalizeCollectionItem(platform, raw);
					if (!norm) {
						skipped++;
						continue;
					}
					normalizedItems.push(norm);
				} catch {
					skipped++;
				}
			}

			if (payload.items.length > 0 && normalizedItems.length === 0) {
				const failureState = writeSyncFailure(
					ctx.db,
					platform,
					{
						reason: 'empty_anomaly',
						message: `All ${payload.items.length} collection items failed validation for ${folderKey}.`,
						cooldownMs: options.cooldownMs,
					},
					now,
				);
				return {
					ok: false,
					anomaly: 'empty_anomaly',
					circuitBroken: true,
					platform,
					folderKey,
					mode,
					pageIndex,
					maxPages,
					added: 0,
					updated: 0,
					skipped,
					hitAnchor: false,
					reachedPageCap: false,
					shouldContinue: false,
					nextCursor: null,
					cooldownUntil: failureState.cooldownUntil,
					message: failureState.message,
				};
			}

			const existingMemberStmt = ctx.db.prepare(
				'SELECT 1 FROM collection_folder_items WHERE folder_key = ? AND item_key = ?',
			);
			const existingAnchor = existingFolder?.anchor_id ?? null;
			let hitAnchor = false;
			if (mode === 'incremental') {
				for (const item of normalizedItems) {
					if (
						(existingAnchor && (item.itemId === existingAnchor || item.key === existingAnchor)) ||
						existingMemberStmt.get(folderKey, item.key)
					) {
						hitAnchor = true;
						break;
					}
				}
			}

			const upsertItemStmt = ctx.db.prepare(
				`INSERT INTO collection_items (
					key, platform, item_id, kind, title, author, summary,
					cover_url, cover_path, source_url, collected_at,
					first_seen_at, updated_at, user_notes, user_tags, raw_meta
				) VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?, ?, '', '[]', ?)
				ON CONFLICT(key) DO UPDATE SET
					kind = excluded.kind,
					title = CASE WHEN excluded.title <> '' THEN excluded.title ELSE collection_items.title END,
					author = CASE WHEN excluded.author <> '' THEN excluded.author ELSE collection_items.author END,
					summary = CASE WHEN excluded.summary <> '' THEN excluded.summary ELSE collection_items.summary END,
					cover_url = COALESCE(excluded.cover_url, collection_items.cover_url),
					source_url = excluded.source_url,
					collected_at = COALESCE(excluded.collected_at, collection_items.collected_at),
					updated_at = excluded.updated_at,
					raw_meta = CASE WHEN excluded.raw_meta <> '{}' THEN excluded.raw_meta ELSE collection_items.raw_meta END`,
			);
			const upsertMemberStmt = ctx.db.prepare(
				`INSERT INTO collection_folder_items (folder_key, item_key, position, collected_at)
				 VALUES (?, ?, ?, ?)
				 ON CONFLICT(folder_key, item_key) DO UPDATE SET
					position = excluded.position,
					collected_at = COALESCE(excluded.collected_at, collection_folder_items.collected_at)`,
			);

			const maxPosRow = ctx.db
				.prepare('SELECT MAX(position) AS maxPos FROM collection_folder_items WHERE folder_key = ?')
				.get(folderKey);
			const basePosition =
				mode === 'backfill' ? Number(maxPosRow?.maxPos ?? -1) + 1 : pageIndex * 100;

			let added = 0;
			let updated = 0;
			for (const [idx, item] of normalizedItems.entries()) {
				const alreadyInFolder = Boolean(existingMemberStmt.get(folderKey, item.key));
				upsertItemStmt.run(
					item.key,
					item.platform,
					item.itemId,
					item.kind,
					item.title,
					item.author,
					item.summary,
					item.coverUrl,
					item.sourceUrl,
					item.collectedAt,
					now.iso,
					now.iso,
					JSON.stringify(item.rawMeta),
				);
				upsertMemberStmt.run(folderKey, item.key, basePosition + idx, item.collectedAt);
				if (alreadyInFolder) updated++;
				else added++;
			}

			let anchorId = existingAnchor;
			if (pageIndex === 0 && normalizedItems.length > 0) {
				if (mode === 'incremental' || !anchorId) {
					anchorId = normalizedItems[0].itemId;
				}
			}

			const reachedPageCap = pageIndex + 1 >= maxPages;
			const shouldContinue =
				!(mode === 'incremental' && hitAnchor) &&
				!reachedPageCap &&
				Boolean(nextCursor) &&
				normalizedItems.length > 0;

			let backfillCursor = existingFolder?.backfill_cursor ?? null;
			let backfillComplete = existingFolder?.backfill_complete ? 1 : 0;

			const isBackfillFastForward =
				mode === 'backfill' &&
				Boolean(resumeCursor) &&
				added === 0 &&
				updated > 0 &&
				Boolean(nextCursor) &&
				existingFolder?.backfill_cursor === resumeCursor &&
				nextCursor !== resumeCursor;

			if (!nextCursor) {
				if (mode === 'backfill' || !hitAnchor) {
					backfillCursor = null;
					backfillComplete = 1;
				}
			} else if (mode === 'backfill') {
				if (!isBackfillFastForward) {
					backfillCursor = nextCursor;
					backfillComplete = 0;
				}
			} else if (!hitAnchor) {
				backfillCursor = nextCursor;
				backfillComplete = 0;
			}

			const itemCount = Number(
				ctx.db
					.prepare('SELECT COUNT(*) AS n FROM collection_folder_items WHERE folder_key = ?')
					.get(folderKey)?.n ?? 0,
			);
			const effectiveTotal = declaredTotal ?? existingFolder?.total ?? null;

			ctx.db
				.prepare(
					`INSERT INTO collection_folders (
						key, platform, folder_id, name, url, total, item_count,
						anchor_id, backfill_cursor, backfill_complete, last_synced_at, updated_at
					) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
					ON CONFLICT(key) DO UPDATE SET
						name = excluded.name,
						url = COALESCE(excluded.url, collection_folders.url),
						total = COALESCE(excluded.total, collection_folders.total),
						item_count = excluded.item_count,
						anchor_id = COALESCE(excluded.anchor_id, collection_folders.anchor_id),
						backfill_cursor = excluded.backfill_cursor,
						backfill_complete = excluded.backfill_complete,
						last_synced_at = excluded.last_synced_at,
						updated_at = excluded.updated_at`,
				)
				.run(
					folderKey,
					platform,
					folderId,
					folderName,
					folderUrl,
					effectiveTotal,
					itemCount,
					anchorId,
					backfillCursor,
					backfillComplete,
					now.iso,
					now.iso,
				);

			const syncOutcome = writeSyncSuccess(
				ctx.db,
				platform,
				{
					added,
					pages: pageIndex + 1,
					cooldownMs: options.cooldownMs,
					syncStartedAt,
					force,
				},
				now,
			);

			if (syncOutcome.circuitBroken) {
				return {
					ok: false,
					anomaly: syncOutcome.reason || 'circuit_broken',
					reason: syncOutcome.reason || 'circuit_broken',
					status: syncOutcome.status || 'cooldown',
					message: syncOutcome.message || 'Sync circuit breaker is active.',
					circuitBroken: true,
					platform,
					folderKey,
					mode,
					pageIndex,
					maxPages,
					added,
					updated,
					skipped,
					itemCount,
					hitAnchor,
					reachedPageCap,
					shouldContinue: false,
					nextCursor,
					backfillCursor,
					backfillComplete: Boolean(backfillComplete),
					anchorId,
					cooldownUntil: syncOutcome.cooldownUntil,
				};
			}

			return {
				ok: true,
				anomaly: null,
				circuitBroken: false,
				platform,
				folderKey,
				mode,
				pageIndex,
				maxPages,
				added,
				updated,
				skipped,
				itemCount,
				hitAnchor,
				reachedPageCap,
				shouldContinue,
				nextCursor,
				backfillCursor,
				backfillComplete: Boolean(backfillComplete),
				anchorId,
				cooldownUntil: syncOutcome.cooldownUntil,
			};
		});
	} finally {
		ctx.db.close();
	}
}

function classifyBilibiliError(error) {
	const code = typeof error?.code === 'string' ? error.code : '';
	const httpStatus = Number(error?.httpStatus ?? error?.status ?? 0);
	const apiCode = Number(error?.apiCode ?? NaN);
	const msg = String(error?.message ?? '');

	if (
		httpStatus === 429 ||
		code === 'rate_limited' ||
		/\b429\b|rate.?limit|too many requests|频繁/i.test(msg)
	) {
		return 'rate_limited';
	}
	if (
		apiCode === -101 ||
		httpStatus === 401 ||
		code === 'login_expired' ||
		code === 'auth_required' ||
		/-101|sign in|login|未登录|过期/i.test(msg)
	) {
		return 'login_expired';
	}
	if (
		apiCode === -352 ||
		code === 'verification_required' ||
		/-352|captcha|verify|风控/i.test(msg)
	) {
		return 'verification_required';
	}
	if (
		httpStatus === 403 ||
		apiCode === -403 ||
		code === 'forbidden' ||
		code === 'access_restricted' ||
		/\b403\b|-403|forbidden|access_restricted/i.test(msg)
	) {
		return 'forbidden';
	}
	if (code === 'empty_anomaly') return 'empty_anomaly';
	return code && !code.startsWith('ERR_') ? code : 'rate_limited';
}

export async function syncBilibiliCollections(options = {}) {
	const startedAt = nowTimestamp(options);
	const force = options.force === true;
	const mode = options.mode === 'backfill' ? 'backfill' : 'incremental';
	const targetFolderId =
		typeof options.folderId === 'string' && options.folderId.trim()
			? options.folderId.trim()
			: null;
	const rawMaxPages =
		Number.isSafeInteger(options.maxPages) && options.maxPages > 0
			? options.maxPages
			: mode === 'backfill'
				? DEFAULT_MAX_BACKFILL_PAGES
				: DEFAULT_MAX_INCREMENTAL_PAGES;
	const maxPages = Math.min(MAX_ALLOWED_PAGES, rawMaxPages);
	const rawMaxTotalPages =
		Number.isSafeInteger(options.maxTotalPages) && options.maxTotalPages > 0
			? options.maxTotalPages
			: DEFAULT_MAX_TOTAL_PAGES;
	const maxTotalPages = Math.min(MAX_ALLOWED_PAGES, rawMaxTotalPages);
	const discoverFolders = options.discoverFolders ?? discoverBilibiliFolders;
	const readPage = options.readPage ?? readBilibiliPage;
	const delayFn =
		options.delayFn ?? ((ms, signal) => delay(ms, undefined, signal ? {signal} : undefined));
	const randomFn = typeof options.randomFn === 'function' ? options.randomFn : Math.random;

	const statusSnapshot = await getSyncStatus(options);
	const currentState = statusSnapshot.byPlatform.bilibili;
	if (!force && (currentState.circuitBroken || currentState.inCooldown)) {
		return {
			ok: false,
			skipped: true,
			platform: 'bilibili',
			mode,
			reason: currentState.circuitBroken ? currentState.reason || 'circuit_broken' : 'cooldown',
			status: currentState.status,
			circuitBroken: currentState.circuitBroken,
			inCooldown: currentState.inCooldown,
			cooldownUntil: currentState.cooldownUntil,
			pagesRead: 0,
			added: 0,
			updated: 0,
			folders: [],
		};
	}

	const apiOptions = {
		...(options.cookiesFile ? {cookiesFile: options.cookiesFile} : {}),
		...(options.fetchImpl ? {fetchImpl: options.fetchImpl} : {}),
		...(options.signal ? {signal: options.signal} : {}),
	};

	const loadFolderRows = async () => {
		const ctx = await openLibrary(options);
		try {
			const rows = ctx.db
				.prepare('SELECT * FROM collection_folders WHERE platform = ?')
				.all('bilibili');
			return new Map(rows.map((r) => [r.folder_id, r]));
		} finally {
			ctx.db.close();
		}
	};

	const existingFolders = await loadFolderRows();
	let targetFolders = [];
	let requestsMade = 0;

	if (mode === 'backfill' && targetFolderId) {
		const row = existingFolders.get(targetFolderId);
		if (!row || row.backfill_complete || !row.backfill_cursor) {
			return {
				ok: true,
				skipped: false,
				platform: 'bilibili',
				mode,
				circuitBroken: false,
				pagesRead: 0,
				added: 0,
				updated: 0,
				folders: [],
			};
		}
		targetFolders = [{id: targetFolderId, name: row.name, total: row.total}];
	} else {
		let discovered;
		try {
			discovered = await discoverFolders(apiOptions);
			requestsMade++;
		} catch (error) {
			if (options.signal?.aborted) throw error;
			const reason = classifyBilibiliError(error);
			const failure = await recordSyncFailure(
				'bilibili',
				{
					reason,
					message: error?.message || 'Bilibili folder discovery failed.',
					cooldownMs: options.cooldownMs,
				},
				options,
			);
			return {
				ok: false,
				skipped: false,
				platform: 'bilibili',
				mode,
				circuitBroken: true,
				reason: failure.reason,
				status: failure.status,
				message: failure.message,
				cooldownUntil: failure.cooldownUntil,
				pagesRead: 0,
				added: 0,
				updated: 0,
				folders: [],
			};
		}
		const discoveredFolders = Array.isArray(discovered?.folders) ? discovered.folders : [];
		if (discoveredFolders.length === 0 && existingFolders.size > 0) {
			const failure = await recordSyncFailure(
				'bilibili',
				{
					reason: 'empty_anomaly',
					message: `Unexpected empty Bilibili folder discovery (previously synced ${existingFolders.size} folders).`,
					cooldownMs: options.cooldownMs,
				},
				options,
			);
			return {
				ok: false,
				skipped: false,
				platform: 'bilibili',
				mode,
				circuitBroken: true,
				anomaly: 'empty_anomaly',
				reason: failure.reason,
				status: failure.status,
				message: failure.message,
				cooldownUntil: failure.cooldownUntil,
				pagesRead: 0,
				added: 0,
				updated: 0,
				folders: [],
			};
		}
		targetFolders = discoveredFolders;
		if (discoveredFolders.length > 0) {
			const regCtx = await openLibrary(options);
			try {
				transaction(regCtx.db, () => {
					const regStmt = regCtx.db.prepare(
						`INSERT INTO collection_folders (
							key, platform, folder_id, name, url, total, item_count,
							anchor_id, backfill_cursor, backfill_complete, last_synced_at, updated_at
						) VALUES (?, 'bilibili', ?, ?, ?, ?, 0, NULL, '1', 0, NULL, ?)
						ON CONFLICT(key) DO UPDATE SET
							name = CASE WHEN excluded.name <> '' THEN excluded.name ELSE collection_folders.name END,
							url = COALESCE(excluded.url, collection_folders.url),
							total = COALESCE(excluded.total, collection_folders.total),
							updated_at = excluded.updated_at`,
					);
					for (const df of discoveredFolders) {
						const dfid = String(df.id);
						regStmt.run(
							`bilibili:${dfid}`,
							dfid,
							String(df.name || dfid),
							`https://www.bilibili.com/list/ml${dfid}`,
							Number.isSafeInteger(df.total) ? df.total : null,
							startedAt.iso,
						);
					}
				});
			} finally {
				regCtx.db.close();
			}
		}
		if (targetFolderId) {
			targetFolders = targetFolders.filter((f) => String(f.id) === targetFolderId);
		}
	}

	let totalPagesRead = 0;
	let totalAdded = 0;
	let totalUpdated = 0;
	const folderStates = [];

	for (const folder of targetFolders) {
		const fid = String(folder.id);
		const existingRow = existingFolders.get(fid);
		let startPage = 1;
		if (mode === 'backfill') {
			if (!existingRow || existingRow.backfill_complete || !existingRow.backfill_cursor) continue;
			const parsed = Number(existingRow.backfill_cursor);
			if (!Number.isSafeInteger(parsed) || parsed < 1) continue;
			startPage = parsed;
		}
		folderStates.push({
			folder,
			fid,
			startPage,
			pagesRead: 0,
			added: 0,
			updated: 0,
			hitAnchor: false,
			backfillCursor: existingRow?.backfill_cursor ?? null,
			backfillComplete: Boolean(existingRow?.backfill_complete),
			done: false,
		});
	}

	const buildFolderResults = () =>
		folderStates
			.filter((st) => st.pagesRead > 0)
			.map((st) => ({
				folderId: st.fid,
				folderKey: `bilibili:${st.fid}`,
				name: st.folder.name || st.fid,
				pagesRead: st.pagesRead,
				added: st.added,
				updated: st.updated,
				hitAnchor: st.hitAnchor,
				backfillCursor: st.backfillCursor,
				backfillComplete: st.backfillComplete,
			}));

	// Breadth-first (round-robin) across folders so every folder gets its first page immediately
	// before deeper pages consume the total per-run budget.
	for (let pageIndex = 0; pageIndex < maxPages && totalPagesRead < maxTotalPages; pageIndex++) {
		let progressed = false;
		for (const st of folderStates) {
			if (st.done || totalPagesRead >= maxTotalPages) continue;
			options.signal?.throwIfAborted();
			if (requestsMade > 0) {
				const jitter =
					HUMAN_DELAY_MIN_MS +
					Math.floor(
						Math.max(0, Math.min(0.999999, Number(randomFn()) || 0)) *
							(HUMAN_DELAY_MAX_MS - HUMAN_DELAY_MIN_MS + 1),
					);
				await delayFn(jitter, options.signal);
			}
			requestsMade++;
			progressed = true;
			const pageNo = st.startPage + pageIndex;
			let page;
			try {
				page = await readPage(st.fid, pageNo, apiOptions);
			} catch (error) {
				if (options.signal?.aborted) throw error;
				const reason = classifyBilibiliError(error);
				const failure = await recordSyncFailure(
					'bilibili',
					{
						reason,
						message:
							error?.message || `Bilibili page read failed for folder ${st.fid} page ${pageNo}.`,
						cooldownMs: options.cooldownMs,
					},
					options,
				);
				return {
					ok: false,
					skipped: false,
					platform: 'bilibili',
					mode,
					circuitBroken: true,
					reason: failure.reason,
					status: failure.status,
					message: failure.message,
					cooldownUntil: failure.cooldownUntil,
					pagesRead: totalPagesRead,
					added: totalAdded,
					updated: totalUpdated,
					folders: buildFolderResults(),
				};
			}

			const ingested = await ingestCollectionPage(
				{
					platform: 'bilibili',
					folder: {
						id: st.fid,
						name: page.name || st.folder.name || st.fid,
						url: `https://www.bilibili.com/list/ml${st.fid}`,
						total: page.total ?? st.folder.total ?? null,
					},
					items: (page.items ?? []).map((item) => ({
						id: item.id,
						kind: item.kind || 'video',
						title: item.title || '',
						author: item.author || '',
						summary: item.summary || '',
						coverUrl: item.coverUrl || item.cover || null,
						sourceUrl: item.sourceUrl || `https://www.bilibili.com/video/${item.id}/`,
						collectedAt: item.savedAt ?? item.collectedAt ?? null,
						rawMeta: item.coverage ? {coverage: item.coverage} : {},
					})),
					cursor: String(pageNo),
					nextCursor: page.next !== null && page.next !== undefined ? String(page.next) : null,
					mode,
					pageIndex,
					maxPages,
					syncStartedAt: startedAt.iso,
					force,
				},
				options,
			);

			st.pagesRead++;
			totalPagesRead++;

			if (ingested.anomaly === 'empty_anomaly' || ingested.circuitBroken) {
				return {
					ok: false,
					skipped: false,
					platform: 'bilibili',
					mode,
					circuitBroken: true,
					anomaly: ingested.anomaly ?? ingested.reason ?? 'circuit_broken',
					reason: ingested.reason ?? ingested.anomaly ?? 'circuit_broken',
					status: ingested.status ?? 'cooldown',
					message: ingested.message,
					cooldownUntil: ingested.cooldownUntil,
					pagesRead: totalPagesRead,
					added: totalAdded,
					updated: totalUpdated,
					folders: buildFolderResults(),
				};
			}

			st.added += ingested.added;
			st.updated += ingested.updated;
			totalAdded += ingested.added;
			totalUpdated += ingested.updated;
			st.hitAnchor = ingested.hitAnchor;
			st.backfillCursor = ingested.backfillCursor;
			st.backfillComplete = ingested.backfillComplete;

			if (!ingested.shouldContinue) st.done = true;
		}
		if (!progressed) break;
	}

	const folderResults = buildFolderResults();

	const finishedAt = nowTimestamp(options);
	const ctx = await openLibrary(options);
	let syncOutcome;
	try {
		syncOutcome = transaction(ctx.db, () =>
			writeSyncSuccess(
				ctx.db,
				'bilibili',
				{
					added: totalAdded,
					pages: totalPagesRead,
					cooldownMs: options.cooldownMs,
					syncStartedAt: startedAt.iso,
					force,
				},
				finishedAt,
			),
		);
	} finally {
		ctx.db.close();
	}

	if (syncOutcome.circuitBroken) {
		return {
			ok: false,
			skipped: false,
			platform: 'bilibili',
			mode,
			circuitBroken: true,
			reason: syncOutcome.reason || 'circuit_broken',
			status: syncOutcome.status || 'cooldown',
			message: syncOutcome.message || 'Sync circuit breaker tripped during run.',
			cooldownUntil: syncOutcome.cooldownUntil,
			pagesRead: totalPagesRead,
			added: totalAdded,
			updated: totalUpdated,
			folders: folderResults,
		};
	}

	return {
		ok: true,
		skipped: false,
		platform: 'bilibili',
		mode,
		circuitBroken: false,
		pagesRead: totalPagesRead,
		added: totalAdded,
		updated: totalUpdated,
		reachedTotalPageBudget: totalPagesRead >= maxTotalPages,
		cooldownUntil: syncOutcome.cooldownUntil,
		folders: folderResults,
	};
}

export function parseYoutubePlaylistUrl(raw) {
	if (typeof raw !== 'string') {
		throw problem('invalid_url', '请提供有效的 YouTube 播放列表链接（包含 list= 参数）。');
	}
	const trimmed = raw.trim();
	if (!trimmed || trimmed.length > 4096) {
		throw problem('invalid_url', '请提供有效的 YouTube 播放列表链接（包含 list= 参数）。');
	}
	let u;
	try {
		u = new URL(trimmed);
	} catch {
		throw problem('invalid_url', '请提供有效的 YouTube 播放列表链接（包含 list= 参数）。');
	}
	const host = u.hostname.toLowerCase();
	if (
		u.protocol !== 'https:' ||
		u.username ||
		u.password ||
		u.port ||
		!YOUTUBE_PLAYLIST_HOSTS.has(host)
	) {
		throw problem('invalid_url', '无效的 YouTube 播放列表链接，仅支持 HTTPS YouTube 链接。');
	}
	const validPath =
		host === 'youtu.be'
			? /^\/[\w-]{11}\/?$/.test(u.pathname)
			: u.pathname === '/playlist' || u.pathname === '/watch';
	const playlistId = u.searchParams.get('list')?.trim() ?? '';
	if (!validPath || !/^[A-Za-z0-9_-]{2,128}$/.test(playlistId)) {
		throw problem('invalid_url', '无效的 YouTube 播放列表链接，需要包含合法的 list= 参数。');
	}
	return {
		playlistId,
		url: `https://www.youtube.com/playlist?list=${playlistId}`,
	};
}

function extractYoutubeEntryId(entry) {
	if (typeof entry?.id === 'string' && entry.id.trim()) return entry.id.trim();
	for (const candidate of [entry?.webpage_url, entry?.url]) {
		if (typeof candidate !== 'string' || !candidate.trim()) continue;
		try {
			const u = new URL(candidate.trim());
			const host = u.hostname.toLowerCase();
			if (host === 'youtu.be') {
				const part = u.pathname.split('/')[1]?.trim();
				if (part) return part;
			}
			const v = u.searchParams.get('v')?.trim();
			if (v) return v;
			const match = /^\/(?:shorts|embed|live)\/([^/]+)/.exec(u.pathname);
			if (match?.[1]) return match[1].trim();
		} catch {}
	}
	return '';
}

function pickYoutubeThumbnail(entry) {
	const candidates = [];
	if (Array.isArray(entry?.thumbnails)) {
		for (let i = entry.thumbnails.length - 1; i >= 0; i--) {
			if (entry.thumbnails[i]?.url) candidates.push(entry.thumbnails[i].url);
		}
	}
	if (entry?.thumbnail) candidates.push(entry.thumbnail);
	for (const raw of candidates) {
		const clean = sanitizeCoverUrl(raw);
		if (clean) return clean;
	}
	return null;
}

async function withPlaylistCookies(cookiesFile, customRunner, action) {
	if (!cookiesFile) return action(null);
	if (typeof cookiesFile !== 'string' || cookiesFile.includes('\0')) {
		throw problem('invalid_options', 'cookiesFile 必须是有效路径。');
	}
	if (customRunner) return action(cookiesFile);
	let directory;
	try {
		const source = path.resolve(cookiesFile);
		const sourceStat = await stat(source);
		if (!sourceStat.isFile() || sourceStat.size > 16 * 1024 * 1024) {
			throw new Error('invalid cookies file');
		}
		directory = await mkdtemp(path.join(tmpdir(), 'fetchy-yt-playlist-cookies-'));
		await chmod(directory, 0o700);
		const destination = path.join(directory, 'cookies.txt');
		await copyFile(source, destination);
		await chmod(destination, 0o600);
		return await action(destination);
	} catch (error) {
		if (error?.code && !error.code.startsWith('ERR_')) throw error;
		throw problem('invalid_options', '无法读取 cookiesFile，必须是有效的 Netscape cookies 文件。');
	} finally {
		if (directory) await rm(directory, {recursive: true, force: true});
	}
}

export async function syncYoutubePlaylistCollections(options = {}) {
	const parsed = parseYoutubePlaylistUrl(options.playlistUrl);
	const startedAt = nowTimestamp(options);
	const force = options.force === true;
	const runner = typeof options.runner === 'function' ? options.runner : runProcess;
	const customRunner = typeof options.runner === 'function';

	const statusSnapshot = await getSyncStatus(options);
	const currentState = statusSnapshot.byPlatform.youtube;
	let hasExistingFolder = false;
	const checkCtx = await openLibraryReadOnly(options);
	if (checkCtx) {
		try {
			if (hasTable(checkCtx.db, 'collection_folders')) {
				const row = checkCtx.db
					.prepare('SELECT 1 AS ok FROM collection_folders WHERE key = ?')
					.get(`youtube:${parsed.playlistId}`);
				hasExistingFolder = Boolean(row?.ok);
			}
		} finally {
			checkCtx.db.close();
		}
	}

	if (!force && (currentState.circuitBroken || (currentState.inCooldown && hasExistingFolder))) {
		return {
			ok: false,
			skipped: true,
			platform: 'youtube',
			playlistId: parsed.playlistId,
			reason: currentState.circuitBroken ? currentState.reason || 'circuit_broken' : 'cooldown',
			status: currentState.status,
			circuitBroken: currentState.circuitBroken,
			inCooldown: currentState.inCooldown,
			cooldownUntil: currentState.cooldownUntil,
			pagesRead: 0,
			added: 0,
			updated: 0,
			folders: [],
		};
	}

	const command = ytDlpCommand({ytDlpPath: options.ytDlpPath});
	let procResult;
	try {
		procResult = await withPlaylistCookies(
			options.cookiesFile,
			customRunner,
			(effectiveCookiesFile) => {
				const args = [
					'--ignore-config',
					'--no-plugin-dirs',
					'--flat-playlist',
					'--dump-single-json',
					'--no-warnings',
					'--no-color',
					'--no-cache-dir',
					'--no-cookies-from-browser',
					'--no-remote-components',
					'--js-runtimes',
					`node:${process.execPath}`,
					...(effectiveCookiesFile ? ['--cookies', effectiveCookiesFile] : ['--no-cookies']),
					'--',
					parsed.url,
				];
				return runner(command, args, {
					signal: options.signal,
					timeoutMs: options.timeoutMs ?? 60_000,
				});
			},
		);
	} catch (error) {
		if (options.signal?.aborted) throw error;
		if (error?.code === 'invalid_options') throw error;
		const reason =
			typeof error?.code === 'string' && !error.code.startsWith('ERR_')
				? error.code
				: 'engine_error';
		const failure = await recordSyncFailure(
			'youtube',
			{
				reason,
				message: error?.message || 'YouTube playlist sync failed.',
				cooldownMs: options.cooldownMs,
			},
			options,
		);
		return {
			ok: false,
			skipped: false,
			platform: 'youtube',
			playlistId: parsed.playlistId,
			circuitBroken: true,
			reason: failure.reason,
			status: failure.status,
			message: failure.message,
			cooldownUntil: failure.cooldownUntil,
			pagesRead: 0,
			added: 0,
			updated: 0,
			folders: [],
		};
	}

	if (!procResult || procResult.code !== 0) {
		const classified = classifyEngineError(procResult?.stderr || '');
		const failure = await recordSyncFailure(
			'youtube',
			{
				reason: classified.code,
				message: classified.message,
				cooldownMs: options.cooldownMs,
			},
			options,
		);
		return {
			ok: false,
			skipped: false,
			platform: 'youtube',
			playlistId: parsed.playlistId,
			circuitBroken: true,
			reason: failure.reason,
			status: failure.status,
			message: failure.message,
			cooldownUntil: failure.cooldownUntil,
			pagesRead: 0,
			added: 0,
			updated: 0,
			folders: [],
		};
	}

	let data;
	try {
		data = JSON.parse(String(procResult.stdout || ''));
		if (!data || typeof data !== 'object' || Array.isArray(data)) {
			throw new Error('invalid playlist json');
		}
	} catch {
		const failure = await recordSyncFailure(
			'youtube',
			{
				reason: 'invalid_response',
				message: 'yt-dlp did not return valid playlist metadata JSON.',
				cooldownMs: options.cooldownMs,
			},
			options,
		);
		return {
			ok: false,
			skipped: false,
			platform: 'youtube',
			playlistId: parsed.playlistId,
			circuitBroken: true,
			reason: failure.reason,
			status: failure.status,
			message: failure.message,
			cooldownUntil: failure.cooldownUntil,
			pagesRead: 0,
			added: 0,
			updated: 0,
			folders: [],
		};
	}

	const rawPlaylistId = typeof data.id === 'string' ? data.id.trim() : '';
	const playlistId = /^[A-Za-z0-9_-]{2,128}$/.test(rawPlaylistId)
		? rawPlaylistId
		: parsed.playlistId;
	const playlistTitle = boundedText(data.title || playlistId, 512) || playlistId;
	const folderUrl = sanitizeFolderUrl(data.webpage_url || parsed.url, 'youtube') || parsed.url;
	const rawEntries = Array.isArray(data.entries) ? data.entries : [];

	const items = [];
	const seenVideoIds = new Set();
	for (const entry of rawEntries) {
		if (!entry || typeof entry !== 'object') continue;
		const videoId = extractYoutubeEntryId(entry);
		if (!videoId || seenVideoIds.has(videoId)) continue;
		seenVideoIds.add(videoId);
		const duration =
			typeof entry.duration === 'number' && Number.isFinite(entry.duration) && entry.duration >= 0
				? Math.round(entry.duration)
				: null;
		const author = boundedText(entry.uploader ?? entry.channel ?? '', 512);
		const title = boundedText(entry.title || videoId, 1024);
		items.push({
			id: videoId,
			kind: 'video',
			title,
			author,
			summary: boundedText(entry.description ?? '', 4096),
			coverUrl: pickYoutubeThumbnail(entry),
			sourceUrl: `https://www.youtube.com/watch?v=${encodeURIComponent(videoId)}`,
			collectedAt: parseIsoDate(entry.timestamp ?? entry.release_timestamp ?? null),
			rawMeta: {
				...(duration !== null ? {duration} : {}),
				...(typeof entry.channel_id === 'string' && entry.channel_id.trim()
					? {channelId: entry.channel_id.trim()}
					: {}),
			},
		});
	}

	const declaredTotal = finiteNonNegInt(data.playlist_count) ?? items.length;
	const ingested = await ingestCollectionPage(
		{
			platform: 'youtube',
			folder: {
				id: playlistId,
				name: playlistTitle,
				url: folderUrl,
				total: declaredTotal,
			},
			items,
			cursor: null,
			nextCursor: null,
			mode: 'incremental',
			pageIndex: 0,
			maxPages: 1,
			syncStartedAt: startedAt.iso,
			force,
		},
		options,
	);

	if (ingested.ok === false || ingested.circuitBroken) {
		return {
			ok: false,
			skipped: false,
			platform: 'youtube',
			playlistId,
			circuitBroken: true,
			anomaly: ingested.anomaly ?? ingested.reason ?? 'circuit_broken',
			reason: ingested.reason ?? ingested.anomaly ?? 'circuit_broken',
			status: ingested.status ?? 'cooldown',
			message: ingested.message,
			cooldownUntil: ingested.cooldownUntil,
			pagesRead: 1,
			added: 0,
			updated: 0,
			folders: [],
		};
	}

	return {
		ok: true,
		skipped: false,
		platform: 'youtube',
		playlistId,
		folderKey: ingested.folderKey,
		title: playlistTitle,
		url: folderUrl,
		circuitBroken: false,
		pagesRead: 1,
		added: ingested.added,
		updated: ingested.updated,
		skippedItems: ingested.skipped,
		itemCount: ingested.itemCount,
		syncedItems: ingested.added + ingested.updated,
		cooldownUntil: ingested.cooldownUntil,
		folders: [
			{
				folderId: playlistId,
				folderKey: ingested.folderKey,
				name: playlistTitle,
				url: folderUrl,
				pagesRead: 1,
				added: ingested.added,
				updated: ingested.updated,
				itemCount: ingested.itemCount,
				backfillComplete: ingested.backfillComplete,
			},
		],
	};
}

function upgradeXhsCoverUrl(raw) {
	if (typeof raw !== 'string') return null;
	const trimmed = raw.trim();
	if (!trimmed) return null;
	const upgraded = trimmed
		.replace(/^\/\//, 'https://')
		.replace(/^http:\/\/([a-z0-9.-]+\.(?:xhscdn\.com|xiaohongshu\.com)\/)/i, 'https://$1');
	return sanitizeCoverUrl(upgraded);
}

function parseXiaohongshuIntercepted(url, data) {
	const code = typeof data.code === 'number' ? data.code : null;
	const msg = String(data.msg ?? data.message ?? '');
	if (
		code === -100 ||
		code === -101 ||
		code === 401 ||
		/登录|login|session|过期|expired|unauth/i.test(msg)
	) {
		return {ok: false, risk: 'login_expired', code, message: msg || 'Xiaohongshu login expired.'};
	}
	if (
		[300011, 300012, 300013, 300015, 461, 471].includes(code) ||
		/验证|captcha|verify|slider|滑块|风控|risk|异常/i.test(msg)
	) {
		return {
			ok: false,
			risk: 'verification_required',
			code,
			message: msg || 'Xiaohongshu verification required.',
		};
	}
	if (code === 429 || code === 300014 || /频繁|rate.?limit|too many/i.test(msg)) {
		return {ok: false, risk: 'rate_limited', code, message: msg || 'Xiaohongshu rate limited.'};
	}
	if (
		code === 403 ||
		code === -104 ||
		/forbidden|无权限|禁止访问/i.test(msg) ||
		data.success === false ||
		(code !== null && code !== 0)
	) {
		return {ok: false, risk: 'forbidden', code, message: msg || 'Xiaohongshu access forbidden.'};
	}

	const payload = data.data && typeof data.data === 'object' ? data.data : data;
	let boardId = payload.board?.id ?? payload.board_info?.id ?? payload.board_id ?? null;
	let parsedUrl = null;
	try {
		parsedUrl = new URL(url);
		if (!boardId) {
			boardId =
				parsedUrl.searchParams.get('board_id') ||
				/\/board\/([A-Za-z0-9_-]+)/.exec(parsedUrl.pathname)?.[1] ||
				null;
		}
	} catch {}

	const boardName = payload.board?.name ?? payload.board_info?.name ?? payload.board_name ?? null;
	const folder = boardId
		? {
				id: String(boardId),
				name: boundedText(boardName || '专辑', 256) || '专辑',
				url: `https://www.xiaohongshu.com/board/${encodeURIComponent(String(boardId))}`,
				total: finiteNonNegInt(
					payload.board?.note_count ?? payload.board_info?.note_count ?? payload.total,
				),
			}
		: {
				id: 'collected',
				name: '全部收藏',
				url: 'https://www.xiaohongshu.com/user/profile/me',
				total: finiteNonNegInt(payload.total ?? payload.count),
			};

	const rawNotes = Array.isArray(payload.notes)
		? payload.notes
		: Array.isArray(payload.note_list)
			? payload.note_list
			: Array.isArray(payload.items)
				? payload.items
				: null;

	// Ignore non-notes metadata responses (such as board-list summaries) so they never trip empty_anomaly.
	if (rawNotes === null) {
		return {
			ok: true,
			ignored: true,
			platform: 'xiaohongshu',
			folder,
			items: [],
			nextCursor: null,
			hasMore: false,
		};
	}

	const items = [];
	for (const note of rawNotes) {
		if (!note || typeof note !== 'object') continue;
		const noteId = String(note.note_id ?? note.id ?? '').trim();
		if (!noteId) continue;
		const noteType = String(note.type ?? note.note_type ?? '').toLowerCase();
		const kind = noteType === 'video' ? 'video' : 'post';
		const rawCover =
			note.cover?.url_default ??
			note.cover?.url_pre ??
			note.cover?.url ??
			note.image_list?.[0]?.url_default ??
			note.image_list?.[0]?.url ??
			null;
		const title = boundedText(note.display_title ?? note.title ?? '', 1024);
		const desc = boundedText(note.desc ?? note.content ?? '', 4096);
		items.push({
			id: noteId,
			kind,
			title: title || desc.slice(0, 120),
			author: boundedText(
				note.user?.nickname ?? note.user?.nick_name ?? note.author?.nickname ?? '',
				512,
			),
			summary: desc,
			coverUrl: upgradeXhsCoverUrl(rawCover),
			sourceUrl: `https://www.xiaohongshu.com/explore/${encodeURIComponent(noteId)}`,
			collectedAt: parseIsoDate(note.collect_time ?? note.time ?? note.last_update_time ?? null),
			rawMeta: {
				noteType: noteType || 'normal',
				likedCount: note.interact_info?.liked_count ?? null,
			},
		});
	}

	const hasMore = Boolean(payload.has_more ?? payload.hasMore);
	const rawCursor = payload.cursor ?? payload.next_cursor ?? null;
	const nextCursor =
		hasMore && rawCursor !== null && rawCursor !== undefined && String(rawCursor).trim() !== ''
			? String(rawCursor).trim()
			: null;

	return {
		ok: true,
		platform: 'xiaohongshu',
		folder,
		items,
		nextCursor,
		hasMore,
	};
}

function unwrapTweetResult(raw) {
	if (!raw || typeof raw !== 'object') return null;
	if (raw.__typename === 'TweetWithVisibilityResults' && raw.tweet) return raw.tweet;
	if (raw.__typename === 'TweetTombstone' || raw.__typename === 'TweetUnavailable') return null;
	return raw;
}

function parseXIntercepted(url, data) {
	if (Array.isArray(data.errors) && data.errors.length > 0) {
		for (const err of data.errors) {
			const code = Number(err?.code ?? 0);
			const msg = String(err?.message ?? '');
			if (code === 88 || code === 429 || /rate.?limit|too many requests/i.test(msg)) {
				return {ok: false, risk: 'rate_limited', code, message: msg || 'X rate limited.'};
			}
			if (code === 326 || /locked|challenge|verify|captcha|arkose/i.test(msg)) {
				return {
					ok: false,
					risk: 'verification_required',
					code,
					message: msg || 'X verification required.',
				};
			}
			if (
				code === 32 ||
				code === 64 ||
				code === 239 ||
				code === 401 ||
				/authenticate|login|expired/i.test(msg)
			) {
				return {ok: false, risk: 'login_expired', code, message: msg || 'X login expired.'};
			}
			if (code === 403 || code === 220 || code === 37 || /forbidden|not authorized/i.test(msg)) {
				return {ok: false, risk: 'forbidden', code, message: msg || 'X access forbidden.'};
			}
		}
	}

	const rootData = data.data ?? {};
	const timelineObj =
		rootData.bookmark_timeline_v2?.timeline ??
		rootData.bookmark_timeline?.timeline ??
		rootData.bookmark_collection_timeline?.timeline ??
		rootData.bookmark_folder_timeline?.timeline ??
		null;

	if (!timelineObj) {
		if (Array.isArray(data.errors) && data.errors.length > 0) {
			return {
				ok: false,
				risk: 'forbidden',
				message: String(data.errors[0]?.message || 'X GraphQL error.'),
			};
		}
		return {ok: false, risk: 'invalid_response', message: 'No X bookmarks timeline found.'};
	}

	let folderId = null;
	const folderName =
		rootData.bookmark_collection_timeline?.name ?? rootData.bookmark_folder_timeline?.name ?? null;
	try {
		const parsedUrl = new URL(url);
		const varsRaw = parsedUrl.searchParams.get('variables');
		if (varsRaw) {
			const vars = JSON.parse(varsRaw);
			if (vars?.bookmark_collection_id) folderId = String(vars.bookmark_collection_id);
			else if (vars?.folder_id) folderId = String(vars.folder_id);
		}
	} catch {}

	const folder = folderId
		? {
				id: folderId,
				name: boundedText(folderName || `Folder ${folderId}`, 256),
				url: `https://x.com/i/bookmarks/${encodeURIComponent(folderId)}`,
				total: null,
			}
		: {
				id: 'bookmarks',
				name: 'Bookmarks',
				url: 'https://x.com/i/bookmarks',
				total: null,
			};

	const instructions = Array.isArray(timelineObj.instructions) ? timelineObj.instructions : [];
	const entries = [];
	for (const inst of instructions) {
		if (Array.isArray(inst?.entries)) entries.push(...inst.entries);
		if (inst?.entry) entries.push(inst.entry);
		if (Array.isArray(inst?.moduleItems)) entries.push(...inst.moduleItems);
	}

	const items = [];
	let bottomCursor = null;

	for (const entry of entries) {
		const content = entry?.content ?? entry?.item ?? {};
		if (
			content.entryType === 'TimelineTimelineCursor' ||
			content.cursorType === 'Bottom' ||
			(typeof entry?.entryId === 'string' && entry.entryId.startsWith('cursor-bottom-'))
		) {
			if (content.cursorType === 'Bottom' || entry?.entryId?.startsWith('cursor-bottom-')) {
				if (typeof content.value === 'string' && content.value.trim()) {
					bottomCursor = content.value.trim();
				}
			}
			continue;
		}

		const tweet = unwrapTweetResult(content?.itemContent?.tweet_results?.result);
		if (!tweet) continue;
		const legacy = tweet.legacy ?? {};
		const tweetId = String(tweet.rest_id ?? legacy.id_str ?? '').trim();
		if (!tweetId) continue;

		const userRes = tweet.core?.user_results?.result ?? {};
		const userLegacy = userRes.legacy ?? {};
		const userCore = userRes.core ?? {};
		const screenName = String(userLegacy.screen_name ?? userCore.screen_name ?? '').trim();
		const displayName = String(userLegacy.name ?? userCore.name ?? '').trim();
		const author =
			displayName && screenName
				? `${displayName} (@${screenName})`
				: displayName || (screenName ? `@${screenName}` : '');

		const article = tweet.article?.article_results?.result ?? null;
		const articleTitle = boundedText(article?.title ?? '', 1024);
		const noteText = tweet.note_tweet?.note_tweet_results?.result?.text ?? '';
		const fullText = String(noteText || legacy.full_text || legacy.text || '').trim();
		const mediaList = legacy.extended_entities?.media ?? legacy.entities?.media ?? [];
		const hasVideo = mediaList.some((m) => m?.type === 'video' || m?.type === 'animated_gif');
		const hasArticle = Boolean(articleTitle);

		const rawCover =
			article?.cover_media?.media_info?.original_img_url ?? mediaList[0]?.media_url_https ?? null;
		const coverUrl = sanitizeCoverUrl(rawCover);

		let kind = 'text';
		if (hasArticle) kind = 'article';
		else if (hasVideo) kind = 'video';
		else if (mediaList.length > 0 || coverUrl) kind = 'post';

		const firstLine = fullText.split(/\r?\n/)[0] ?? '';
		const title = articleTitle || boundedText(firstLine, 140) || boundedText(fullText, 140);
		const summary = boundedText(hasArticle ? article?.preview_text || fullText : fullText, 4096);
		const sourceUrl = screenName
			? `https://x.com/${encodeURIComponent(screenName)}/status/${encodeURIComponent(tweetId)}`
			: `https://x.com/i/status/${encodeURIComponent(tweetId)}`;

		items.push({
			id: tweetId,
			kind,
			title,
			author,
			summary,
			coverUrl,
			sourceUrl,
			collectedAt: parseIsoDate(legacy.created_at ?? null),
			rawMeta: {
				screenName: screenName || null,
				hasVideo,
				imageCount: mediaList.length,
				isArticle: hasArticle,
				favoriteCount: finiteNonNegInt(legacy.favorite_count),
				bookmarkCount: finiteNonNegInt(legacy.bookmark_count),
			},
		});
	}

	const hasMore = Boolean(bottomCursor && items.length > 0);
	return {
		ok: true,
		platform: 'x',
		folder,
		items,
		nextCursor: hasMore ? bottomCursor : null,
		hasMore,
	};
}

export function parseInterceptedCollectionResponse(platformInput, url, bodyText, extra = {}) {
	const platform = validatePlatform(platformInput);
	const httpStatus = Number(extra?.status ?? extra?.httpStatus ?? 0);
	if (httpStatus === 401) {
		return {ok: false, risk: 'login_expired', message: 'HTTP 401 Unauthorized.'};
	}
	if (httpStatus === 403) {
		return {ok: false, risk: 'forbidden', message: 'HTTP 403 Forbidden.'};
	}
	if (httpStatus === 429) {
		return {ok: false, risk: 'rate_limited', message: 'HTTP 429 Too Many Requests.'};
	}

	let data;
	if (bodyText && typeof bodyText === 'object') {
		data = bodyText;
	} else if (typeof bodyText === 'string') {
		const trimmed = bodyText.trim();
		if (!trimmed) {
			return {ok: false, risk: 'invalid_response', message: 'Empty intercepted response body.'};
		}
		try {
			data = JSON.parse(trimmed);
		} catch {
			if (/captcha|verify|slider|人机验证|安全验证|arkose/i.test(trimmed)) {
				return {
					ok: false,
					risk: 'verification_required',
					message: 'Intercepted non-JSON verification challenge.',
				};
			}
			if (/rate.?limit|too many requests|429/i.test(trimmed)) {
				return {ok: false, risk: 'rate_limited', message: 'Intercepted rate-limit response.'};
			}
			if (/403|forbidden|access denied/i.test(trimmed)) {
				return {ok: false, risk: 'forbidden', message: 'Intercepted forbidden response.'};
			}
			if (/login|sign in|登录/i.test(trimmed)) {
				return {ok: false, risk: 'login_expired', message: 'Intercepted login page.'};
			}
			return {ok: false, risk: 'invalid_response', message: 'Response body is not valid JSON.'};
		}
	} else {
		return {ok: false, risk: 'invalid_response', message: 'Missing response body.'};
	}

	if (!data || typeof data !== 'object') {
		return {ok: false, risk: 'invalid_response', message: 'Response JSON must be an object.'};
	}
	if (Number(data.status) === 429 || Number(data.statusCode) === 429) {
		return {ok: false, risk: 'rate_limited', message: 'Rate limited.'};
	}
	if (Number(data.status) === 403 || Number(data.statusCode) === 403) {
		return {ok: false, risk: 'forbidden', message: 'Forbidden.'};
	}
	if (Number(data.status) === 401 || Number(data.statusCode) === 401) {
		return {ok: false, risk: 'login_expired', message: 'Login expired.'};
	}

	if (platform === 'xiaohongshu') return parseXiaohongshuIntercepted(url || '', data);
	if (platform === 'x') return parseXIntercepted(url || '', data);
	return {ok: false, risk: 'unsupported_platform', message: `Unsupported platform: ${platform}`};
}
