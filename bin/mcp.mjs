#!/usr/bin/env node
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {parseArgs} from 'node:util';
import {startMcpServer} from '../src/mcp/index.mjs';
import {problem} from '../src/library/storage.mjs';
import {printError} from './format.mjs';

export const MCP_HELP = `用法: fetchy mcp [--root <目录>] [--allow-write] [--allow-download] [-h|--help]

通过 stdio 启动 Fetchy 本地 MCP 服务器（JSON-RPC 2.0，默认严格只读）。

默认工具（只读）:
  list_collections      列出已同步平台、同步状态与收藏夹
  search_collections    按关键词、平台、收藏夹、标签或离线状态检索收藏条目
  get_collection_item   按 key（platform:id）读取单条收藏详情、笔记、转写与离线正文
  get_item_transcript   按 key（platform:id）读取已保存的转写文本与时间戳片段
  search_library        检索本机资料库中已归档的离线作品

可选写工具（需显式 --allow-write）:
  update_collection_notes  更新收藏条目的笔记与标签
  save_item_transcript     保存或更新条目的转写文本

可选下载工具（需显式 --allow-download）:
  archive_item          下载并归档指定 URL 的媒体或图文到本机资料库

选项:
  --root <目录>         指定资料库根目录
  --allow-write         显式启用本地写入工具（默认关闭）
  --allow-download      显式启用下载归档工具（默认关闭）
  -h, --help            显示此帮助`;

async function archiveViaGetOne({url, audioOnly = false, fromBrowser}, options = {}) {
	if (fromBrowser) {
		const {normalizeBrowserSpec} = await import('./accounts.mjs');
		normalizeBrowserSpec(fromBrowser);
	}
	const {getOne} = await import('./get.mjs');
	const res = await getOne('get', url, {
		...(options.root ? {root: options.root} : {}),
		audio: Boolean(audioOnly),
		...(fromBrowser ? {fromBrowser} : {}),
	});
	return {
		platform: res.platform,
		id: res.id,
		key: res.platform && res.id ? `${res.platform}:${res.id}` : null,
		title: res.title ?? '',
		kind: res.kind ?? (audioOnly ? 'audio' : 'video'),
		filepath: res.filepath ?? null,
		offlinePage: res.offlinePage ?? null,
		taskId: res.taskId ?? null,
		status: res.status ?? 'added',
	};
}

export async function runMcpCommand(args = process.argv.slice(2), options = {}) {
	const {values, positionals} = parseArgs({
		args,
		allowPositionals: true,
		strict: true,
		options: {
			root: {type: 'string'},
			'allow-write': {type: 'boolean'},
			'allow-download': {type: 'boolean'},
			help: {type: 'boolean', short: 'h'},
		},
	});
	if (values.help) {
		console.log(MCP_HELP);
		return null;
	}
	if (positionals.length) {
		throw problem('invalid_arguments', 'fetchy mcp 不接受位置参数，请运行 fetchy mcp --help。');
	}
	const allowWrite = Boolean(values['allow-write'] || options.allowWrite);
	const allowDownload = Boolean(values['allow-download'] || options.allowDownload);
	return startMcpServer({
		...options,
		...(values.root ? {root: values.root} : {}),
		allowWrite,
		allowDownload,
		archiveItem: options.archiveItem ?? archiveViaGetOne,
	});
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
	try {
		await runMcpCommand(process.argv.slice(2));
	} catch (error) {
		printError(error, {json: true});
		process.exitCode = 1;
	}
}
