#!/usr/bin/env node
import {readFile} from 'node:fs/promises';
import {parseArgs} from 'node:util';
import {resolveVideo, downloadVideo} from '../src/index.mjs';
import {formatAccountsReport, formatImportResult, isHumanOutput, printError} from './format.mjs';

const HELP = `Fetchy — 把作品保存到本机资料库

保存
  fetchy <链接或分享文案>                  保存到资料库，同 fetchy get
  fetchy get <链接> [-o 目录] [--audio]   另存一份到目录；--audio 只要音频
  fetchy get <链接> [-b <浏览器>]         临时继承指定浏览器登录态（如 ego、chrome）
  fetchy get -i <文件>                   每行一个链接，逐条输出 JSON
  fetchy info <链接>                     查看来源和可用格式

登录与会话继承
  fetchy auth                            查看默认登录态来源、各站状态与本机浏览器
  fetchy auth import [站点|all] [--from <浏览器>]  从本机浏览器导入登录态到 Fetchy
  fetchy auth use <浏览器|desktop>        设置 CLI 默认继承的登录态来源
  fetchy login <站点> [--from <浏览器>]   在桌面端登录，或直接从本机浏览器导入
  fetchy logout <站点>
  fetchy accounts                        各站登录状态

收藏夹与资料库
  fetchy collections <子命令>             检索、转写、导出与同步跨平台收藏索引（list/search/show/notes/transcript/export/status/sync）
  fetchy folders <站点>                  列出收藏夹（目前支持 bilibili）
  fetchy sync <收藏夹链接>                保存整个收藏夹
  fetchy list                            已保存的作品
  fetchy search <关键词>
  fetchy retry [任务ID]                   重试失败和缺项的条目，默认最近一个任务

诊断、MCP 与输出
  fetchy mcp                             启动本地只读 MCP 服务器（stdio JSON-RPC 2.0）
  fetchy doctor                          检查依赖、CLI、桌面端与本机浏览器状态
  fetchy --version                       查看版本号

终端交互默认输出可读摘要与进度，管道或加 --json 输出原始 JSON；Ctrl+C 取消。
fetchy help all 查看旧命令和全部选项。`;

const HELP_ALL = `更多选项与旧命令（保持兼容）

get / info 选项
  -o, --output <目录>             另存一份到指定目录
  --audio                         只提取音频（.m4a）
  --subtitles                     同时下载可用字幕（.vtt / .srt）
  --subtitle-langs <语言列表>     字幕语言代码（默认 zh-Hans,zh-Hant,zh,en.*,en）
  -b, --from-browser <浏览器>     临时继承本机浏览器登录态，支持 <浏览器>:<配置目录>
                                  支持: ego, chrome, arc, safari, firefox, edge, brave, chromium, vivaldi, opera
  --no-cookies                    忽略登录态，以匿名方式访问
  --max-height <像素>             实际帧高度上限（竖屏 1080×1920 的高度为 1920）
  --transport auto|hls            YouTube 可显式选 HLS
  --timeout-ms <毫秒>             下载默认 30 分钟
  --cookies-file <文件>           显式提供 Netscape Cookie 文件
  --json                          始终输出原始 JSON

环境变量
  FETCHY_COOKIES_FROM_BROWSER     设置默认继承的本机浏览器（如 ego 或 chrome:Profile 1）
  FETCHY_LIBRARY_DIR              覆盖本机资料库存储目录

旧命令与进阶入口（保持兼容）
  fetchy collections list|search|show|notes|transcript|export|status|sync
  fetchy mcp [--root <目录>] [--allow-write] [--allow-download]
  fetchy batch -i <文件或 ->               同 fetchy get -i
  fetchy browse <URL>                      在桌面端内置浏览器打开
  fetchy library tasks|task|search|export|folders|page|import|sync|resume|retry
  fetchy resolve '<视频链接>' [选项]
  fetchy download '<视频链接>' [选项]

resolve / download 选项
  --engine auto|yt-dlp           默认 auto；命令行全部平台使用 yt-dlp
  --output <目录>                 默认 ./downloads
  --max-height <像素>             实际帧高度上限
  --transport auto|hls            YouTube 可显式选 HLS
  --timeout-ms <毫秒>             下载默认 30 分钟
  --cookies-file <文件>           可选的显式 Cookie 文件
  -b, --from-browser <浏览器>     临时继承本机浏览器登录态
  --no-cookies                    匿名访问，不继承登录态

分享链接的 t= 只记录定位时间，默认下载整片。`;

