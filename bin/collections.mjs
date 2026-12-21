import {randomUUID} from 'node:crypto';
import {mkdir, readFile, rename, rm, stat, writeFile} from 'node:fs/promises';
import path from 'node:path';
import {parseArgs} from 'node:util';
import {problem} from '../src/library/storage.mjs';
import {siteForPlatform} from '../src/sites/index.mjs';
import {normalizeBrowserSpec, withSiteCookies} from './accounts.mjs';
import {isHumanOutput} from './format.mjs';

const MAX_TRANSCRIPT_FILE_BYTES = 20 * 1024 * 1024;

export const COLLECTIONS_HELP = `用法: fetchy collections <子命令> [参数] [选项]

子命令:
  list                              列出已同步平台、同步状态与收藏夹
  search [关键词]                    搜索已同步的跨平台收藏条目
  show <key>                        查看单条收藏详情、笔记与离线归档信息
  notes <key>                       更新单条收藏的笔记与标签
  transcript <key>                  读取、写入或删除单条收藏的转写文本
  export                            导出脱敏后的便携收藏快照 JSON（schema v1）
  status                            查看各平台收藏同步健康与冷却状态
  sync [bilibili|youtube]           同步收藏夹索引（默认 bilibili，incremental；youtube 需配合 --playlist）

选项:
  --platform <平台>                 按平台过滤（如 bilibili、xiaohongshu、douyin、x、youtube）
  --playlist <链接>                 YouTube 播放列表链接（sync youtube 必填）
  --folder <名称或ID>                按收藏夹名称或 ID 过滤（search）
  --folder-key <platform:id>        按精确收藏夹键过滤（search）
  --kind <类型>                     按条目类型过滤（video / post / audio，search）
  --tag <标签>                      按用户标签过滤（search）
  --recent                          仅查看最近收藏（search）
  --archived                        仅查看已离线归档条目（search）
  --limit <数量>                    返回条数上限（search 默认 20；export 默认全部）
  --offset <偏移>                   分页偏移量（search，默认 0）
  --note <文本>                     设置用户笔记（notes）
  --tags <a,b>                      设置用户标签，逗号分隔（notes）
  --set-file <文件>                 从 .json/.srt/.vtt/.txt/.md 写入转写（transcript）
  --set-text <文本>                 直接写入纯文本转写（transcript）
  --language <语言>                 转写语言代码，如 zh / en（transcript）
  --method <方式>                   转写方式，如 whisper / subtitle（transcript）
  --model <模型>                    转写模型 ID（transcript）
  --duration <秒>                   媒体时长（秒，transcript）
  --delete                          删除已保存的转写（transcript）
  --include-works                   导出时包含已归档 works 列表（export）
  --include-transcripts             导出时包含转写内容（export，默认开启）
  --no-transcripts                  导出时不包含转写内容（export）
  --out <文件>                      导出快照到指定 JSON 文件（export）
  --mode <incremental|backfill>     同步模式：incremental（默认）或 backfill（sync）
  --force                           忽略冷却强制同步（sync）
  -b, --from-browser <浏览器>       临时借用本机浏览器登录态（sync）
  --cookies-file <文件>             显式提供 Netscape Cookie 文件（sync）
  --root <目录>                     指定资料库根目录
  --json                            始终输出原始 JSON
  -h, --help                        显示此帮助`;

let collectionsModulePromise = null;
async function loadCollectionsModule() {
	if (!collectionsModulePromise) {
		collectionsModulePromise = import('../src/library/collections.mjs').catch((err) => {
			collectionsModulePromise = null;
			if (err?.code === 'ERR_MODULE_NOT_FOUND') {
				throw problem('unavailable', '当前版本尚未包含收藏索引存储模块。');
			}
			throw err;
		});
	}
	return collectionsModulePromise;
}

