#!/usr/bin/env node
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {parseArgs} from 'node:util';
import {startMcpServer} from '../src/mcp/index.mjs';
import {problem} from '../src/library/storage.mjs';
import {printError} from './format.mjs';

export const MCP_HELP = `用法: fetchy mcp [--root <目录>] [-h|--help]

通过 stdio 启动 Fetchy 本地只读 MCP 服务器（JSON-RPC 2.0）。

提供工具（只读）:
  list_collections      列出已同步平台、同步状态与收藏夹
  search_collections    按关键词、平台、收藏夹、标签或离线状态检索收藏条目
  get_collection_item   按 key（platform:id）读取单条收藏详情、笔记与离线正文
  search_library        检索本机资料库中已归档的离线作品

选项:
  --root <目录>         指定资料库根目录
  -h, --help            显示此帮助`;

export async function runMcpCommand(args = process.argv.slice(2), options = {}) {
	const {values, positionals} = parseArgs({
		args,
		allowPositionals: true,
		strict: true,
		options: {
			root: {type: 'string'},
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
	return startMcpServer({
		...options,
		...(values.root ? {root: values.root} : {}),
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