const AUTH_HELP = `用法:
  fetchy auth [status] [--json]                    查看默认登录态来源、各站状态与本机浏览器
  fetchy auth import [站点|all] [-f|--from <浏览器>] [--json]  从本机浏览器导入登录态到 Fetchy
  fetchy auth use <浏览器|desktop> [--json]         设置 CLI 默认继承的登录态来源

选项:
  -f, --from <浏览器>   指定导入来源浏览器（如 ego、chrome、chrome:Profile 1、safari）
  --json                始终输出原始 JSON
  -h, --help            显示此帮助`;

const ACCOUNTS_HELP = `用法: fetchy accounts [--json] [-h|--help]

列出内置与自定义站点的登录状态。

选项:
  --json       输出 JSON 数组
  -h, --help   显示此帮助`;

const LOGIN_HELP = `用法: fetchy login <站点或链接> [-f|--from <浏览器>] [--json] [-h|--help]

在 Fetchy 桌面端内置浏览器打开站点登录页，或直接从本机浏览器导入登录态。

选项:
  -f, --from <浏览器>   不打开桌面端，直接从本机浏览器导入该站登录态
  --json                始终输出原始 JSON
  -h, --help            显示此帮助`;

const LOGOUT_HELP = `用法: fetchy logout <站点或链接> [--json] [-h|--help]

清除 Fetchy 桌面端内置浏览器中该站点的会话与登录记录。

选项:
  --json       始终输出原始 JSON
  -h, --help   显示此帮助`;

const BROWSE_HELP = `用法: fetchy browse <HTTPS链接> [--json] [-h|--help]

在 Fetchy 桌面端内置浏览器中打开指定网页。

选项:
  --json       始终输出原始 JSON
  -h, --help   显示此帮助`;

const SUBCOMMANDS = new Set([
	'get',
	'info',
	'batch',
	'auth',
	'accounts',
	'login',
	'logout',
	'browse',
	'doctor',
	'list',
	'search',
	'retry',
	'folders',
	'sync',
	'collections',
	'mcp',
	'library',
	'resolve',
	'download',
	'help',
]);

// Flags across CLI commands that consume a separate next argument when written without `=`.
const VALUE_FLAGS = new Set([
	'-i',
	'--input',
	'-o',
	'--output',
	'-b',
	'--from-browser',
	'-f',
	'--from',
	'--max-height',
	'--subtitle-langs',
	'--playlist',
	'--cookies-file',
	'--timeout-ms',
	'--transport',
	'--engine',
	'--root',
	'--platform',
	'--folder',
	'--folder-key',
	'--kind',
	'--tag',
	'--limit',
	'--offset',
	'--note',
	'--tags',
	'--set-file',
	'--set-text',
	'--language',
	'--method',
	'--model',
	'--duration',
	'--out',
	'--mode',
	'--topic',
	'--select',
	'--query',
	'--page',
]);

function findFirstPositional(argv) {
	for (let i = 0; i < argv.length; i++) {
		const token = argv[i];
		if (token === '--') {
			return i + 1 < argv.length ? {index: i + 1, token: argv[i + 1]} : null;
		}
		if (token.startsWith('-') && token !== '-') {
			if (VALUE_FLAGS.has(token)) {
				i += 1;
			}
			continue;
		}
		return {index: i, token};
	}
	return null;
}

function extractErrorContext(argv) {
	let fromBrowser;
	let input;
	for (let i = 0; i < argv.length; i++) {
		const token = argv[i];
		if (token === '-b' || token === '--from-browser') {
			fromBrowser = argv[i + 1];
			i += 1;
			continue;
		}
		if (token.startsWith('--from-browser=')) {
			fromBrowser = token.slice('--from-browser='.length);
			continue;
		}
		if (token.startsWith('-')) {
			if (VALUE_FLAGS.has(token)) i += 1;
			continue;
		}
		if (!SUBCOMMANDS.has(token) && !input) input = token;
	}
	return {fromBrowser, input};
}