function resolveStore(customStore) {
	return {
		async listCollectionFolders(options) {
			if (customStore?.listCollectionFolders) return customStore.listCollectionFolders(options);
			return (await loadCollectionsModule()).listCollectionFolders(options);
		},
		async queryCollectionItems(filters, options) {
			if (customStore?.queryCollectionItems)
				return customStore.queryCollectionItems(filters, options);
			return (await loadCollectionsModule()).queryCollectionItems(filters, options);
		},
		async getCollectionItem(key, options) {
			if (customStore?.getCollectionItem) return customStore.getCollectionItem(key, options);
			return (await loadCollectionsModule()).getCollectionItem(key, options);
		},
		async updateCollectionItemNotes(key, patch, options) {
			if (customStore?.updateCollectionItemNotes)
				return customStore.updateCollectionItemNotes(key, patch, options);
			return (await loadCollectionsModule()).updateCollectionItemNotes(key, patch, options);
		},
		async getCollectionItemTranscript(key, options) {
			if (customStore?.getCollectionItemTranscript)
				return customStore.getCollectionItemTranscript(key, options);
			return (await loadCollectionsModule()).getCollectionItemTranscript(key, options);
		},
		async saveCollectionItemTranscript(key, payload, options) {
			if (customStore?.saveCollectionItemTranscript)
				return customStore.saveCollectionItemTranscript(key, payload, options);
			return (await loadCollectionsModule()).saveCollectionItemTranscript(key, payload, options);
		},
		async deleteCollectionItemTranscript(key, options) {
			if (customStore?.deleteCollectionItemTranscript)
				return customStore.deleteCollectionItemTranscript(key, options);
			return (await loadCollectionsModule()).deleteCollectionItemTranscript(key, options);
		},
		async exportCollectionsSnapshot(options) {
			if (customStore?.exportCollectionsSnapshot)
				return customStore.exportCollectionsSnapshot(options);
			return (await loadCollectionsModule()).exportCollectionsSnapshot(options);
		},
		async getSyncStatus(options) {
			if (customStore?.getSyncStatus) return customStore.getSyncStatus(options);
			return (await loadCollectionsModule()).getSyncStatus(options);
		},
		async syncBilibiliCollections(options) {
			if (customStore?.syncBilibiliCollections) return customStore.syncBilibiliCollections(options);
			return (await loadCollectionsModule()).syncBilibiliCollections(options);
		},
		async syncYoutubePlaylistCollections(options) {
			if (customStore?.syncYoutubePlaylistCollections)
				return customStore.syncYoutubePlaylistCollections(options);
			return (await loadCollectionsModule()).syncYoutubePlaylistCollections(options);
		},
	};
}

function parseOptionalInt(raw, name, {min = 0, max = 100_000} = {}) {
	if (raw === undefined) return undefined;
	const n = Number(raw);
	if (!Number.isSafeInteger(n) || n < min || n > max) {
		throw problem('invalid_arguments', `--${name} 必须为 ${min} 到 ${max} 之间的整数。`);
	}
	return n;
}

function parseOptionalNumber(raw, name, {min = 0} = {}) {
	if (raw === undefined) return undefined;
	const n = Number(raw);
	if (!Number.isFinite(n) || n < min) {
		throw problem('invalid_arguments', `--${name} 必须为不小于 ${min} 的有效数字。`);
	}
	return n;
}

function parseTimestampSeconds(raw) {
	const match = /^(?:(\d{1,2}):)?(\d{2}):(\d{2})[,.](\d{1,3})$/.exec(raw.trim());
	if (!match) return null;
	const hours = match[1] ? Number(match[1]) : 0;
	const minutes = Number(match[2]);
	const seconds = Number(match[3]);
	const millis = Number(match[4].padEnd(3, '0'));
	return Math.round((hours * 3600 + minutes * 60 + seconds + millis / 1000) * 1000) / 1000;
}

