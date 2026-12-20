import {parseArgs} from 'node:util';
import {problem} from '../src/library/storage.mjs';
import {siteForPlatform} from '../src/sites/index.mjs';
import {normalizeBrowserSpec, withSiteCookies} from './accounts.mjs';
import {isHumanOutput} from './format.mjs';

export const COLLECTIONS_HELP = `用法: fetchy collections <子命令> [参数] [选项]

子命令:
  list                              列出已同步平台、同步状态与收藏夹
  search [关键词]                    搜索已同步的跨平台收藏条目
  show <key>                        查看单条收藏详情、笔记与离线归档信息
  notes <key>                       更新单条收藏的笔记与标签
  status                            查看各平台收藏同步健康与冷却状态
  sync [bilibili]                   增量同步收藏夹索引（默认 bilibili）

选项:
  --platform <平台>                 按平台过滤（如 bilibili、xiaohongshu、douyin、x、youtube）
  --folder <名称或ID>                按收藏夹名称或 ID 过滤（search）
  --folder-key <platform:id>        按精确收藏夹键过滤（search）
  --kind <类型>                     按条目类型过滤（video / post / audio，search）
  --tag <标签>                      按用户标签过滤（search）
  --recent                          仅查看最近收藏（search）
  --archived                        仅查看已离线归档条目（search）
  --limit <数量>                    返回条数上限（search，默认 20）
  --offset <偏移>                   分页偏移量（search，默认 0）
  --note <文本>                     设置用户笔记（notes）
  --tags <a,b>                      设置用户标签，逗号分隔（notes）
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
		async getSyncStatus(options) {
			if (customStore?.getSyncStatus) return customStore.getSyncStatus(options);
			return (await loadCollectionsModule()).getSyncStatus(options);
		},
		async syncBilibiliCollections(options) {
			if (customStore?.syncBilibiliCollections) return customStore.syncBilibiliCollections(options);
			return (await loadCollectionsModule()).syncBilibiliCollections(options);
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

		case 'status': {
			if (arg1) throw problem('invalid_arguments', 'fetchy collections status 不接受位置参数。');
			const output = await store.getSyncStatus(readStoreOpts);
			emit(human ? formatSyncStatus(output) : JSON.stringify(output, null, 2));
			return output;
		}

		case 'sync': {
			const target = (arg1 || 'bilibili').toLowerCase();
			if (target !== 'bilibili') {
				throw problem(
					'unsupported_platform',
					'命令行收藏索引同步目前仅支持 bilibili。其他平台请在桌面端或浏览器扩展中同步。',
				);
			}
			const syncBase = {
				...storeOpts,
				force: Boolean(values.force),
				...(signal ? {signal} : {}),
			};
			let output;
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
			if (output?.ok === false) {
				if (human) {
					const detail = output.message || output.reason || 'sync_failed';
					const prefix = output.circuitBroken
						? '✗ B站收藏索引同步已熔断暂停'
						: output.inCooldown
							? '✗ B站收藏索引同步处于冷却期'
							: '✗ B站收藏索引同步未完成';
					emit(`${prefix}（${detail}）`);
				} else {
					emit(JSON.stringify(output, null, 2));
				}
				process.exitCode = 1;
				return output;
			}
			if (human) {
				const synced = output?.syncedItems ?? output?.itemsSynced ?? output?.added ?? 0;
				emit(`✓ B站收藏索引同步完成${Number.isFinite(synced) ? `（处理 ${synced} 条）` : ''}`);
			} else {
				emit(JSON.stringify(output, null, 2));
			}
			return output;
		}

		default:
			throw problem(
				'invalid_arguments',
				`未知 collections 子命令 "${sub}"。可选: list, search, show, notes, status, sync（加 --help 查看详情）。`,
			);
	}
}