async function printVersion() {
	const pkg = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'));
	console.log(`fetchy ${pkg.version}`);
}

async function legacy(args = process.argv.slice(2)) {
	const {values, positionals} = parseArgs({
		args,
		allowPositionals: true,
		strict: true,
		options: {
			engine: {type: 'string'},
			output: {type: 'string'},
			'max-height': {type: 'string'},
			transport: {type: 'string'},
			'timeout-ms': {type: 'string'},
			'cookies-file': {type: 'string'},
			'from-browser': {type: 'string', short: 'b'},
			'no-cookies': {type: 'boolean'},
			json: {type: 'boolean'},
			help: {type: 'boolean', short: 'h'},
		},
	});
	if (values.help) {
		console.log(HELP + '\n\n' + HELP_ALL);
		return;
	}
	const [action, input] = positionals;
	if (!['resolve', 'download'].includes(action) || !input || positionals.length !== 2)
		throw Object.assign(new Error(`用法: fetchy ${action || 'resolve'} '<视频链接>' [选项]`), {
			code: 'invalid_arguments',
		});
	if (values['cookies-file'] && (values['from-browser'] || values['no-cookies']))
		throw Object.assign(
			new Error('不能同时使用 --cookies-file 与 --from-browser / --no-cookies。'),
			{code: 'invalid_arguments'},
		);
	if (values['from-browser'] && values['no-cookies'])
		throw Object.assign(new Error('不能同时使用 --from-browser 与 --no-cookies。'), {
			code: 'invalid_arguments',
		});
	const controller = new AbortController();
	process.once('SIGINT', () => controller.abort());
	const options = {
		engine: values.engine,
		outputDir: values.output,
		maxHeight: values['max-height'] === undefined ? undefined : Number(values['max-height']),
		transport: values.transport,
		timeoutMs: values['timeout-ms'] === undefined ? undefined : Number(values['timeout-ms']),
		signal: controller.signal,
		onProgress: (p) => process.stderr.write(JSON.stringify(p) + '\n'),
	};
	const run = (cookiesFile) =>
		(action === 'resolve' ? resolveVideo : downloadVideo)(
			input,
			cookiesFile ? {...options, cookiesFile} : options,
		);
	let result;
	if (values['no-cookies']) {
		result = await run(undefined);
	} else if (values['cookies-file']) {
		result = await run(values['cookies-file']);
	} else {
		const {withSiteCookies} = await import('./accounts.mjs');
		result = await withSiteCookies(input, run, {fromBrowser: values['from-browser']});
	}
	console.log(JSON.stringify(result, null, 2));
}

