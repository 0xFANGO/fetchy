import {existsSync} from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {siteForHost, siteForPlatform} from '../src/sites/index.mjs';

const REPO_ROOT = fileURLToPath(new URL('../', import.meta.url));

export const isHumanOutput = (jsonFlag = false) => !jsonFlag && Boolean(process.stdout.isTTY);
export const isHumanStderr = (jsonFlag = false) => !jsonFlag && Boolean(process.stderr.isTTY);

const useColor = (stream) => Boolean(stream?.isTTY) && !process.env.NO_COLOR;
const paint = (stream, code, text) => (useColor(stream) ? `\x1b[${code}m${text}\x1b[0m` : text);
const green = (s, t) => paint(s, '32', t);
const yellow = (s, t) => paint(s, '33', t);
const red = (s, t) => paint(s, '31', t);
const cyan = (s, t) => paint(s, '36', t);
const dim = (s, t) => paint(s, '2', t);
const bold = (s, t) => paint(s, '1', t);

export function formatBytes(bytes) {
	if (!Number.isFinite(bytes) || bytes < 0) return '';
	if (bytes < 1024) return `${bytes} B`;
	if (bytes < 1024 ** 2) return `${(bytes / 1024).toFixed(1)} KB`;
	if (bytes < 1024 ** 3) return `${(bytes / 1024 ** 2).toFixed(1)} MB`;
	return `${(bytes / 1024 ** 3).toFixed(2)} GB`;
}

export function formatDuration(seconds) {
	if (!Number.isFinite(seconds) || seconds <= 0) return '';
	const total = Math.round(seconds);
	const h = Math.floor(total / 3600);
	const m = Math.floor((total % 3600) / 60);
	const s = total % 60;
	const pad = (n) => String(n).padStart(2, '0');
	return h > 0 ? `${h}:${pad(m)}:${pad(s)}` : `${pad(m)}:${pad(s)}`;
}

function platformLabel(platform) {
	return siteForPlatform(platform)?.label ?? platform ?? 'web';
}

export const STAGE_TEXT = {
	auth: '正在读取登录态…',
	resolving: '正在解析链接…',
	extracting: '正在通过内置浏览器读取页面媒体…',
	downloading: '正在下载媒体…',
	retrying: '正在切换方式重试…',
	postprocessing: '正在封装兼容 MP4…',
	validating: '正在校验音视频完整性…',
	saving: '正在写入资料库…',
};

function formatAuthMessage(event) {
	const siteText = event?.label || event?.site || '';
	if (event?.sourceLabel && siteText) {
		return `正在使用 ${event.sourceLabel} 的 ${siteText} 登录态…`;
	}
	if (siteText) return `正在读取 ${siteText} 登录态…`;
	return STAGE_TEXT.auth;
}

function formatByteProgress(event) {
	const downloaded = event?.downloadedBytes;
	const total = event?.totalBytes;
	if (Number.isFinite(downloaded) && downloaded >= 0) {
		const doneText = formatBytes(downloaded);
		if (Number.isFinite(total) && total > 0) {
			const pct = Math.min(100, Math.max(0, Math.round((downloaded / total) * 100)));
			return `${pct}% (${doneText} / ${formatBytes(total)})`;
		}
		return doneText;
	}
	if (Number.isFinite(event?.percent)) {
		return `${Math.min(100, Math.max(0, Math.round(event.percent)))}%`;
	}
	if (Number.isFinite(event?.completed) && Number.isFinite(event?.total) && event.total > 0) {
		return `(${event.completed}/${event.total})`;
	}
	return '';
}

