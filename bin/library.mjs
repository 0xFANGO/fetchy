import {readFile} from 'node:fs/promises';
import path from 'node:path';
import {parseArgs} from 'node:util';
import {
	bilibiliFolderId,
	discoverBilibiliFolders,
	exportLibrary,
	getLibraryTask,
	importLibrary,
	listLibraryTasks,
	prepareLibraryTask,
	readBilibiliPage,
	runLibraryTask,
	searchLibrary,
} from '../src/library/index.mjs';
import {problem} from '../src/library/storage.mjs';
import {captureWithSession} from './desktop.mjs';
import {fetchPostPage} from '../src/library/post-pages.mjs';
import {normalizeBrowserSpec, siteCookieHeader, withSiteCookies} from './accounts.mjs';
import {
	createProgress,
	formatFoldersResult,
	formatLibraryList,
	formatTaskResult,
	formatTasksList,
	isHumanOutput,
} from './format.mjs';

export const LIBRARY_HELP = `用法: fetchy library <子命令> [参数] [选项]

子命令:
  tasks                            列出所有资料库同步/导入任务
  task <任务ID>                    查看单个任务详情
  search [关键词]                  检索资料库条目
  export                           导出资料库清单 JSON
  folders bilibili                 列出 B站已创建的收藏夹
  page <收藏夹ID或链接> [--page N] 读取 B站收藏夹单页条目
  import <manifest.json|链接>      导入清单或收藏夹到资料库
  sync <收藏夹链接|bilibili>       同步单个或全部 B站收藏夹
  resume <任务ID>                  继续未完成的资料库任务
  retry <任务ID>                   重试任务中失败或部分完成的条目

选项:
  --select <platform:id>           仅导入或重试指定条目（可重复传入）
  -b, --from-browser <浏览器>      临时借用指定浏览器登录态
  --cookies-file <文件>            显式提供 Netscape Cookie 文件
  --root <目录>                    指定资料库根目录
  --platform <平台>                按平台过滤（search / export）
  --folder <收藏夹>                按收藏夹过滤（search / export）
  --topic <主题>                   按主题过滤（search / export）
  --query <关键词>                 按关键词过滤（search / export）
  --page <页码>                    分页页码（page 子命令，默认 1）
  --queue                          仅创建任务队列而不立即执行（import / sync）
  --json                           始终输出原始 JSON
  -h, --help                       显示此帮助`;

export const SHORT_LIBRARY_HELP = {
	list: `用法: fetchy list [--json] [-h|--help]

列出本机资料库中已保存的作品。

选项:
  --json       始终输出原始 JSON 数组
  -h, --help   显示此帮助`,
	search: `用法: fetchy search <关键词> [--json] [-h|--help]

在本机资料库中按标题、正文或作者检索已保存作品。

选项:
  --json       始终输出原始 JSON 数组
  -h, --help   显示此帮助`,
	retry: `用法: fetchy retry [任务ID] [-b <浏览器>] [--select <key>] [--json] [-h|--help]

重试资料库任务中失败或缺项的条目（省略任务ID时默认重试最近一个未完成任务）。

选项:
  -b, --from-browser <浏览器>   临时借用指定浏览器登录态（如 ego、chrome）
  --select <platform:id>        仅重试指定条目（可重复传入）
  --json                        始终输出原始 JSON
  -h, --help                    显示此帮助`,
	folders: `用法: fetchy folders <站点> [-b <浏览器>] [--json] [-h|--help]

列出账号下的收藏夹（目前命令行支持 bilibili）。

选项:
  -b, --from-browser <浏览器>   临时借用指定浏览器登录态
  --json                        始终输出原始 JSON
  -h, --help                    显示此帮助`,
	sync: `用法: fetchy sync <收藏夹链接|bilibili> [-b <浏览器>] [--select <key>] [--json] [-h|--help]

同步整个 B站收藏夹（或传入 bilibili 同步全部自建收藏夹）到本机资料库。

选项:
  -b, --from-browser <浏览器>   临时借用指定浏览器登录态
  --select <platform:id>        仅同步指定条目（可重复传入）
  --json                        始终输出原始 JSON
  -h, --help                    显示此帮助`,
};

// A worker in this process reads post pages itself, forwarding any explicit browser cookie source.
function makeWorkerOptions({fromBrowser} = {}) {
	return {
		readDetails: (item, {signal} = {}) =>
			fetchPostPage(item, {
				signal,
				cookieHeader: (url) => siteCookieHeader(url, {fromBrowser}),
				...(item.platform === 'x'
					? {capturePage: (url, opts) => captureWithSession(url, opts)}
					: {}),
			}),
		withSiteCookies: (input, action, opts = {}) =>
			withSiteCookies(input, action, {
				...opts,
				fromBrowser: opts.fromBrowser ?? fromBrowser,
			}),
	};
}