async function runAuthCommand(args) {
	const {values, positionals} = parseArgs({
		args,
		allowPositionals: true,
		strict: true,
		options: {
			from: {type: 'string', short: 'f'},
			json: {type: 'boolean'},
			help: {type: 'boolean', short: 'h'},
		},
	});
	if (values.help) {
		console.log(AUTH_HELP);
		return;
	}
	const accounts = await import('./accounts.mjs');
	const sub = positionals[0] || 'status';
	if (sub === 'status') {
		if (positionals.length > 1)
			throw Object.assign(new Error('用法: fetchy auth [status] [--json]'), {
				code: 'invalid_arguments',
			});
		const [rows, cookieSource, detectedBrowsers] = await Promise.all([
			accounts.listAccounts(),
			accounts.getCookieSource(),
			accounts.detectLocalBrowsers(),
		]);
		if (isHumanOutput(values.json)) {
			console.log(formatAccountsReport({rows, cookieSource, detectedBrowsers}));
		} else {
			console.log(JSON.stringify({cookieSource, detectedBrowsers, accounts: rows}, null, 2));
		}
		return;
	}
	if (sub === 'import') {
		const target = positionals[1] || 'all';
		if (positionals.length > 2)
			throw Object.assign(new Error('用法: fetchy auth import [站点|all] [--from <浏览器>]'), {
				code: 'invalid_arguments',
			});
		let browser = values.from;
		if (!browser) {
			const configured = await accounts.getCookieSource();
			if (configured.browser) {
				browser = configured.browser;
			} else {
				const detected = await accounts.detectLocalBrowsers();
				browser = detected[0]?.id || 'chrome';
			}
		}
		const result = await accounts.importBrowserCookies(target, browser);
		if (isHumanOutput(values.json)) {
			console.log(formatImportResult(result));
		} else {
			console.log(JSON.stringify(result, null, 2));
		}
		return;
	}
	if (sub === 'use') {
		const target = positionals[1];
		if (!target || positionals.length > 2)
			throw Object.assign(new Error('用法: fetchy auth use <浏览器|desktop>'), {
				code: 'invalid_arguments',
			});
		const updated = await accounts.setCookieSource(target);
		if (isHumanOutput(values.json)) {
			const desc = updated.browser ? `${updated.label} (${updated.browser})` : updated.label;
			console.log(`✓ 默认登录态来源已切换为: ${desc}`);
			if (updated.browser) {
				console.log(
					`  提示: 后续 fetchy 下载会自动继承 ${updated.label} 的登录态；如需切换回内置浏览器可运行 fetchy auth use desktop`,
				);
			}
		} else {
			console.log(JSON.stringify(updated, null, 2));
		}
		return;
	}
	throw Object.assign(
		new Error(
			'未知 auth 子命令。可用: fetchy auth [status] | fetchy auth import | fetchy auth use',
		),
		{code: 'invalid_arguments'},
	);
}

async function runAccountsCommand(args) {
	const {values, positionals} = parseArgs({
		args,
		allowPositionals: true,
		strict: true,
		options: {
			json: {type: 'boolean'},
			help: {type: 'boolean', short: 'h'},
		},
	});
	if (values.help) {
		console.log(ACCOUNTS_HELP);
		return;
	}
	if (positionals.length)
		throw Object.assign(new Error('fetchy accounts 不接受位置参数。'), {code: 'invalid_arguments'});
	const accounts = await import('./accounts.mjs');
	const rows = await accounts.listAccounts();
	if (isHumanOutput(values.json)) {
		const [cookieSource, detectedBrowsers] = await Promise.all([
			accounts.getCookieSource(),
			accounts.detectLocalBrowsers(),
		]);
		console.log(formatAccountsReport({rows, cookieSource, detectedBrowsers}));
	} else {
		// Preserve exact JSON array output for Fetchy.app and scripts.
		console.log(JSON.stringify(rows, null, 2));
	}
}

async function runLoginCommand(args) {
	const {values, positionals} = parseArgs({
		args,
		allowPositionals: true,
		strict: true,
		options: {
			from: {type: 'string', short: 'f'},
			json: {type: 'boolean'},
			help: {type: 'boolean', short: 'h'},
		},
	});
	if (values.help) {
		console.log(LOGIN_HELP);
		return;
	}
	const target = positionals[0];
	if (!target || positionals.length !== 1) {
		throw Object.assign(
			new Error(
				'请提供一个站点名称或链接（如 bilibili、youtube、douyin、xiaohongshu、x），或运行 fetchy auth import all --from <浏览器> 一键导入。',
			),
			{code: 'invalid_arguments'},
		);
	}
	if (values.from) {
		const accounts = await import('./accounts.mjs');
		const result = await accounts.importBrowserCookies(target, values.from);
		console.log(
			isHumanOutput(values.json) ? formatImportResult(result) : JSON.stringify(result, null, 2),
		);
		return;
	}
	const desktop = await import('./desktop.mjs');
	const result = await desktop.login(target);
	if (isHumanOutput(values.json)) {
		console.log(`✓ 已在 Fetchy 内置浏览器打开 ${result.site} 登录页: ${result.url}`);
	} else {
		console.log(JSON.stringify(result, null, 2));
	}
}