/** Live single-line status indicator on stderr (TTY human mode only). */
export function createProgress({json = false, stream = process.stderr} = {}) {
	const interactive = !json && Boolean(stream?.isTTY);
	let active = false;
	let lastBaseMessage = '';
	const clear = () => {
		if (!interactive || !active) return;
		stream.write('\r\x1b[2K');
		active = false;
	};
	const update = (event) => {
		if (!interactive || !event) return;
		if (event?.stage === 'complete') {
			clear();
			return;
		}
		if (typeof event === 'string') {
			if (!event) return;
			lastBaseMessage = event;
			stream.write(`\r\x1b[2K${cyan(stream, '›')} ${event}`);
			active = true;
			return;
		}
		const stageMessage =
			event?.stage === 'auth' ? formatAuthMessage(event) : STAGE_TEXT[event?.stage] || '';
		const explicitBase = event?.message || event?.reason || stageMessage;
		if (explicitBase) lastBaseMessage = explicitBase;
		const byteSuffix = formatByteProgress(event);
		const base = explicitBase || (byteSuffix ? lastBaseMessage || STAGE_TEXT.downloading : '');
		if (!base) return;
		const line = byteSuffix ? `${base} ${byteSuffix}` : base;
		stream.write(`\r\x1b[2K${cyan(stream, '›')} ${line}`);
		active = true;
	};
	return {update, clear};
}

export function formatGetResult(result, {usedOutputDir = false} = {}) {
	const out = process.stdout;
	const label = platformLabel(result.platform);
	const title = result.title || result.id || '';
	const kindLabel =
		result.kind === 'post' ? '已保存图文' : result.kind === 'audio' ? '已保存音频' : '已保存';
	const lines = [
		`${green(out, '✓')} ${bold(out, kindLabel)} ${dim(out, `[${label}]`)} ${title}`,
		`  文件: ${result.filepath}`,
	];
	const specs = [];
	const v = result.validation;
	if (v?.width && v?.height) specs.push(`${v.width}×${v.height}`);
	const dur = formatDuration(v?.durationSeconds ?? result.durationSeconds);
	if (dur) specs.push(dur);
	const size = formatBytes(result.bytes);
	if (size) specs.push(size);
	if (v?.videoCodec || v?.audioCodec) {
		specs.push(
			[v.videoCodec?.toUpperCase(), v.audioCodec?.toUpperCase()].filter(Boolean).join('/'),
		);
	}
	if (specs.length) lines.push(`  规格: ${specs.join(' · ')}`);
	if (Array.isArray(result.subtitles) && result.subtitles.length) {
		lines.push(`  字幕: ${result.subtitles.join(', ')}`);
	}
	if (result.cookieFallback === 'anonymous') {
		lines.push(`  说明: ${dim(out, '带登录态解析失败，已自动切换匿名方式完成')}`);
	}
	if (!usedOutputDir && result.kind !== 'post') {
		lines.push(`  提示: ${dim(out, '加 -o . 可直接另存一份到当前目录')}`);
	}
	return lines.join('\n');
}

export function formatInfoResult(result) {
	const out = process.stdout;
	const label = platformLabel(result.platform);
	const lines = [
		`${cyan(out, '●')} ${bold(out, result.title || result.id)} ${dim(out, `[${label}]`)}`,
	];
	if (result.kind === 'post') {
		lines.push(`  类型: 图文/文章 (${result.attachments?.length ?? 0} 个附件)`);
		return lines.join('\n');
	}
	const meta = [];
	const dur = formatDuration(result.durationSeconds);
	if (dur) meta.push(`时长 ${dur}`);
	if (result.engine) meta.push(`引擎 ${result.engine}`);
	if (meta.length) lines.push(`  信息: ${meta.join(' · ')}`);
	const formats = Array.isArray(result.formats) ? result.formats : [];
	const videoFormats = formats.filter((f) => f.hasVideo !== false && f.height > 0);
	const resolutions = [
		...new Set(
			videoFormats
				.map((f) => (f.width > 0 ? Math.min(f.width, f.height) : f.height))
				.sort((a, b) => b - a),
		),
	];
	const allPortrait =
		videoFormats.length > 0 && videoFormats.every((f) => f.width > 0 && f.width < f.height);
	const hasAudio = formats.some(
		(f) =>
			f.hasAudio === true ||
			(typeof f.protocol === 'string' && /m3u8|hls/i.test(f.protocol) && f.hasAudio !== false),
	);
	if (resolutions.length) {
		const tags = [allPortrait ? '竖屏' : '', hasAudio ? '含音轨' : ''].filter(Boolean);
		lines.push(
			`  画质: ${resolutions.map((r) => `${r}p`).join(', ')}${tags.length ? ` (${tags.join(' · ')})` : ''}`,
		);
	} else if (hasAudio) {
		lines.push('  格式: 仅音频');
	}
	return lines.join('\n');
}