function parseTimedCaptions(rawText, isVtt) {
	const clean = rawText.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
	const blocks = clean.split(/\n{2,}/);
	const segments = [];
	for (const block of blocks) {
		const lines = block
			.split('\n')
			.map((l) => l.trim())
			.filter(Boolean);
		if (!lines.length) continue;
		if (
			isVtt &&
			(lines[0].startsWith('WEBVTT') ||
				lines[0].startsWith('NOTE') ||
				lines[0].startsWith('STYLE') ||
				lines[0].startsWith('REGION'))
		) {
			continue;
		}
		const timeLineIndex = lines.findIndex((line) => line.includes('-->'));
		if (timeLineIndex === -1) continue;
		const timeLine = lines[timeLineIndex];
		const arrowIdx = timeLine.indexOf('-->');
		const startRaw = timeLine.slice(0, arrowIdx).trim();
		const endRaw = timeLine
			.slice(arrowIdx + 3)
			.trim()
			.split(/\s+/)[0];
		const start = parseTimestampSeconds(startRaw);
		const end = parseTimestampSeconds(endRaw);
		if (start === null || end === null) continue;
		const bodyLines = lines.slice(timeLineIndex + 1);
		let cueText = bodyLines.join('\n');
		if (isVtt) cueText = cueText.replace(/<[^>]+>/g, '');
		cueText = cueText.trim();
		if (!cueText) continue;
		segments.push({start, end, text: cueText});
	}
	const text = segments.map((s) => s.text).join('\n');
	const durationSec = segments.length ? Math.max(...segments.map((s) => s.end)) : null;
	return {text, segments, durationSec};
}

async function readTranscriptFilePayload(filePath) {
	let info;
	try {
		info = await stat(filePath);
	} catch (err) {
		if (err?.code === 'ENOENT') {
			throw problem('not_found', `未找到转写文件: ${filePath}`);
		}
		throw err;
	}
	if (!info.isFile()) {
		throw problem('invalid_arguments', `不是有效的文件: ${filePath}`);
	}
	if (info.size > MAX_TRANSCRIPT_FILE_BYTES) {
		throw problem('invalid_arguments', '转写文件超过 20 MiB 大小限制。');
	}
	const raw = await readFile(filePath, 'utf8');
	const ext = path.extname(filePath).toLowerCase();
	if (ext === '.json') {
		let parsed;
		try {
			parsed = JSON.parse(raw);
		} catch {
			throw problem('invalid_arguments', '转写 JSON 文件格式无效。');
		}
		if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
			throw problem('invalid_arguments', '转写 JSON 根值必须为对象。');
		}
		return {
			...(parsed.text !== undefined ? {text: parsed.text} : {}),
			...(parsed.segments !== undefined ? {segments: parsed.segments} : {}),
			...(parsed.language !== undefined ? {language: parsed.language} : {}),
			...(parsed.method !== undefined ? {method: parsed.method} : {}),
			...(parsed.modelId !== undefined
				? {modelId: parsed.modelId}
				: parsed.model_id !== undefined
					? {modelId: parsed.model_id}
					: {}),
			...(parsed.durationSec !== undefined
				? {durationSec: parsed.durationSec}
				: parsed.duration_sec !== undefined
					? {durationSec: parsed.duration_sec}
					: {}),
		};
	}
	if (ext === '.srt') {
		return parseTimedCaptions(raw, false);
	}
	if (ext === '.vtt') {
		return parseTimedCaptions(raw, true);
	}
	return {text: raw.replace(/^\uFEFF/, '').trim(), segments: []};
}

function formatTranscriptDetail(key, transcript) {
	const meta = [];
	if (transcript.language) meta.push(`语言: ${transcript.language}`);
	if (transcript.method) meta.push(`方式: ${transcript.method}`);
	if (transcript.modelId) meta.push(`模型: ${transcript.modelId}`);
	if (Number.isFinite(transcript.durationSec)) meta.push(`时长: ${transcript.durationSec}s`);
	if (Array.isArray(transcript.segments) && transcript.segments.length) {
		meta.push(`片段: ${transcript.segments.length} 条`);
	}
	const lines = [`● 转写文本: ${key}`];
	if (meta.length) lines.push(`  ${meta.join(' · ')}`);
	if (transcript.updatedAt) lines.push(`  更新时间: ${transcript.updatedAt}`);
	if (transcript.text) lines.push(`\n${transcript.text}`);
	return lines.join('\n');
}

