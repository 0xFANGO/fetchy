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
  fetchy folders <站点>                  列出收藏夹（目前支持 bilibili）
  fetchy sync <收藏夹链接>                保存整个收藏夹
  fetchy list                            已保存的作品
  fetchy search <关键词>
  fetchy retry [任务ID]                   重试失败和缺项的条目，默认最近一个任务

诊断与输出
  fetchy doctor                          检查依赖、CLI、桌面端与本机浏览器状态
  fetchy --version                       查看版本号

终端交互默认输出可读摘要与进度，管道或加 --json 输出原始 JSON；Ctrl+C 取消。
fetchy help all 查看旧命令和全部选项。`;

const HELP_ALL = `更多选项与旧命令（保持兼容）

get / info 选项
  -o, --output <目录>             另存一份到指定目录
  --audio                         只提取音频（.m4a）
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

旧命令（保持兼容）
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

async function printVersion() {
	const pkg = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'));
	console.log(`fetchy ${pkg.version}`);
}

async function legacy() {
	const {values, positionals} = parseArgs({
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
			help: {type: 'boolean'},
		},
	});
	if (values.help) {
		console.log(HELP + '\n\n' + HELP_ALL);
		process.exit(0);
	}
	const [action, input] = positionals;
	if (!['resolve', 'download'].includes(action) || !input || positionals.length !== 2)
		throw Object.assign(new Error(HELP), {code: 'invalid_arguments'});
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
		},
	});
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
		options: {json: {type: 'boolean'}},
	});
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
		},
	});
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
	console.log(JSON.stringify(await desktop.login(target), null, 2));
}

const looksLikeLink = (value) => /https?:\/\/|^[\w-]+(?:\.[\w-]+)+\//i.test(value ?? '');
const rawArgs = process.argv.slice(2);
const jsonFlag = rawArgs.includes('--json');

try {
	const [action, ...args] = rawArgs;
	const print = (value) => console.log(JSON.stringify(value, null, 2));
	if (!action || ['-h', '--help'].includes(action) || (action === 'help' && !args.length))
		console.log(HELP);
	else if (['-v', '-V', '--version'].includes(action)) await printVersion();
	else if (action === 'help') console.log(HELP_ALL);
	else if (action === 'doctor') {
		globalThis.__FETCHY_DOCTOR_NO_AUTORUN__ = true;
		await (await import('../scripts/doctor.mjs')).runDoctor({json: args.includes('--json')});
	} else if (action === 'auth') await runAuthCommand(args);
	else if (action === 'accounts') await runAccountsCommand(args);
	else if (action === 'login') await runLoginCommand(args);
	else if (['get', 'info', 'batch'].includes(action))
		await (await import('./get.mjs')).runGetCommand(action, args);
	else if (action === 'library') await (await import('./library.mjs')).runLibraryCommand(args);
	else if (['list', 'search', 'retry', 'folders', 'sync'].includes(action))
		await (await import('./library.mjs')).runShortCommand(action, args);
	else if (['logout', 'browse'].includes(action)) {
		if (args.length !== 1)
			throw Object.assign(new Error('请提供一个站点名称或链接。'), {code: 'invalid_arguments'});
		const desktop = await import('./desktop.mjs');
		print(await desktop[action](args[0]));
	} else if (['resolve', 'download'].includes(action)) await legacy();
	else if (action.startsWith('-')) {
		if (args.includes('resolve') || args.includes('download')) await legacy();
		else await (await import('./get.mjs')).runGetCommand('get', [action, ...args]);
	} else if (looksLikeLink(action) || args.some((a) => /https?:\/\//i.test(a)))
		await (await import('./get.mjs')).runGetCommand('get', [action, ...args]);
	else throw Object.assign(new Error(HELP), {code: 'invalid_arguments'});
} catch (error) {
	printError(error, {json: jsonFlag});
	process.exitCode = 1;
}