export function formatAccountsReport({rows, cookieSource, detectedBrowsers = []}) {
	const out = process.stdout;
	const sourceDesc = cookieSource?.browser
		? `${cookieSource.label} (${cookieSource.browser})${cookieSource.fromEnv ? ' [环境变量]' : ''}`
		: 'Fetchy 内置浏览器';
	const lines = [`${bold(out, '默认登录态来源')}: ${cyan(out, sourceDesc)}`, ''];
	for (const row of rows) {
		const statusText =
			row.status === 'logged_in'
				? green(out, '✓ 已登录')
				: row.status === 'expired'
					? yellow(out, '! 已过期')
					: dim(out, '- 未登录');
		const siteCol = `${row.site}`.padEnd(13);
		lines.push(`  ${siteCol} ${statusText}  ${row.label} ${dim(out, row.url)}`);
	}
	if (detectedBrowsers.length) {
		const list = detectedBrowsers
			.map((b) =>
				b.defaultProfile ? `${b.id} (${b.label}: ${b.defaultProfile})` : `${b.id} (${b.label})`,
			)
			.join('、');
		lines.push('', `${bold(out, '已检测到本机浏览器')}: ${list}`);
		const primary = detectedBrowsers[0].id;
		lines.push(
			dim(out, `  一键导入登录态: fetchy auth import all --from ${primary}`),
			dim(out, `  直接继承登录态: fetchy auth use ${primary}`),
		);
	}
	return lines.join('\n');
}

export function formatImportResult(result) {
	const out = process.stdout;
	if (Array.isArray(result.results)) {
		const imported = result.results.filter((r) => r.imported);
		const skipped = result.results.filter((r) => !r.imported);
		const lines = [
			imported.length
				? `${green(out, '✓')} 已从 ${result.browserLabel ?? result.browser} 导入 ${imported.length} 个站点登录态：`
				: `${yellow(out, '!')} 在 ${result.browserLabel ?? result.browser} 中未发现已登录的已知站点。`,
		];
		for (const item of imported) {
			lines.push(`  ${green(out, '✓')} ${item.label} (${item.site}) · ${item.count} 条 Cookie`);
		}
		if (skipped.length) {
			lines.push(`  ${dim(out, `未登录/跳过: ${skipped.map((s) => s.label).join('、')}`)}`);
		}
		return lines.join('\n');
	}
	return `${green(out, '✓')} 已从 ${result.browser} 导入 ${result.label} 登录态（${result.count} 条 Cookie，状态：${result.status}）`;
}

export function formatLibraryList(rows) {
	const out = process.stdout;
	if (!rows.length) return dim(out, '资料库中还没有已保存的作品。');
	return rows
		.map((r) => {
			const tag = dim(out, `[${platformLabel(r.platform)}]`);
			const status =
				r.status === 'complete' || r.status === 'added' ? green(out, '✓') : yellow(out, '!');
			return `${status} ${tag} ${r.title || r.key}\n  ${dim(out, r.filepath || '')}`;
		})
		.join('\n');
}

export function formatFoldersResult(result) {
	const out = process.stdout;
	const folders = Array.isArray(result?.folders) ? result.folders : [];
	if (!folders.length) return dim(out, '未找到可同步的收藏夹。');
	const lines = [`${bold(out, '收藏夹列表')} (${folders.length} 个):`];
	for (const f of folders) {
		const countText = Number.isFinite(f.total) ? `${f.total} 个作品` : '';
		lines.push(
			`  ${cyan(out, '●')} ${f.name || f.id} ${dim(out, `[ID: ${f.id}${countText ? ' · ' + countText : ''}]`)}`,
		);
	}
	if (folders[0]?.id) {
		lines.push(dim(out, `  同步单个收藏夹: fetchy sync ${folders[0].id}`));
	}
	return lines.join('\n');
}