async function writeFileAtomically(filePath, content) {
	const resolved = path.resolve(filePath);
	const dir = path.dirname(resolved);
	await mkdir(dir, {recursive: true});
	const tmp = path.join(dir, `.${path.basename(resolved)}.${randomUUID()}.tmp`);
	try {
		await writeFile(tmp, content, 'utf8');
		await rename(tmp, resolved);
	} catch (err) {
		await rm(tmp, {force: true}).catch(() => {});
		throw err;
	}
	return resolved;
}

function parseTagsFlag(raw) {
	return [
		...new Set(
			String(raw)
				.split(/[,，]/)
				.map((tag) => tag.trim())
				.filter(Boolean),
		),
	];
}

function platformLabel(platform, fallback) {
	return fallback || siteForPlatform(platform)?.label || platform || 'unknown';
}

function formatCollectionsList(result) {
	const platforms = Array.isArray(result?.platforms) ? result.platforms : [];
	if (!platforms.length) return '暂未同步任何收藏夹。';
	const lines = [
		`已同步收藏: 共 ${result.totalItems ?? 0} 条${result.recentCount ? ` · 最近 ${result.recentCount} 条` : ''}`,
	];
	for (const p of platforms) {
		const statusParts = [p.status || 'unknown'];
		if (p.inCooldown && p.cooldownUntil) statusParts.push(`冷却至 ${p.cooldownUntil}`);
		if (p.circuitBroken) statusParts.push('已熔断');
		lines.push(
			`\n[${platformLabel(p.platform, p.label)}] (${p.totalItems ?? 0} 条 · ${statusParts.join(' · ')})`,
		);
		const folders = Array.isArray(p.folders) ? p.folders : [];
		if (!folders.length) {
			lines.push('  (暂无收藏夹)');
			continue;
		}
		for (const f of folders) {
			const count = Number.isFinite(f.itemCount)
				? `${f.itemCount}${Number.isFinite(f.total) ? '/' + f.total : ''}`
				: Number.isFinite(f.total)
					? String(f.total)
					: '0';
			lines.push(`  ● ${f.name || f.folderId} [${f.key}] (${count} 条)`);
		}
	}
	return lines.join('\n');
}

function formatCollectionsSearch(result) {
	const items = Array.isArray(result?.items) ? result.items : [];
	if (!items.length) return '未找到匹配的收藏条目。';
	const total = Number.isFinite(result.total) ? result.total : items.length;
	const offset = Number.isFinite(result.offset) ? result.offset : 0;
	const lines = [`匹配 ${total} 条（当前显示 ${offset + 1}-${offset + items.length}）:`];
	for (const item of items) {
		const badges = [];
		if (item.archived) badges.push('已归档');
		if (item.kind) badges.push(item.kind);
		const meta = [item.author, ...badges].filter(Boolean).join(' · ');
		lines.push(`  ● [${platformLabel(item.platform)}] ${item.title || item.key}`);
		lines.push(`    ${item.key}${meta ? ' · ' + meta : ''}`);
		if (Array.isArray(item.userTags) && item.userTags.length) {
			lines.push(`    标签: ${item.userTags.join(', ')}`);
		}
	}
	return lines.join('\n');
}