async function runDesktopAction(action, args) {
	const {values, positionals} = parseArgs({
		args,
		allowPositionals: true,
		strict: true,
		options: {
			json: {type: 'boolean'},
			help: {type: 'boolean', short: 'h'},
		},
	});
	if (values.help) {
		console.log(action === 'logout' ? LOGOUT_HELP : BROWSE_HELP);
		return;
	}
	const target = positionals[0];
	if (!target || positionals.length !== 1) {
		throw Object.assign(
			new Error(
				action === 'logout'
					? '请提供要退出登录的站点名称或链接（如 fetchy logout bilibili）。'
					: '请提供要在内置浏览器打开的 HTTPS 链接。',
			),
			{code: 'invalid_arguments'},
		);
	}
	const desktop = await import('./desktop.mjs');
	const result = await desktop[action](target);
	if (isHumanOutput(values.json)) {
		if (action === 'logout') {
			console.log(`✓ 已清除 ${result.site} (${result.origin}) 的 Fetchy 登录会话`);
		} else {
			console.log(`✓ 已在 Fetchy 内置浏览器打开: ${target}`);
		}
	} else {
		console.log(JSON.stringify(result, null, 2));
	}
}

async function dispatchSubcommand(action, subArgs, fullArgs) {
	if (action === 'help') {
		const topic = subArgs.find((a) => !a.startsWith('-'));
		if (!topic) {
			console.log(HELP);
		} else if (topic === 'all') {
			console.log(HELP_ALL);
		} else if (SUBCOMMANDS.has(topic) && topic !== 'help') {
			await dispatchSubcommand(topic, ['--help'], [topic, '--help']);
		} else {
			console.log(HELP_ALL);
		}
		return;
	}
	if (action === 'doctor') {
		globalThis.__FETCHY_DOCTOR_NO_AUTORUN__ = true;
		await (await import('../scripts/doctor.mjs')).runDoctorCli(subArgs);
		return;
	}
	if (action === 'auth') return runAuthCommand(subArgs);
	if (action === 'accounts') return runAccountsCommand(subArgs);
	if (action === 'login') return runLoginCommand(subArgs);
	if (['logout', 'browse'].includes(action)) return runDesktopAction(action, subArgs);
	if (['get', 'info', 'batch'].includes(action))
		return (await import('./get.mjs')).runGetCommand(action, subArgs);
	if (action === 'mcp') return (await import('./mcp.mjs')).runMcpCommand(subArgs);
	if (action === 'collections')
		return (await import('./collections.mjs')).runCollectionsCommand(subArgs);
	if (action === 'library') return (await import('./library.mjs')).runLibraryCommand(subArgs);
	if (['list', 'search', 'retry', 'folders', 'sync'].includes(action))
		return (await import('./library.mjs')).runShortCommand(action, subArgs);
	if (['resolve', 'download'].includes(action)) return legacy(fullArgs);
}

const looksLikeLink = (value) => /https?:\/\/|^[\w-]+(?:\.[\w-]+)+\//i.test(value ?? '');
const rawArgs = process.argv.slice(2);
const jsonFlag = rawArgs.includes('--json');

try {
	if (!rawArgs.length) {
		console.log(HELP);
	} else {
		const firstPos = findFirstPositional(rawArgs);
		if (!firstPos) {
			if (rawArgs.some((a) => a === '-h' || a === '--help')) {
				console.log(HELP);
			} else if (rawArgs.some((a) => a === '-v' || a === '-V' || a === '--version')) {
				await printVersion();
			} else {
				await (await import('./get.mjs')).runGetCommand('get', rawArgs);
			}
		} else if (SUBCOMMANDS.has(firstPos.token)) {
			const subArgs = [...rawArgs.slice(0, firstPos.index), ...rawArgs.slice(firstPos.index + 1)];
			await dispatchSubcommand(firstPos.token, subArgs, rawArgs);
		} else if (
			looksLikeLink(firstPos.token) ||
			rawArgs.slice(firstPos.index + 1).some((a) => !a.startsWith('-') && looksLikeLink(a))
		) {
			await (await import('./get.mjs')).runGetCommand('get', rawArgs);
		} else {
			throw Object.assign(
				new Error(`未知命令 "${firstPos.token}"。请运行 fetchy --help 查看可用命令。`),
				{code: 'invalid_arguments'},
			);
		}
	}
} catch (error) {
	printError(error, {json: jsonFlag, context: extractErrorContext(rawArgs)});
	process.exitCode = 1;
}