export function formatTaskResult(task, {action = 'sync'} = {}) {
	const out = process.stdout;
	const counts = task?.counts ?? {};
	const ok =
		task?.status === 'completed' || task?.status === 'complete' || task?.status === 'queued';
	const badge = ok
		? green(out, '✓')
		: task?.status === 'partial'
			? yellow(out, '!')
			: red(out, '✗');
	const verb =
		action === 'retry'
			? '重试'
			: action === 'resume'
				? '继续任务'
				: action === 'import'
					? '导入'
					: '同步';
	const statusMap = {
		completed: '完成',
		complete: '完成',
		queued: '已入队',
		running: '进行中',
		partial: '部分完成',
		failed: '失败',
		interrupted: '已中断',
	};
	const lines = [
		`${badge} ${bold(out, `${verb}${statusMap[task?.status] ?? task?.status ?? ''}`)} ${dim(out, `(${task?.id ?? ''})`)}`,
	];
	const parts = [];
	if (Number.isFinite(counts.added)) parts.push(`新增 ${counts.added}`);
	if (Number.isFinite(counts.skipped)) parts.push(`跳过 ${counts.skipped}`);
	if (Number.isFinite(counts.partial) && counts.partial > 0) parts.push(`部分 ${counts.partial}`);
	if (Number.isFinite(counts.failed) && counts.failed > 0) parts.push(`失败 ${counts.failed}`);
	if (Number.isFinite(counts.queued) && counts.queued > 0) parts.push(`待处理 ${counts.queued}`);
	if (parts.length) lines.push(`  统计: ${parts.join(' · ')}`);
	if ((counts.failed > 0 || counts.partial > 0) && task?.id) {
		lines.push(`  提示: ${dim(out, `运行 fetchy retry ${task.id} 可重试未完成条目`)}`);
	}
	return lines.join('\n');
}

export function formatTasksList(tasks) {
	const out = process.stdout;
	if (!Array.isArray(tasks) || !tasks.length) return dim(out, '暂无资料库任务记录。');
	return tasks
		.map((t) => {
			const c = t.counts ?? {};
			const mark =
				t.status === 'completed' || t.status === 'complete'
					? green(out, '✓')
					: t.status === 'partial'
						? yellow(out, '!')
						: dim(out, '●');
			return `${mark} ${t.id}  ${dim(out, t.status)}  新增 ${c.added ?? 0} · 跳过 ${c.skipped ?? 0} · 失败 ${(c.failed ?? 0) + (c.partial ?? 0)}`;
		})
		.join('\n');
}

function inferPlatformFromContext(context = {}) {
	if (context.platform) return context.platform;
	const raw = typeof context.input === 'string' ? context.input.trim() : '';
	if (!raw) return null;
	try {
		const normalized = /^https?:\/\//i.test(raw) ? raw : `https://${raw}`;
		const host = new URL(normalized).hostname.toLowerCase();
		return siteForHost(host)?.id ?? null;
	} catch {
		if (/xiaohongshu\.com|xhslink\.com|rednote\.com/i.test(raw)) return 'xiaohongshu';
		if (/douyin\.com|iesdouyin\.com/i.test(raw)) return 'douyin';
		return null;
	}
}

function isInsideRepoCheckout() {
	try {
		const cwd = path.resolve(process.cwd());
		return (
			cwd === path.resolve(REPO_ROOT) || existsSync(path.join(cwd, 'scripts', 'install-deps.mjs'))
		);
	} catch {
		return false;
	}
}

