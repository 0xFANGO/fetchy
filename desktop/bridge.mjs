import {constants} from 'node:fs';
import {copyFile, link, mkdtemp, readFile, realpath, rm, stat} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';

let clientModule;
async function rpc(method, params = {}, options) {
	clientModule ??= await import('../native/client.mjs');
	return clientModule.requestNative(method, params, options);
}

async function readManifest(filename) {
	if (!filename || (await stat(filename)).size > 8 * 1024 * 1024) throw new Error();
	const manifest = JSON.parse(await readFile(filename, 'utf8'));
	if (manifest.version !== 1) throw new Error();
	const entries = [...(manifest.items ?? [])];
	for (const folder of manifest.folders ?? []) {
		const pages = folder.items !== undefined ? [{items: folder.items}] : (folder.pages ?? []);
		for (const page of pages) {
			for (const entry of page.items) {
				entry.platform ??= folder.platform;
				entries.push(entry);
			}
		}
	}
	if (entries.length > 5000) throw new Error();
	return {manifest, entries};
}

// Only manifests explicitly selected in the desktop picker may refer to local files.
async function prepareFromFile(manifest, entries, selected, folder) {
	const [{prepareLibraryTask}, {entryIdentity}] = await Promise.all([
		import('../src/library/index.mjs'),
		import('../src/library/content.mjs'),
	]);
	if (!entries.some((e) => e.attachments?.some((a) => a.url !== undefined)))
		return prepareLibraryTask(manifest, {sourceDir: folder, selected});
	const {stageAttachments} = await import('../native/library-bridge.mjs');
	const parent = await realpath(folder);
	const scratch = await mkdtemp(path.join(tmpdir(), 'fetchy-manifest-'));
	try {
		const selectedKeys = selected && new Set(selected);
		const included = selectedKeys
			? entries.filter((e) => selectedKeys.has(entryIdentity(e).key))
			: entries;
		let n = 0;
		const remote = [];
		for (const entry of included) {
			const attachments = [];
			for (const a of entry.attachments ?? []) {
				if (a.path === undefined) {
					if (a.url !== undefined) attachments.push(a);
					continue;
				}
				const source = a.path;
				delete a.path;
				delete a.url;
				if (typeof source !== 'string' || path.isAbsolute(source)) continue;
				let file;
				try {
					file = await realpath(path.resolve(parent, source));
				} catch (err) {
					if (['ENOENT', 'ENOTDIR'].includes(err.code)) continue;
					throw err;
				}
				if (!file.startsWith(parent + path.sep) || !(await stat(file)).isFile()) continue;
				const name = 'local-' + ++n + path.extname(file);
				const destination = path.join(scratch, name);
				try {
					await link(file, destination);
				} catch (error) {
					if (!['EXDEV', 'EPERM', 'ENOTSUP', 'EOPNOTSUPP', 'ENOSYS'].includes(error.code))
						throw error;
					await copyFile(file, destination, constants.COPYFILE_FICLONE | constants.COPYFILE_EXCL);
				}
				a.path = name;
			}
			remote.push({attachments});
		}
		await stageAttachments(remote, scratch);
		return await prepareLibraryTask(manifest, {sourceDir: scratch, selected});
	} finally {
		await rm(scratch, {recursive: true, force: true});
	}
}

async function readStdin(limit) {
	let payload = '';
	for await (const chunk of process.stdin) {
		payload += chunk;
		if (payload.length > limit) throw new Error();
	}
	return payload;
}

async function readOptionalJsonStdin(limit) {
	if (process.stdin.isTTY) return {};
	const raw = (await readStdin(limit)).trim();
	return raw ? JSON.parse(raw) : {};
}