function formatCollectionDetail(item) {
	const lines = [
		`● [${platformLabel(item.platform)}] ${item.title || item.key}`,
		`  键名: ${item.key}`,
	];
	if (item.author) lines.push(`  作者: ${item.author}`);
	if (item.kind) lines.push(`  类型: ${item.kind}`);
	if (item.sourceUrl) lines.push(`  链接: ${item.sourceUrl}`);
	if (Array.isArray(item.folders) && item.folders.length) {
		lines.push(`  收藏夹: ${item.folders.map((f) => f.name || f.key).join('、')}`);
	}
	if (Array.isArray(item.userTags) && item.userTags.length) {
		lines.push(`  标签: ${item.userTags.join(', ')}`);
	}
	if (item.userNotes) lines.push(`  笔记: ${item.userNotes}`);
	lines.push(`  离线归档: ${item.archived ? '是' : '否'}`);
	if (item.archivedPrimaryFile || item.archivedFilepath) {
		lines.push(`  本地文件: ${item.archivedPrimaryFile || item.archivedFilepath}`);
	}
	if (item.summary) lines.push(`  摘要: ${item.summary}`);
	if (item.archivedBody) {
		const preview =
			item.archivedBody.length > 400 ? item.archivedBody.slice(0, 400) + '…' : item.archivedBody;
		lines.push(`  正文:\n${preview}`);
	}
	return lines.join('\n');
}

function formatSyncStatus(status) {
	const entries = Array.isArray(status?.platforms)
		? status.platforms
		: Array.isArray(status)
			? status
			: Object.entries(status ?? {}).map(([platform, info]) => ({platform, ...info}));
	if (!entries.length) return '暂无平台同步状态记录。';
	return entries
		.map((entry) => {
			const parts = [entry.status || 'idle'];
			if (entry.lastSuccessAt) parts.push(`上次成功 ${entry.lastSuccessAt}`);
			if (entry.inCooldown && entry.cooldownUntil) parts.push(`冷却至 ${entry.cooldownUntil}`);
			if (entry.circuitBroken) parts.push('已熔断');
			if (entry.message || entry.reason) parts.push(entry.message || entry.reason);
			return `  ● ${platformLabel(entry.platform, entry.label)}: ${parts.join(' · ')}`;
		})
		.join('\n');
}