export function errorHint(code, context = {}) {
	const browser = context.fromBrowser || context.defaultBrowser || 'ego';
	const platform = inferPlatformFromContext(context);
	const pageSessionSite = platform === 'xiaohongshu' || platform === 'douyin';

	if (
		context.fromBrowser &&
		pageSessionSite &&
		[
			'auth_required',
			'login_required',
			'login_expired',
			'session_required',
			'verification_required',
			'no_formats',
		].includes(code)
	) {
		return `单次 -b ${context.fromBrowser} 仅向命令行提取器借用 Cookie；小红书与抖音页面解析需要先写入内置会话：请运行 fetchy auth import ${platform} --from ${context.fromBrowser}（或 fetchy login ${platform}）后重试。`;
	}

	switch (code) {
		case 'auth_required':
		case 'login_required':
		case 'login_expired':
		case 'session_required':
			if (pageSessionSite) {
				return `运行 fetchy auth import ${platform} --from ${browser} 导入浏览器登录态，或运行 fetchy login ${platform} 在桌面端登录后重试。`;
			}
			return `运行 fetchy auth import all --from ${browser}（或单次加 -b ${browser}）继承浏览器登录态；也可运行 fetchy login <站点> 在桌面端登录。`;
		case 'keychain_interaction_required':
		case 'permission_denied':
			return `在终端直接运行 fetchy auth import all --from ${browser}，在系统钥匙串弹窗中点「始终允许」即可永久免授权。`;
		case 'no_formats':
			return '若指定了 --max-height 请适当调高；若为公开视频可尝试加 --no-cookies，或运行 fetchy doctor 检查 yt-dlp 版本。';
		case 'dependency_missing':
			return isInsideRepoCheckout()
				? '运行 fetchy doctor 查看缺失依赖，或执行 npm run deps:install（也可使用 brew install yt-dlp ffmpeg）。'
				: '运行 fetchy doctor 查看缺失依赖，在 Fetchy 桌面端「设置 → 环境检查」一键安装，或运行 brew install yt-dlp ffmpeg。';
		case 'browser_unavailable':
			return `无需桌面端也可直接继承本机浏览器登录态：运行 fetchy auth use ${browser} 或单次加 -b ${browser}。`;
		case 'invalid_url':
			return '请粘贴完整的视频链接或分享文案（终端中建议用单引号包住含 ? 和 & 的链接）。';
		case 'redirect_required':
			return '请在浏览器打开该短链后复制展开后的详情页链接再试。';
		default:
			return '';
	}
}

function classifyCliError(error) {
	const rawCode = typeof error?.code === 'string' ? error.code : '';
	if (rawCode.startsWith('ERR_PARSE_ARGS_')) {
		const optMatch = /Option '([^']+)'/.exec(error?.message ?? '');
		const message = optMatch
			? `未知或用法不正确的选项 ${optMatch[1]}，请加 --help 查看当前命令用法。`
			: '命令行参数无效，请运行 fetchy --help 查看用法。';
		return {code: 'invalid_arguments', message};
	}
	if (/^[A-Z][A-Z0-9_]+$/.test(rawCode) || typeof error?.syscall === 'string') {
		switch (rawCode) {
			case 'ENOENT':
				return {code: 'file_not_found', message: '找不到指定的本地文件或目录。'};
			case 'EACCES':
			case 'EPERM':
				return {code: 'permission_denied', message: '没有访问目标文件或目录的权限。'};
			case 'EISDIR':
			case 'ENOTDIR':
				return {code: 'invalid_path', message: '目标路径类型不正确（请确认是文件还是目录）。'};
			case 'ENOSPC':
				return {code: 'disk_full', message: '磁盘空间不足，无法写入文件。'};
			default:
				return {code: 'io_error', message: '读写本地文件时出错。'};
		}
	}
	if (/^[a-z][a-z0-9_]*$/.test(rawCode)) {
		return {
			code: rawCode,
			message:
				typeof error?.message === 'string' && error.message ? error.message : '操作未能完成。',
		};
	}
	return {
		code: 'internal_error',
		message: '内部执行异常，请重试或运行 fetchy doctor 检查运行环境。',
	};
}

export function printError(error, {json = false, context = {}} = {}) {
	const {code, message} = classifyCliError(error);
	const mergedContext = {...context, ...error?.context};
	if (!isHumanStderr(json)) {
		console.error(JSON.stringify({error: {code, message}}, null, 2));
		return;
	}
	const err = process.stderr;
	console.error(`${red(err, '✗')} ${message} ${dim(err, `(${code})`)}`);
	const hint = errorHint(code, mergedContext);
	if (hint) console.error(`  ${dim(err, '建议: ' + hint)}`);
}
