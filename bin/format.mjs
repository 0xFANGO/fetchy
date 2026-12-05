import {siteForPlatform} from '../src/sites/index.mjs';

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

const STAGE_TEXT = {
	resolving: '正在解析链接…',
	extracting: '正在通过内置浏览器读取页面媒体…',
	downloading: '正在下载媒体…',
	retrying: '正在切换方式重试…',
	postprocessing: '正在封装兼容 MP4…',
	validating: '正在校验音视频完整性…',
	saving: '正在写入资料库…',
};

/** Live single-line status indicator on stderr (TTY human mode only). */
export function createProgress({json = false} = {}) {
	const interactive = isHumanStderr(json);
	let active = false;
	const clear = () => {
		if (!interactive || !active) return;
		process.stderr.write('\r\x1b[2K');
		active = false;
	};
	const update = (event) => {
		if (!interactive) return;
		if (event?.stage === 'complete') {
			clear();
			return;
		}
		const message =
			event?.message ||
			event?.reason ||
			STAGE_TEXT[event?.stage] ||
			(typeof event === 'string' ? event : '');
		if (!message) return;
		process.stderr.write(`\r\x1b[2K${cyan(process.stderr, '›')} ${message}`);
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
	const heights = [
		...new Set(
			formats
				.filter((f) => f.hasVideo !== false && f.height > 0)
				.map((f) => f.height)
				.sort((a, b) => b - a),
		),
	];
	const hasAudio = formats.some((f) => f.hasAudio === true);
	if (heights.length) {
		lines.push(`  画质: ${heights.map((h) => `${h}p`).join(', ')}${hasAudio ? ' (含音轨)' : ''}`);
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

export function errorHint(code, context = {}) {
	const browser = context.defaultBrowser || 'ego';
	switch (code) {
		case 'auth_required':
		case 'login_required':
		case 'login_expired':
		case 'session_required':
			return `运行 fetchy auth import all --from ${browser}（或单次加 -b ${browser}）继承浏览器登录态；也可运行 fetchy login <站点> 在桌面端登录。`;
		case 'keychain_interaction_required':
		case 'permission_denied':
			return `在终端直接运行 fetchy auth import all --from ${browser}，在系统钥匙串弹窗中点「始终允许」即可永久免授权。`;
		case 'no_formats':
			return '若指定了 --max-height 请适当调高；若为公开视频可尝试加 --no-cookies，或运行 fetchy doctor 检查 yt-dlp 版本。';
		case 'dependency_missing':
			return '运行 fetchy doctor 查看缺失依赖，或执行 npm run deps:install 安装/更新 yt-dlp。';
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

export function printError(error, {json = false, context = {}} = {}) {
	const known = typeof error?.code === 'string' && !error.code.startsWith('ERR_');
	const code = known ? error.code : 'invalid_arguments';
	const message = known ? error.message : '参数或任务无效，请运行 fetchy --help。';
	if (!isHumanStderr(json)) {
		console.error(JSON.stringify({error: {code, message}}, null, 2));
		return;
	}
	const err = process.stderr;
	console.error(`${red(err, '✗')} ${message} ${dim(err, `(${code})`)}`);
	const hint = errorHint(code, context);
	if (hint) console.error(`  ${dim(err, '建议: ' + hint)}`);
}