export async function runCollectionsCommand(args = [], {store: customStore, signal, write} = {}) {
	const {values, positionals} = parseArgs({
		args,
		strict: true,
		allowPositionals: true,
		options: {
			platform: {type: 'string'},
			folder: {type: 'string'},
			'folder-key': {type: 'string'},
			kind: {type: 'string'},
			tag: {type: 'string'},
			recent: {type: 'boolean'},
			archived: {type: 'boolean'},
			limit: {type: 'string'},
			offset: {type: 'string'},
			note: {type: 'string'},
			tags: {type: 'string'},
			'set-file': {type: 'string'},
			'set-text': {type: 'string'},
			language: {type: 'string'},
			method: {type: 'string'},
			model: {type: 'string'},
			duration: {type: 'string'},
			delete: {type: 'boolean'},
			'include-works': {type: 'boolean'},
			'include-transcripts': {type: 'boolean'},
			'no-transcripts': {type: 'boolean'},
			out: {type: 'string'},
			mode: {type: 'string'},
			playlist: {type: 'string'},
			force: {type: 'boolean'},
			'from-browser': {type: 'string', short: 'b'},
			'cookies-file': {type: 'string'},
			root: {type: 'string'},
			json: {type: 'boolean'},
			help: {type: 'boolean', short: 'h'},
		},
	});

	const emit = write ?? ((line) => console.log(line));
	if (values.help) {
		emit(COLLECTIONS_HELP);
		return null;
	}
	if (values['from-browser']) normalizeBrowserSpec(values['from-browser']);

	const [sub = 'list', arg1, ...extra] = positionals;
	if (extra.length) {
		throw problem('invalid_arguments', '参数过多，请运行 fetchy collections --help 查看用法。');
	}

	const store = resolveStore(customStore);
	const storeOpts = values.root ? {root: values.root} : {};
	const readStoreOpts = {...storeOpts, readOnly: true};
	const human = isHumanOutput(values.json);

	switch (sub) {
		case 'list': {
			if (arg1) throw problem('invalid_arguments', 'fetchy collections list 不接受位置参数。');
			const platform = values.platform?.trim() || undefined;
			const raw = await store.listCollectionFolders({
				...readStoreOpts,
				...(platform ? {platform} : {}),
			});
			const platforms = Array.isArray(raw?.platforms) ? raw.platforms : [];
			const filtered = platform
				? platforms.filter(
						(p) => String(p?.platform ?? '').toLowerCase() === platform.toLowerCase(),
					)
				: platforms;
			const hasPerPlatformRecent = filtered.every((p) => Number.isFinite(p?.recentCount));
			const recentCount = platform
				? hasPerPlatformRecent
					? filtered.reduce((sum, p) => sum + Number(p.recentCount), 0)
					: platforms.length === filtered.length
						? (raw?.recentCount ?? 0)
						: 0
				: (raw?.recentCount ?? 0);
			const output = {
				platforms: filtered,
				totalItems: platform
					? filtered.reduce((sum, p) => sum + (Number(p?.totalItems) || 0), 0)
					: (raw?.totalItems ?? filtered.reduce((sum, p) => sum + (Number(p?.totalItems) || 0), 0)),
				recentCount,
			};
			emit(human ? formatCollectionsList(output) : JSON.stringify(output, null, 2));
			return output;
		}

		case 'search': {
			const limit = parseOptionalInt(values.limit, 'limit', {min: 1, max: 500}) ?? 20;
			const offset = parseOptionalInt(values.offset, 'offset', {min: 0, max: 100_000});
			const filters = {
				...(arg1 ? {query: arg1} : {}),
				...(values.platform ? {platform: values.platform.trim()} : {}),
				...(values.folder ? {folder: values.folder.trim()} : {}),
				...(values['folder-key'] ? {folderKey: values['folder-key'].trim()} : {}),
				...(values.kind ? {kind: values.kind.trim()} : {}),
				...(values.tag ? {tag: values.tag.trim()} : {}),
				...(values.recent ? {scope: 'recent'} : {}),
				...(values.archived ? {archivedOnly: true} : {}),
				limit,
				...(offset !== undefined ? {offset} : {}),
			};
			const output = await store.queryCollectionItems(filters, readStoreOpts);
			emit(human ? formatCollectionsSearch(output) : JSON.stringify(output, null, 2));
			return output;
		}

		case 'show': {
			if (!arg1) {
				throw problem('invalid_arguments', '用法: fetchy collections show <platform:id> [--json]');
			}
			const item = await store.getCollectionItem(arg1, readStoreOpts);
			if (!item) throw problem('not_found', `未找到收藏条目: ${arg1}`);
			emit(human ? formatCollectionDetail(item) : JSON.stringify(item, null, 2));
			return item;
		}

		case 'notes': {
			if (!arg1) {
				throw problem(
					'invalid_arguments',
					'用法: fetchy collections notes <platform:id> [--note <文本>] [--tags <a,b>]',
				);
			}
			if (values.note === undefined && values.tags === undefined) {
				throw problem('invalid_arguments', '请至少提供 --note 或 --tags 选项。');
			}
			const patch = {
				...(values.note !== undefined ? {userNotes: values.note} : {}),
				...(values.tags !== undefined ? {userTags: parseTagsFlag(values.tags)} : {}),
			};
			const updated = await store.updateCollectionItemNotes(arg1, patch, storeOpts);
			if (human) {
				emit(`✓ 已更新 ${arg1} 的笔记与标签`);
			} else {
				emit(JSON.stringify(updated, null, 2));
			}
			return updated;
		}

		case 'transcript': {
			if (!arg1) {
				throw problem(
					'invalid_arguments',
					'用法: fetchy collections transcript <platform:id> [--set-file <文件>|--set-text <文本>|--delete] [--json]',
				);
			}
			const hasWrite = values['set-file'] !== undefined || values['set-text'] !== undefined;
			if (values.delete && hasWrite) {
				throw problem('invalid_arguments', '不能同时使用 --delete 与 --set-file / --set-text。');
			}
			if (values['set-file'] !== undefined && values['set-text'] !== undefined) {
				throw problem('invalid_arguments', '不能同时使用 --set-file 与 --set-text。');
			}
			if (values.delete) {
				const result = await store.deleteCollectionItemTranscript(arg1, storeOpts);
				if (human) {
					emit(result.deleted ? `✓ 已删除 ${arg1} 的转写文本` : `未找到 ${arg1} 的转写文本`);
				} else {
					emit(JSON.stringify(result, null, 2));
				}
				return result;
			}
			if (hasWrite) {
				const base =
					values['set-file'] !== undefined
						? await readTranscriptFilePayload(values['set-file'])
						: {text: values['set-text'], segments: []};
				const durationSec = parseOptionalNumber(values.duration, 'duration', {min: 0});
				const payload = {
					...base,
					...(values.language !== undefined ? {language: values.language} : {}),
					...(values.method !== undefined ? {method: values.method} : {}),
					...(values.model !== undefined ? {modelId: values.model} : {}),
					...(durationSec !== undefined ? {durationSec} : {}),
				};
				const saved = await store.saveCollectionItemTranscript(arg1, payload, storeOpts);
				const output = {key: arg1, ...saved};
				if (human) {
					emit(`✓ 已保存 ${arg1} 的转写文本（${saved.text.length} 字符）`);
				} else {
					emit(JSON.stringify(output, null, 2));
				}
				return output;
			}
			const transcript = await store.getCollectionItemTranscript(arg1, readStoreOpts);
			if (!transcript) throw problem('not_found', `未找到 ${arg1} 的转写文本`);
			const output = {key: arg1, ...transcript};
			emit(human ? formatTranscriptDetail(arg1, transcript) : JSON.stringify(output, null, 2));
			return output;
		}

		case 'export': {
			if (arg1) throw problem('invalid_arguments', 'fetchy collections export 不接受位置参数。');
			if (values['include-transcripts'] && values['no-transcripts']) {
				throw problem(
					'invalid_arguments',
					'不能同时使用 --include-transcripts 与 --no-transcripts。',
				);
			}
			const limit = parseOptionalInt(values.limit, 'limit', {min: 1, max: 100_000});
			const snapshot = await store.exportCollectionsSnapshot({
				...readStoreOpts,
				...(values.platform ? {platform: values.platform.trim()} : {}),
				...(limit !== undefined ? {limit} : {}),
				includeWorks: Boolean(values['include-works']),
				includeTranscripts: values['no-transcripts'] ? false : true,
			});
			if (values.out) {
				const outPath = await writeFileAtomically(
					values.out,
					JSON.stringify(snapshot, null, 2) + '\n',
				);
				const summary = {
					ok: true,
					out: outPath,
					schemaVersion: snapshot.schemaVersion,
					exportedAt: snapshot.exportedAt,
					platforms: snapshot.platforms.length,
					items: snapshot.items.length,
					works: snapshot.works.length,
				};
				if (human) {
					emit(
						`✓ 已导出收藏快照至 ${outPath}（${summary.items} 条收藏，${summary.works} 条归档作品）`,
					);
				} else {
					emit(JSON.stringify(summary, null, 2));
				}
				return summary;
			}
			emit(JSON.stringify(snapshot, null, 2));
			return snapshot;
		}

		case 'status': {
			if (arg1) throw problem('invalid_arguments', 'fetchy collections status 不接受位置参数。');
			const output = await store.getSyncStatus(readStoreOpts);
			emit(human ? formatSyncStatus(output) : JSON.stringify(output, null, 2));
			return output;
		}

		case 'sync': {
			const target = (arg1 || 'bilibili').toLowerCase();
			if (target !== 'bilibili' && target !== 'youtube') {
				throw problem(
					'unsupported_platform',
					'命令行收藏索引同步目前支持 bilibili 与 youtube。其他平台请在桌面端或浏览器扩展中同步。',
				);
			}
			const mode = values.mode === undefined ? 'incremental' : values.mode.trim().toLowerCase();
			if (mode !== 'incremental' && mode !== 'backfill') {
				throw problem('invalid_arguments', '--mode 必须为 incremental 或 backfill。');
			}
			const syncBase = {
				...storeOpts,
				mode,
				force: Boolean(values.force),
				...(signal ? {signal} : {}),
			};
			let output;
			if (target === 'youtube') {
				if (mode !== 'incremental') {
					throw problem(
						'invalid_arguments',
						'--mode backfill 不适用于 youtube，YouTube 播放列表同步固定拉取完整列表。',
					);
				}
				if (!values.playlist || !values.playlist.trim()) {
					throw problem(
						'invalid_arguments',
						'同步 YouTube 播放列表必须提供 --playlist <播放列表链接>。',
					);
				}
				const {parseYoutubePlaylistUrl} = await loadCollectionsModule();
				const {url: playlistUrl} = parseYoutubePlaylistUrl(values.playlist);
				const ytSyncBase = {
					...syncBase,
					playlistUrl,
					...(values['from-browser'] ? {fromBrowser: values['from-browser']} : {}),
				};
				if (values['cookies-file']) {
					output = await store.syncYoutubePlaylistCollections({
						...ytSyncBase,
						cookiesFile: values['cookies-file'],
					});
				} else if (customStore?.syncYoutubePlaylistCollections) {
					output = await store.syncYoutubePlaylistCollections(ytSyncBase);
				} else {
					output = await withSiteCookies(
						playlistUrl,
						(cookiesFile) =>
							store.syncYoutubePlaylistCollections({
								...ytSyncBase,
								...(cookiesFile ? {cookiesFile} : {}),
							}),
						{fromBrowser: values['from-browser']},
					);
				}
			} else {
				if (values.playlist !== undefined) {
					throw problem(
						'invalid_arguments',
						'--playlist 仅适用于 fetchy collections sync youtube。',
					);
				}
				if (values['cookies-file']) {
					output = await store.syncBilibiliCollections({
						...syncBase,
						cookiesFile: values['cookies-file'],
					});
				} else if (customStore?.syncBilibiliCollections) {
					output = await store.syncBilibiliCollections(syncBase);
				} else {
					output = await withSiteCookies(
						'https://www.bilibili.com/',
						(cookiesFile) =>
							store.syncBilibiliCollections({
								...syncBase,
								...(cookiesFile ? {cookiesFile} : {}),
							}),
						{fromBrowser: values['from-browser']},
					);
				}
			}
			const label = target === 'youtube' ? 'YouTube 播放列表' : 'B站收藏索引';
			if (output?.ok === false) {
				if (human) {
					const detail = output.message || output.reason || 'sync_failed';
					const prefix = output.circuitBroken
						? `✗ ${label}同步已熔断暂停`
						: output.inCooldown
							? `✗ ${label}同步处于冷却期`
							: `✗ ${label}同步未完成`;
					emit(`${prefix}（${detail}）`);
				} else {
					emit(JSON.stringify(output, null, 2));
				}
				process.exitCode = 1;
				return output;
			}
			if (human) {
				const synced = output?.syncedItems ?? output?.itemsSynced ?? output?.added ?? 0;
				emit(`✓ ${label}同步完成${Number.isFinite(synced) ? `（处理 ${synced} 条）` : ''}`);
			} else {
				emit(JSON.stringify(output, null, 2));
			}
			return output;
		}

		default:
			throw problem(
				'invalid_arguments',
				`未知 collections 子命令 "${sub}"。可选: list, search, show, notes, transcript, export, status, sync（加 --help 查看详情）。`,
			);
	}
}