const brief = ({key, platform, title, author, status, filepath, folders}) => ({
	key,
	platform,
	title,
	author,
	status,
	folders: Array.isArray(folders) ? folders.map((f) => f.name) : [],
	filepath,
});

export async function runLibraryCommand(args, {signal} = {}) {
	const {values, positionals} = parseArgs({
		args,
		strict: true,
		allowPositionals: true,
		options: {
			root: {type: 'string'},
			platform: {type: 'string'},
			folder: {type: 'string'},
			topic: {type: 'string'},
			select: {type: 'string', multiple: true},
			'cookies-file': {type: 'string'},
			'from-browser': {type: 'string', short: 'b'},
			queue: {type: 'boolean'},
			query: {type: 'string'},
			page: {type: 'string'},
			json: {type: 'boolean'},
			help: {type: 'boolean', short: 'h'},
		},
	});
	if (values.help) {
		console.log(LIBRARY_HELP);
		return;
	}
	if (values['from-browser']) normalizeBrowserSpec(values['from-browser']);
	const [action, input, ...extra] = positionals;
	if (extra.length) throw problem('invalid_arguments', '参数过多，请运行 fetchy library --help。');
	const selectedList = values.select?.length
		? [
				...new Set(
					values.select
						.flatMap((entry) => entry.split(','))
						.map((entry) => entry.trim())
						.filter(Boolean),
				),
			]
		: undefined;
	const progress = createProgress({json: values.json});
	const options = {
		...makeWorkerOptions({fromBrowser: values['from-browser']}),
		signal,
		root: values.root,
		cookiesFile: values['cookies-file'],
		onProgress: (event) => progress.update(event),
	};
	const filters = {
		platform: values.platform,
		folder: values.folder,
		topic: values.topic,
		query: values.query,
	};
	let output;
	try {
		switch (action) {
			case 'tasks':
				output = await listLibraryTasks(options);
				break;
			case 'task':
				if (!input) throw problem('invalid_arguments', '请提供任务 ID。');
				output = await getLibraryTask(input, options);
				break;
			case 'search':
				output = await searchLibrary({...filters, query: input ?? filters.query}, options);
				break;
			case 'export':
				output = await exportLibrary(filters, options);
				break;
			case 'page': {
				const id = bilibiliFolderId(input);
				if (!id) throw problem('invalid_folder', '请提供有效的 B站收藏夹 ID 或链接。');
				output = await readBilibiliPage(id, Number(values.page ?? 1), options);
				break;
			}
			case 'folders':
				if (input !== 'bilibili')
					throw problem('invalid_arguments', '用法: fetchy library folders bilibili');
				output = await discoverBilibiliFolders(options);
				break;
			case 'resume':
			case 'retry':
				if (!input) throw problem('invalid_arguments', '请提供要继续或重试的任务 ID。');
				output = await runLibraryTask(input, {
					...options,
					selected: selectedList,
					retryFailed: action === 'retry',
				});
				break;
			case 'import':
			case 'sync': {
				if (!input)
					throw problem('invalid_arguments', '请提供本地 JSON 清单路径或 B站收藏夹链接。');
				const importOptions = {
					...options,
					selected: selectedList,
				};
				const id = bilibiliFolderId(input);
				let manifest;
				if (input === 'bilibili' && action === 'sync') {
					const result = await discoverBilibiliFolders(importOptions);
					manifest = {
						version: 1,
						folders: result.folders.map((f) => ({...f, source: {type: 'bilibili', id: f.id}})),
					};
					if (!result.complete)
						manifest.folders.push({
							id: 'undiscovered',
							platform: 'bilibili',
							name: 'Incomplete folder discovery',
							items: [],
							complete: false,
						});
				} else if (id)
					manifest = {
						version: 1,
						folders: [{id, platform: 'bilibili', source: {type: 'bilibili', id}}],
					};
				else {
					if (/^https?:\/\//i.test(input))
						throw problem(
							'invalid_arguments',
							'请提供受支持的 B站收藏夹链接或本地 JSON 清单文件。',
						);
					let data;
					try {
						data = await readFile(input, 'utf8');
					} catch {
						throw problem('invalid_manifest', '无法读取清单文件。');
					}
					try {
						manifest = JSON.parse(data);
					} catch {
						throw problem('invalid_manifest', '清单文件不是有效的 JSON。');
					}
					importOptions.sourceDir = path.dirname(path.resolve(input));
				}
				output = values.queue
					? await prepareLibraryTask(manifest, importOptions)
					: await importLibrary(manifest, importOptions);
				break;
			}
			default:
				throw problem(
					'invalid_arguments',
					'未知 library 子命令。可选: import, sync, resume, retry, tasks, task, search, export, folders, page（加 --help 查看详情）。',
				);
		}
	} finally {
		progress.clear();
	}

	if (isHumanOutput(values.json)) {
		if (action === 'folders') {
			console.log(formatFoldersResult(output));
		} else if (['import', 'sync', 'resume', 'retry', 'task'].includes(action)) {
			console.log(formatTaskResult(output, {action}));
		} else if (action === 'tasks') {
			console.log(formatTasksList(output));
		} else if (action === 'search') {
			console.log(formatLibraryList(output.map(brief)));
		} else {
			console.log(JSON.stringify(output, null, 2));
		}
	} else {
		console.log(JSON.stringify(output, null, 2));
	}

	if (
		['import', 'sync', 'resume', 'retry'].includes(action) &&
		['partial', 'failed', 'interrupted'].includes(output.status)
	)
		process.exitCode = 1;
	return output;
}

// Ctrl+C aborts the work instead of exiting at once, so a lent cookies file is still deleted.
async function cancellable(work) {
	const controller = new AbortController();
	const cancel = () => controller.abort();
	process.once('SIGINT', cancel);
	try {
		return await work(controller.signal);
	} catch (error) {
		if (!controller.signal.aborted) throw error;
		// Cancelled by the user: no error report, the shell's usual exit status.
		process.exitCode = 130;
	} finally {
		process.removeListener('SIGINT', cancel);
	}
}

/** The short commands on the help's first screen. */
export async function runShortCommand(action, args) {
	const {values, positionals} = parseArgs({
		args,
		strict: true,
		allowPositionals: true,
		options: {
			json: {type: 'boolean'},
			'from-browser': {type: 'string', short: 'b'},
			select: {type: 'string', multiple: true},
			help: {type: 'boolean', short: 'h'},
		},
	});
	if (values.help) {
		console.log(SHORT_LIBRARY_HELP[action] ?? LIBRARY_HELP);
		return;
	}
	if (values['from-browser']) normalizeBrowserSpec(values['from-browser']);
	const [input, ...extra] = positionals;
	if (extra.length)
		throw problem('invalid_arguments', `参数过多，请运行 fetchy ${action} --help 查看用法。`);
	const forwardedFlags = [
		...(values.json ? ['--json'] : []),
		...(values['from-browser'] ? ['--from-browser', values['from-browser']] : []),
		...(values.select ? values.select.flatMap((k) => ['--select', k]) : []),
	];
	switch (action) {
		case 'list': {
			if (input) throw problem('invalid_arguments', 'fetchy list 不接受位置参数。');
			const rows = (await searchLibrary({})).map(brief);
			console.log(
				isHumanOutput(values.json) ? formatLibraryList(rows) : JSON.stringify(rows, null, 2),
			);
			return;
		}
		case 'search': {
			if (!input) throw problem('invalid_arguments', '请提供搜索关键词。');
			const rows = (await searchLibrary({query: input})).map(brief);
			console.log(
				isHumanOutput(values.json) ? formatLibraryList(rows) : JSON.stringify(rows, null, 2),
			);
			return;
		}
		case 'retry': {
			let id = input;
			if (!id) {
				const recent = (await listLibraryTasks()).find((t) => t.counts.failed || t.counts.partial);
				if (!recent) throw problem('not_found', '没有需要重试的任务。');
				id = recent.id;
			}
			await cancellable((signal) => runLibraryCommand(['retry', id, ...forwardedFlags], {signal}));
			return;
		}
		case 'folders':
		case 'sync': {
			const bilibili =
				input === 'bilibili' || (action === 'sync' && Boolean(bilibiliFolderId(input ?? '')));
			if (!bilibili)
				throw problem(
					'unsupported_platform',
					action === 'folders'
						? '命令行目前只能列出 B站收藏夹。其他网站请在浏览器打开收藏夹，用 Fetchy 右侧栏读取。'
						: '命令行目前只能同步 B站收藏夹。其他网站请在浏览器打开收藏夹，用 Fetchy 右侧栏保存。',
				);
			await cancellable((signal) =>
				withSiteCookies(
					'https://www.bilibili.com/',
					(file) =>
						runLibraryCommand(
							[action, input, ...(file ? ['--cookies-file', file] : []), ...forwardedFlags],
							{signal},
						),
					{fromBrowser: values['from-browser']},
				),
			);
			return;
		}
	}
}