try {
	const [command, ...args] = process.argv.slice(2);
	let result;
	switch (command) {
		case 'status':
			result = await rpc('status', {});
			break;
		case 'shutdown':
			result = await rpc('shutdown', args.includes('--force') ? {force: true} : {});
			break;
		case 'deps':
			result = await rpc('dependencies', {});
			break;
		case 'settings':
			result = await rpc('getSettings', {});
			break;
		case 'set-output-dir':
			if (!args[0])
				throw Object.assign(new Error('请提供有效的保存目录路径。'), {code: 'directory_invalid'});
			result = await rpc('saveSettings', {outputDir: args[0], source: 'desktop'});
			break;
		case 'inspect-output-dir':
			if (!args[0])
				throw Object.assign(new Error('请提供有效的保存目录路径。'), {code: 'directory_invalid'});
			result = await rpc('inspectOutputDir', {outputDir: args[0]});
			break;
		case 'change-output-dir': {
			const body = await readOptionalJsonStdin(64 * 1024);
			const dir = args[0] || body.outputDir;
			const mode = args[1] || body.mode || 'keep';
			if (!dir)
				throw Object.assign(new Error('请提供有效的保存目录路径。'), {code: 'directory_invalid'});
			result = await rpc(
				'changeOutputDir',
				{outputDir: dir, mode, source: 'desktop'},
				{timeoutMs: 5 * 60_000},
			);
			break;
		}
		case 'folders':
			result = await rpc('libraryFolders', {});
			break;
		case 'folder-create':
			result = await rpc('libraryFolderCreate', JSON.parse(await readStdin(64 * 1024)));
			break;
		case 'folder-rename':
			result = await rpc('libraryFolderRename', JSON.parse(await readStdin(64 * 1024)));
			break;
		case 'folder-delete':
			result = await rpc('libraryFolderDelete', JSON.parse(await readStdin(64 * 1024)));
			break;
		case 'move-works':
			result = await rpc('libraryMoveWorks', JSON.parse(await readStdin(1024 * 1024)));
			break;
		case 'downloads':
			result = await rpc('libraryDownloads', {});
			break;
		case 'download-url':
			result = await rpc('libraryDownloadUrl', JSON.parse(await readStdin(64 * 1024)));
			break;
		case 'cancel-item':
			result = await rpc('libraryCancelItem', {
				id: args[0],
				taskId: args[1] || '',
				key: args[2] || '',
			});
			break;
		case 'dismiss-failed': {
			const raw = await readStdin(1024 ** 2);
			const keys = raw.trim() ? JSON.parse(raw) : [];
			result = await rpc('libraryDismissFailed', {keys});
			break;
		}
		case 'tasks':
			result = await rpc('libraryTasks', {offset: Number(args[0]) || 0});
			break;
		case 'search': {
			const [query, platform, folder, topic, offset, kind, limit, sort, localFolder] = args;
			const parsedLimit = Number(limit);
			result = await rpc('librarySearch', {
				filters: {
					query,
					platform,
					folder,
					topic,
					kind,
					...(localFolder ? {localFolder} : {}),
				},
				offset: Number(offset) || 0,
				...(Number.isFinite(parsedLimit) && parsedLimit > 0 ? {limit: parsedLimit} : {}),
				...(sort ? {sort} : {}),
				paginated: true,
			});
			break;
		}
		case 'stats':
			result = await rpc('libraryStats', {});
			break;
		case 'remove':
			// Keys on stdin; the app moves the returned files to the Trash.
			result = await rpc('libraryRemove', {keys: JSON.parse(await readStdin(1024 ** 2))});
			break;
		case 'rename':
			result = await rpc('libraryRename', {
				key: args[0],
				title: await readStdin(8192),
			});
			break;
		case 'retry':
		case 'resume':
			result = await rpc(command === 'retry' ? 'libraryRetry' : 'libraryResume', {
				id: args[0],
				...(command === 'retry' && args.length > 1 ? {selected: args.slice(1)} : {}),
			});
			break;
		case 'task':
			result = await rpc('libraryTask', {
				id: args[0],
				offset: Number(args[1]) || 0,
				problems: args[2] === 'failed' ? 'failed' : args[2] === 'problems',
			});
			break;
		case 'site': {
			// The app opens each site with its own WebKit store; Node owns the site rules.
			const {findAccount} = await import('../bin/accounts.mjs');
			const {site, label, url, profile, hosts, session} = await findAccount(args[0]);
			result = {site, label, url, profile, hosts, session: session ?? []};
			break;
		}
		case 'account-add': {
			const {addAccount} = await import('../bin/accounts.mjs');
			const {site, label, url} = await addAccount(args[0]);
			result = {site, label, url};
			break;
		}
		case 'import-cookies': {
			const {importBrowserCookies} = await import('../bin/accounts.mjs');
			if (args.includes('--inline')) {
				let captured = null;
				result = await importBrowserCookies(args[0], args[1] || 'chrome', {
					writeCookies: async (account, cookies) => {
						captured = {profile: account.profile, hosts: account.hosts, cookies};
					},
					readCookies: async () => captured?.cookies ?? [],
				});
				result = {...result, ...captured};
			} else {
				result = await importBrowserCookies(args[0], args[1] || 'chrome');
			}
			break;
		}
		case 'start': {
			// {manifest, selected, feed, subfolder} from the app's side column.
			const payload = JSON.parse(await readStdin(48 * 1024 ** 2));
			const {submitArchive} = await import('../extension/archive-rpc.mjs');
			result = await submitArchive(
				payload.manifest,
				payload.selected,
				null,
				(method, params) =>
					rpc(
						method,
						method === 'libraryStart' && payload.subfolder
							? {...params, subfolder: payload.subfolder}
							: params,
						{timeoutMs: 15 * 60_000},
					),
				{feed: payload.feed === true},
			);
			break;
		}
		case 'page':
			result = await rpc('libraryPage', JSON.parse(await readStdin(1024 ** 2)));
			break;
		case 'feed-end':
			result = await rpc('libraryFeed', {id: args[0], active: false});
			break;
		case 'web-save':
			result = await rpc('webSave', {url: args[0]}, {timeoutMs: 31 * 60_000});
			break;
		case 'preview': {
			const {entryIdentity} = await import('../src/library/content.mjs');
			const {entries} = await readManifest(args[0]);
			const items = new Map();
			for (const entry of entries) {
				if (typeof entry.platform !== 'string' || typeof entry.id !== 'string') throw new Error();
				const {key} = entryIdentity(entry);
				if (!items.has(key))
					items.set(key, {
						key,
						title: String(entry.title || entry.body || entry.id).slice(0, 160),
						platform: entry.platform,
					});
			}
			result = [...items.values()];
			break;
		}
		case 'import': {
			const file = path.resolve(args[0]);
			const {manifest, entries} = await readManifest(file);
			const payload = await readStdin(1024 ** 2);
			const selected = payload ? JSON.parse(payload) : undefined;
			if (entries.some((entry) => entry.attachments?.some((a) => a.path !== undefined))) {
				const task = await prepareFromFile(manifest, entries, selected, path.dirname(file));
				result = await rpc('libraryResume', {id: task.id});
			} else {
				const {submitArchive} = await import('../extension/archive-rpc.mjs');
				result = await submitArchive(manifest, selected, null, (method, params) =>
					rpc(method, params, {timeoutMs: 15 * 60_000}),
				);
			}
			break;
		}
		case 'collections-list':
			result = await rpc('collectionsList', await readOptionalJsonStdin(64 * 1024));
			break;
		case 'collections-query': {
			const body = await readOptionalJsonStdin(256 * 1024);
			const [query, platform, folderKey, kind, scope, offset, limit, sort] = args;
			const parsedOffset = Number(offset);
			const parsedLimit = Number(limit);
			result = await rpc('collectionsQuery', {
				...(query !== undefined && query !== '' ? {query} : {}),
				...(platform !== undefined && platform !== '' ? {platform} : {}),
				...(folderKey !== undefined && folderKey !== '' ? {folderKey} : {}),
				...(kind !== undefined && kind !== '' ? {kind} : {}),
				...(scope !== undefined && scope !== '' ? {scope} : {}),
				...(Number.isFinite(parsedOffset) && parsedOffset >= 0 ? {offset: parsedOffset} : {}),
				...(Number.isFinite(parsedLimit) && parsedLimit > 0 ? {limit: parsedLimit} : {}),
				...(sort !== undefined && sort !== '' ? {sort} : {}),
				...body,
			});
			break;
		}
		case 'collections-get': {
			const body = await readOptionalJsonStdin(64 * 1024);
			result = await rpc('collectionsGet', {key: args[0] || body.key});
			break;
		}
		case 'collections-notes': {
			const body = await readOptionalJsonStdin(1024 * 1024);
			result = await rpc('collectionsUpdateNotes', {
				...body,
				...(args[0] ? {key: args[0]} : {}),
			});
			break;
		}
		case 'collections-sync-bilibili': {
			const body = await readOptionalJsonStdin(64 * 1024);
			result = await rpc(
				'collectionsSyncBilibili',
				{
					...body,
					...(args.includes('--force') ? {force: true} : {}),
				},
				{timeoutMs: 5 * 60_000},
			);
			break;
		}
		case 'collections-ingest':
			result = await rpc('collectionsIngestPage', JSON.parse(await readStdin(16 * 1024 * 1024)));
			break;
		case 'collections-status':
			result = await rpc('collectionsSyncStatus', await readOptionalJsonStdin(64 * 1024));
			break;
		case 'collections-fail': {
			const body = await readOptionalJsonStdin(64 * 1024);
			result = await rpc('collectionsRecordFailure', {
				...body,
				...(args[0] ? {platform: args[0]} : {}),
				...(args[1] ? {reason: args[1]} : {}),
				...(args[2] ? {message: args[2]} : {}),
			});
			break;
		}
		case 'collections-reset': {
			const body = await readOptionalJsonStdin(64 * 1024);
			result = await rpc('collectionsResetStatus', {
				platform: args[0] || body.platform,
			});
			break;
		}
		case 'collections-download': {
			const body = await readOptionalJsonStdin(64 * 1024);
			result = await rpc('collectionsDownloadItem', {
				key: args[0] || body.key,
			});
			break;
		}
		default:
			throw new Error();
	}
	console.log(JSON.stringify(result));
} catch (error) {
	const known = typeof error?.code === 'string' && !error.code.startsWith('ERR_') && error.message;
	console.error(
		JSON.stringify({
			error: {
				code: error?.code ?? 'unavailable',
				message: known ? error.message : '无法读取收藏任务或清单，请检查服务和清单格式后重试。',
			},
		}),
	);
	process.exitCode = 1;
}
