import {createHash} from 'node:crypto';
import {mkdir, mkdtemp, open, readFile, realpath, rm, stat, writeFile} from 'node:fs/promises';
import path from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {publishAudioFile, publishVideoFile} from './filenames.mjs';
import {ensureCompatibleMp4, resolveMediaBinaries} from './mp4.mjs';
import {EngineError, fileWriteError, runProcess} from './process.mjs';
import {DEFAULT_WEB_UA, openWeb, readBounded} from './public-http.mjs';
import {pickPublicThumbnail} from './thumbnails.mjs';
import {validateMediaOutput} from './yt-dlp.mjs';

const DEFAULT_API_BASE = 'https://api.bilibili.com';
const BILIBILI_REFERER = 'https://www.bilibili.com/';
const BILIBILI_ORIGIN = 'https://www.bilibili.com';
const DEFAULT_CHUNK_BYTES = 4 * 1024 * 1024;
const DEFAULT_MAX_BYTES = 8 * 1024 ** 3;

const PERMITTED_CDN_DOMAINS = [
	'bilivideo.com',
	'bilivideo.cn',
	'hdslb.com',
	'akamaized.net',
	'biliapi.net',
];

const MIXIN_KEY_ENC_TAB = [
	46, 47, 18, 2, 53, 8, 23, 32, 15, 50, 10, 31, 58, 3, 45, 35, 27, 43, 5, 49, 33, 9, 42, 19, 29, 28,
	14, 39, 12, 38, 41, 13, 37, 48, 7, 16, 24, 55, 40, 61, 26, 17, 0, 1, 60, 51, 30, 4, 22, 25, 54,
	21, 56, 59, 6, 63, 57, 62, 11, 36, 20, 34, 44, 52,
];

const number = (value) =>
	typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null;

function emit(options, stage, extra = {}) {
	if (typeof options.onProgress === 'function') {
		try {
			options.onProgress({stage, engine: 'bilibili-native', ...extra});
		} catch {
			/* observer only */
		}
	}
}

function checkOptions(target, options, kind) {
	if (target?.platform !== 'bilibili') {
		throw new EngineError('unsupported_platform', 'B 站原生引擎仅支持 B 站链接。');
	}
	if (kind === 'audio' && !options.audioFromVideo) {
		throw new EngineError('unsupported_content', '该链接不属于此命令支持的媒体类型。');
	}
	if (
		options.maxHeight !== undefined &&
		(!Number.isSafeInteger(options.maxHeight) || options.maxHeight < 1 || options.maxHeight > 16384)
	) {
		throw new EngineError('invalid_options', 'maxHeight 必须是 1–16384 的整数。');
	}
	if (
		options.timeoutMs !== undefined &&
		(!Number.isSafeInteger(options.timeoutMs) ||
			options.timeoutMs < 1 ||
			options.timeoutMs > 2_147_483_647)
	) {
		throw new EngineError('invalid_options', 'timeoutMs 必须是有效的正整数。');
	}
	if (
		options.maxBytes !== undefined &&
		(!Number.isSafeInteger(options.maxBytes) || options.maxBytes < 1)
	) {
		throw new EngineError('invalid_options', 'maxBytes 必须是正整数。');
	}
	if (options.format !== undefined) {
		throw new EngineError(
			'invalid_options',
			'当前版本请用 maxHeight 选择画质，暂不接受自定义 format。',
		);
	}
	if (options.transport !== undefined && !['auto', 'hls'].includes(options.transport)) {
		throw new EngineError('invalid_options', 'transport 只能是 auto 或 hls。');
	}
	for (const field of ['ffprobePath', 'ffmpegLocation', 'cookiesFile', 'outputDir']) {
		if (
			options[field] !== undefined &&
			(typeof options[field] !== 'string' || !options[field] || options[field].includes('\0'))
		) {
			throw new EngineError('invalid_options', `${field} 必须是有效路径。`);
		}
	}
	if (options.transport === 'hls') {
		throw new EngineError('no_formats', 'B 站原生接口不提供 HLS 流格式。');
	}
}

export function deriveMixinKey(imgUrl, subUrl) {
	if (typeof imgUrl !== 'string' || typeof subUrl !== 'string') return null;
	const extractStem = (raw) => {
		try {
			const pathname = new URL(raw).pathname;
			const base = path.posix.basename(pathname);
			const dot = base.indexOf('.');
			return dot === -1 ? base : base.slice(0, dot);
		} catch {
			const base = raw.split('/').pop() ?? '';
			return base.split('.')[0] ?? '';
		}
	};
	const rawKey = extractStem(imgUrl) + extractStem(subUrl);
	if (rawKey.length < 64) return null;
	return MIXIN_KEY_ENC_TAB.map((idx) => rawKey[idx])
		.join('')
		.slice(0, 32);
}

export function signWbiParams(params, mixinKey, nowSeconds = Math.floor(Date.now() / 1000)) {
	if (typeof mixinKey !== 'string' || mixinKey.length < 32) {
		throw new EngineError('engine_error', '无效的 WBI 签名密钥。');
	}
	const entries = {...params, wts: String(nowSeconds)};
	const query = Object.keys(entries)
		.sort()
		.map((key) => {
			const sanitized = String(entries[key] ?? '').replace(/[!'()*]/g, '');
			return `${encodeURIComponent(key)}=${encodeURIComponent(sanitized)}`;
		})
		.join('&');
	const wRid = createHash('md5')
		.update(query + mixinKey.slice(0, 32))
		.digest('hex');
	return `${query}&w_rid=${wRid}`;
}

export function parseNetscapeCookies(content, nowMs = Date.now()) {
	const cookies = new Map();
	if (typeof content !== 'string') return cookies;
	for (let line of content.split(/\r?\n/)) {
		if (line.startsWith('#HttpOnly_')) line = line.slice(10);
		if (!line || line.startsWith('#')) continue;
		const parts = line.split('\t');
		if (parts.length < 7) continue;
		const [domainRaw, subdomains, cookiePath, , expiresRaw, name, value] = parts;
		const domain = (domainRaw || '').replace(/^\./, '').toLowerCase();
		const hostAllowed =
			domain === 'api.bilibili.com' ||
			domain === 'www.bilibili.com' ||
			(domain === 'bilibili.com' && (subdomains === 'TRUE' || domainRaw.startsWith('.'))) ||
			domain === 'bilibili.com';
		if (!hostAllowed) continue;
		if (cookiePath && cookiePath !== '/') continue;
		const expires = Number(expiresRaw);
		if (!Number.isFinite(expires) || expires < 0) continue;
		if (expires > 0 && expires * 1000 <= nowMs) continue;
		if (/^[\w.-]+$/.test(name || '') && typeof value === 'string' && !/[\p{Cc};]/u.test(value)) {
			cookies.set(name, value);
		}
	}
	return cookies;
}

async function loadBilibiliCookies(cookiesFile) {
	if (!cookiesFile) return new Map();
	try {
		const resolved = path.resolve(cookiesFile);
		const info = await stat(resolved);
		if (!info.isFile() || info.size > 16 * 1024 * 1024) throw new Error('invalid cookies file');
		const content = await readFile(resolved, 'utf8');
		return parseNetscapeCookies(content);
	} catch {
		throw new EngineError(
			'invalid_options',
			'无法读取 cookiesFile，必须是有效的 Netscape cookies 文件。',
		);
	}
}

function serializeCookies(cookieMap) {
	if (!cookieMap || cookieMap.size === 0) return '';
	const pairs = [];
	for (const [k, v] of cookieMap.entries()) {
		if (/^[\w.-]+$/.test(k) && typeof v === 'string' && v && !/[\p{Cc};]/u.test(v)) {
			pairs.push(`${k}=${v}`);
		}
	}
	return pairs.join('; ');
}

function resolveApiBaseUrl(options) {
	if (!options.apiBaseUrl) return DEFAULT_API_BASE;
	const parsed = new URL(options.apiBaseUrl);
	if (parsed.origin === DEFAULT_API_BASE) return DEFAULT_API_BASE;
	if (!options.localOrigin || parsed.origin !== options.localOrigin) {
		throw new EngineError('invalid_options', '自定义 B 站测试地址必须匹配 localOrigin。');
	}
	return parsed.origin;
}

async function requestBiliJson(pathname, searchOrParams, ctx) {
	const url = new URL(pathname, ctx.apiBaseUrl);
	if (typeof searchOrParams === 'string') {
		url.search = searchOrParams;
	} else if (searchOrParams && Object.keys(searchOrParams).length > 0) {
		url.search = new URLSearchParams(searchOrParams).toString();
	}
	const cookie = serializeCookies(ctx.cookies);
	const headers = {
		accept: 'application/json',
		referer: BILIBILI_REFERER,
		origin: BILIBILI_ORIGIN,
		'user-agent': DEFAULT_WEB_UA,
		...(cookie ? {cookie} : {}),
	};
	if (typeof ctx.biliFetch === 'function') {
		let res;
		try {
			res = await ctx.biliFetch(url.href, {
				headers,
				signal: ctx.signal,
				redirect: 'manual',
			});
		} catch (error) {
			if (ctx.signal?.aborted) throw new EngineError('cancelled', '任务已取消。');
			if (
				error instanceof EngineError ||
				(typeof error?.code === 'string' &&
					!error.code.startsWith('ERR_') &&
					!/^E[A-Z_]+$/.test(error.code))
			)
				throw error;
			throw new EngineError('network_error', '连接 B 站接口失败，请检查网络后重试。');
		}
		if (!res.ok) {
			throw new EngineError('network_error', 'B 站接口返回异常状态。');
		}
		try {
			return await res.json();
		} catch {
			throw new EngineError('engine_error', 'B 站接口未返回有效 JSON。');
		}
	}
	const {response} = await openWeb(url.href, {
		signal: ctx.signal,
		localOrigin: ctx.localOrigin,
		headers,
		proxy: ctx.proxy,
		scutilRunner: ctx.scutilRunner,
		retries: 2,
		retryDelayMs: ctx.retryDelayMs ?? 150,
	});
	try {
		const raw = await readBounded(response, 4 * 1024 * 1024);
		return JSON.parse(raw.toString('utf8'));
	} catch (error) {
		response.destroy();
		if (ctx.signal?.aborted) throw new EngineError('cancelled', '任务已取消。');
		if (error instanceof EngineError) throw error;
		throw new EngineError('engine_error', 'B 站接口未返回有效媒体数据。');
	}
}

export function validateBilibiliMediaUrl(raw, localOrigin) {
	if (typeof raw !== 'string' || !raw.trim()) return null;
	let url;
	try {
		url = new URL(raw);
	} catch {
		return null;
	}
	if (url.username || url.password) return null;
	if (localOrigin && url.origin === localOrigin) return url.href;
	if (url.protocol !== 'https:') return null;
	const host = url.hostname.toLowerCase();
	const allowed = PERMITTED_CDN_DOMAINS.some((d) => host === d || host.endsWith('.' + d));
	return allowed ? url.href : null;
}

export function collectStreamMirrors(stream, localOrigin) {
	if (!stream || typeof stream !== 'object') return [];
	const candidates = [
		stream.baseUrl,
		stream.base_url,
		stream.url,
		...(Array.isArray(stream.backupUrl) ? stream.backupUrl : []),
		...(Array.isArray(stream.backup_url) ? stream.backup_url : []),
	];
	const seen = new Set();
	const primary = [];
	const pcdnOrCustomPort = [];
	for (const raw of candidates) {
		const valid = validateBilibiliMediaUrl(raw, localOrigin);
		if (!valid || seen.has(valid)) continue;
		seen.add(valid);
		const parsed = new URL(valid);
		const isLocal = Boolean(localOrigin && parsed.origin === localOrigin);
		const isPcdn =
			!isLocal && (parsed.hostname.toLowerCase().includes('.mcdn.') || Boolean(parsed.port));
		if (isPcdn) pcdnOrCustomPort.push(valid);
		else primary.push(valid);
	}
	return [...primary, ...pcdnOrCustomPort];
}

function parseFrameRate(raw) {
	if (typeof raw === 'number' && Number.isFinite(raw) && raw > 0) return raw;
	if (typeof raw === 'string' && raw.trim()) {
		if (raw.includes('/')) {
			const [num, den] = raw.split('/').map(Number);
			if (Number.isFinite(num) && Number.isFinite(den) && num > 0 && den > 0) {
				return Math.round((num / den) * 1000) / 1000;
			}
		}
		const direct = Number(raw);
		if (Number.isFinite(direct) && direct > 0) return direct;
	}
	return null;
}

function isH264Codec(codec, codecid) {
	if (typeof codec === 'string' && /^(?:avc[13]?|h264)/i.test(codec)) return true;
	return !codec && Number(codecid) === 7;
}

function isAacCodec(codec) {
	return typeof codec === 'string' && /^(?:mp4a|aac)/i.test(codec);
}

function normalizeStreams(playData, durationSeconds, localOrigin) {
	const dash = playData?.dash;
	if (dash && typeof dash === 'object') {
		const rawVideos = Array.isArray(dash.video) ? dash.video : [];
		const rawAudios = [
			...(Array.isArray(dash.audio) ? dash.audio : []),
			...(Array.isArray(dash.dolby?.audio) ? dash.dolby.audio : []),
			...(dash.flac?.audio ? [dash.flac.audio] : []),
		];
		const videos = rawVideos
			.map((v, idx) => {
				const mirrors = collectStreamMirrors(v, localOrigin);
				if (!mirrors.length) return null;
				const vcodec =
					typeof v.codecs === 'string' && v.codecs
						? v.codecs
						: Number(v.codecid) === 7
							? 'avc1'
							: Number(v.codecid) === 12
								? 'hev1'
								: Number(v.codecid) === 13
									? 'av01'
									: 'unknown';
				const bandwidth = number(v.bandwidth);
				const approxSize =
					bandwidth && durationSeconds ? Math.round((bandwidth / 8) * durationSeconds) : null;
				return {
					id: `v-${v.id ?? idx}-${v.codecid ?? vcodec}`,
					qn: number(v.id) ?? 0,
					codecid: number(v.codecid),
					ext: 'mp4',
					protocol: 'https',
					width: number(v.width),
					height: number(v.height),
					fps: parseFrameRate(v.frameRate ?? v.frame_rate),
					vcodec,
					acodec: 'none',
					bitrate: bandwidth,
					size: number(v.size) ?? approxSize,
					hasVideo: true,
					hasAudio: false,
					mirrors,
				};
			})
			.filter(Boolean);

		const audios = rawAudios
			.map((a, idx) => {
				const mirrors = collectStreamMirrors(a, localOrigin);
				if (!mirrors.length) return null;
				const acodec =
					typeof a.codecs === 'string' && a.codecs
						? a.codecs
						: Number(a.id) === 30251
							? 'flac'
							: 'mp4a.40.2';
				const bandwidth = number(a.bandwidth);
				const approxSize =
					bandwidth && durationSeconds ? Math.round((bandwidth / 8) * durationSeconds) : null;
				return {
					id: `a-${a.id ?? idx}`,
					qn: number(a.id) ?? 0,
					ext: isAacCodec(acodec) ? 'm4a' : 'mp4',
					protocol: 'https',
					width: null,
					height: null,
					fps: null,
					vcodec: 'none',
					acodec,
					bitrate: bandwidth,
					size: number(a.size) ?? approxSize,
					hasVideo: false,
					hasAudio: true,
					mirrors,
				};
			})
			.filter(Boolean);

		if (videos.length || audios.length) {
			return {mode: 'dash', videos, audios, segments: []};
		}
	}

	const durl = Array.isArray(playData?.durl) ? playData.durl : [];
	const segments = durl
		.map((seg, idx) => {
			const mirrors = collectStreamMirrors(seg, localOrigin);
			if (!mirrors.length) return null;
			return {
				order: number(seg.order) ?? idx + 1,
				size: number(seg.size),
				durationMs: number(seg.length),
				mirrors,
			};
		})
		.filter(Boolean);
	if (segments.length) {
		const totalSize = segments.every((s) => s.size > 0)
			? segments.reduce((sum, s) => sum + s.size, 0)
			: null;
		const fmt = String(playData.format ?? 'mp4').toLowerCase();
		const ext = fmt.includes('flv') ? 'flv' : 'mp4';
		const qn = number(playData.quality) ?? 0;
		const qnHeight =
			qn >= 120 ? 2160 : qn >= 112 ? 1080 : qn >= 80 ? 1080 : qn >= 64 ? 720 : qn >= 32 ? 480 : 360;
		const muxed = {
			id: `durl-${qn || 'default'}`,
			qn,
			ext,
			protocol: 'https',
			width: null,
			height: qn ? qnHeight : null,
			fps: null,
			vcodec: 'h264',
			acodec: 'aac',
			bitrate: totalSize && durationSeconds ? Math.round((totalSize * 8) / durationSeconds) : null,
			size: totalSize,
			hasVideo: true,
			hasAudio: true,
		};
		return {mode: 'durl', videos: [muxed], audios: [], segments};
	}

	return {mode: 'none', videos: [], audios: [], segments: []};
}

export function selectBilibiliStreams(streams, {maxHeight, kind = 'video'} = {}) {
	if (streams.mode === 'dash') {
		const bestAudio =
			[...streams.audios].sort((a, b) => {
				const aCompat = isAacCodec(a.acodec) ? 1 : 0;
				const bCompat = isAacCodec(b.acodec) ? 1 : 0;
				return bCompat - aCompat || (b.bitrate || 0) - (a.bitrate || 0) || b.qn - a.qn;
			})[0] ?? null;

		if (kind === 'audio') {
			if (!bestAudio) throw new EngineError('no_formats', '没有可下载的音频流。');
			return {mode: 'dash', video: null, audio: bestAudio};
		}

		const withinHeight = streams.videos.filter(
			(v) => !maxHeight || !v.height || v.height <= maxHeight,
		);
		if (!withinHeight.length) {
			throw new EngineError('no_formats', '没有符合要求的视频格式。');
		}
		// Match Fetchy's `prefer-native-h264-aac` policy: choose the highest-quality native H.264
		// stream within maxHeight so muxing uses `-c copy` without slow CPU re-encoding, falling
		// back to HEVC/AV1 only when no H.264 stream is offered.
		const h264Candidates = withinHeight.filter((v) => isH264Codec(v.vcodec, v.codecid));
		const pool = h264Candidates.length ? h264Candidates : withinHeight;
		pool.sort(
			(a, b) =>
				(b.height || 0) - (a.height || 0) ||
				(b.width || 0) - (a.width || 0) ||
				b.qn - a.qn ||
				(b.fps || 0) - (a.fps || 0) ||
				(b.bitrate || 0) - (a.bitrate || 0),
		);
		return {mode: 'dash', video: pool[0], audio: bestAudio};
	}

	if (streams.mode === 'durl') {
		const muxed = streams.videos[0];
		if (kind === 'video' && maxHeight && muxed?.height && muxed.height > maxHeight) {
			throw new EngineError('no_formats', '没有符合要求的视频格式。');
		}
		return {mode: 'durl', video: muxed, audio: null, segments: streams.segments};
	}

	throw new EngineError('no_formats', '没有可下载的媒体格式。');
}

function classifyBiliApiError(code, message = '') {
	const msg = String(message || '');
	if ([-10403, 87007, 87008].includes(code) || /大会员|会员专享|付费|购买|充电专属/.test(msg)) {
		if (/地区|区域|版权限制/.test(msg) && !/会员|付费|购买|充电/.test(msg)) {
			return new EngineError('unavailable', '该内容在当前地区不可用。');
		}
		return new EngineError('premium_required', '该内容需要会员或购买。');
	}
	if ([-352, -412, -500, -503, -504].includes(code)) {
		return new EngineError('network_error', '请求失败，请检查网络或稍后重试。');
	}
	if (code === -101) {
		return new EngineError('auth_required', '该内容需要有效的登录或访问权限。');
	}
	if ([-400, -403, -404, 62002, 62004, 62012].includes(code)) {
		return new EngineError('unavailable', '该内容不可用或不在当前支持范围内。');
	}
	return new EngineError('engine_error', 'B 站接口未能返回可用的视频信息。');
}

async function extractBilibiliSession(target, options, kind) {
	const cookies = await loadBilibiliCookies(options.cookiesFile);
	const ctx = {
		apiBaseUrl: resolveApiBaseUrl(options),
		localOrigin: options.localOrigin,
		signal: options.signal,
		proxy: options.proxy,
		scutilRunner: options.scutilRunner,
		biliFetch: options.biliFetch,
		retryDelayMs: options._retryDelayMs,
		cookies,
	};

	if (!cookies.get('buvid3')) {
		const spi = await requestBiliJson('/x/frontend/finger/spi', {}, ctx);
		if (spi?.code === 0 && spi.data) {
			if (typeof spi.data.b_3 === 'string' && spi.data.b_3) cookies.set('buvid3', spi.data.b_3);
			if (typeof spi.data.b_4 === 'string' && spi.data.b_4) cookies.set('buvid4', spi.data.b_4);
		}
	}

	const nav = await requestBiliJson('/x/web-interface/nav', {}, ctx);
	const mixinKey = deriveMixinKey(nav?.data?.wbi_img?.img_url, nav?.data?.wbi_img?.sub_url);
	if (!mixinKey) {
		if (nav && typeof nav.code === 'number' && nav.code !== 0 && nav.code !== -101) {
			throw classifyBiliApiError(nav.code, nav.message);
		}
		throw new EngineError('engine_error', '无法获取 B 站 WBI 签名参数。');
	}

	const viewQuery = target.id.startsWith('BV') ? {bvid: target.id} : {aid: target.id.slice(2)};
	const viewResp = await requestBiliJson('/x/web-interface/view', viewQuery, ctx);
	if (viewResp?.code !== 0 || !viewResp.data) {
		throw classifyBiliApiError(viewResp?.code, viewResp?.message);
	}
	const view = viewResp.data;

	if (target.id.startsWith('BV')) {
		if (String(view.bvid ?? '') !== target.id) {
			throw new EngineError('wrong_video', '解析结果与目标视频不一致，已停止下载。');
		}
	} else if (String(view.aid ?? '') !== target.id.slice(2)) {
		throw new EngineError('wrong_video', '解析结果与目标视频不一致，已停止下载。');
	}

	if (typeof view.redirect_url === 'string' && /bangumi\/play/i.test(view.redirect_url)) {
		throw new EngineError('unavailable', '番剧或影视页面需使用剧集解析器。');
	}

	const pageNum = target.page ?? 1;
	const pages = Array.isArray(view.pages) ? view.pages : [];
	const pageObj =
		pages[pageNum - 1] ??
		(pageNum === 1 && view.cid
			? {cid: view.cid, page: 1, part: '', duration: view.duration, dimension: view.dimension}
			: null);
	if (!pageObj || !pageObj.cid) {
		throw new EngineError('unavailable', '请求的分 P 不存在或不可用。');
	}

	const baseTitle =
		typeof view.title === 'string' && view.title.trim() ? view.title.trim() : target.id;
	const partTitle = typeof pageObj.part === 'string' ? pageObj.part.trim() : '';
	const title =
		pages.length > 1
			? partTitle && partTitle !== baseTitle
				? `${baseTitle} - P${pageNum} ${partTitle}`
				: `${baseTitle} - P${pageNum}`
			: baseTitle;

	const bvid = typeof view.bvid === 'string' && view.bvid ? view.bvid : target.id;
	const sourceId = pageNum > 1 ? `${bvid}_p${pageNum}` : bvid;
	const pageDuration = Number(pageObj.duration);
	const viewDuration = Number(view.duration);
	const durationSeconds =
		Number.isFinite(pageDuration) && pageDuration > 0
			? pageDuration
			: Number.isFinite(viewDuration) && viewDuration > 0
				? viewDuration
				: null;

	const playQuery = signWbiParams(
		{
			...(view.bvid ? {bvid: String(view.bvid)} : {}),
			...(view.aid ? {aid: String(view.aid)} : {}),
			cid: String(pageObj.cid),
			qn: '127',
			fnval: '4048',
			fnver: '0',
			fourk: '1',
			otype: 'json',
		},
		mixinKey,
	);
	const playResp = await requestBiliJson('/x/player/wbi/playurl', playQuery, ctx);
	if (playResp?.code !== 0 || !playResp.data) {
		throw classifyBiliApiError(playResp?.code, playResp?.message);
	}
	const playData = playResp.data;
	if (playData.is_drm === true || playData.is_drm === 1 || playData.drm_tech_type) {
		throw new EngineError('drm', '该内容包含 DRM 保护，无法通过此方法下载。');
	}

	const isPaidArchive =
		view.is_upower_exclusive === true ||
		view.rights?.pay === 1 ||
		view.rights?.arc_pay === 1 ||
		view.rights?.ugc_pay === 1;
	const playDurationSec =
		Number(playData.timelength) > 0 ? Number(playData.timelength) / 1000 : null;
	if (
		playData.is_preview === 1 ||
		(isPaidArchive &&
			durationSeconds !== null &&
			durationSeconds > 30 &&
			playDurationSec !== null &&
			playDurationSec < durationSeconds - Math.max(5, durationSeconds * 0.15))
	) {
		throw new EngineError('premium_required', '该内容需要会员或购买。');
	}

	const streams = normalizeStreams(playData, durationSeconds, options.localOrigin);
	if (!streams.videos.length && !streams.audios.length) {
		if (isPaidArchive) throw new EngineError('premium_required', '该内容需要会员或购买。');
		throw new EngineError('no_formats', '没有可下载的媒体格式。');
	}
	// Verify requested kind has at least one viable candidate under options.maxHeight.
	const selected = selectBilibiliStreams(streams, {maxHeight: options.maxHeight, kind});

	const thumbnailUrl = pickPublicThumbnail([view.pic, pageObj.first_frame], target);
	return {
		sourceId,
		title,
		thumbnailUrl,
		durationSeconds,
		streams,
		selected,
	};
}

function toPublicFormats(streams) {
	return [...streams.videos, ...streams.audios].map(
		({
			id,
			ext,
			protocol,
			width,
			height,
			fps,
			vcodec,
			acodec,
			bitrate,
			size,
			hasVideo,
			hasAudio,
		}) => ({
			id,
			ext,
			protocol,
			width,
			height,
			fps,
			vcodec,
			acodec,
			bitrate,
			size,
			hasVideo,
			hasAudio,
		}),
	);
}

export async function resolveWithBilibiliNative(target, options = {}, kind = 'video') {
	checkOptions(target, options, kind);
	emit(options, 'resolving');
	const extracted = await extractBilibiliSession(target, options, kind);
	return {
		platform: target.platform,
		id: target.id,
		sourceId: extracted.sourceId,
		title: extracted.title,
		thumbnailUrl: extracted.thumbnailUrl,
		durationSeconds: extracted.durationSeconds,
		formats: toPublicFormats(extracted.streams),
		engine: 'bilibili-native',
		availability: 'ready',
	};
}

async function writeChunkFully(handle, buffer, position) {
	let offset = 0;
	while (offset < buffer.length) {
		const {bytesWritten} = await handle.write(
			buffer,
			offset,
			buffer.length - offset,
			position + offset,
		);
		if (bytesWritten <= 0) throw new Error('short write');
		offset += bytesWritten;
	}
}

export async function downloadStreamWithRanges(mirrors, destPath, ctx = {}) {
	if (!Array.isArray(mirrors) || !mirrors.length) {
		throw new EngineError('no_formats', '没有可用的媒体镜像地址。');
	}
	const chunkBytes =
		Number.isSafeInteger(ctx.chunkBytes) && ctx.chunkBytes > 0
			? ctx.chunkBytes
			: DEFAULT_CHUNK_BYTES;
	const maxBytes = ctx.maxBytes ?? DEFAULT_MAX_BYTES;
	const priorBytes = ctx.priorBytes ?? 0;
	const maxChunkAttempts = Math.max(6, mirrors.length * 3);

	const handle = await open(destPath, 'wx', 0o600);
	let offset = 0;
	let totalSize = null;
	let mirrorIdx = 0;
	let consecutiveFailures = 0;

	try {
		while (totalSize === null || offset < totalSize) {
			ctx.signal?.throwIfAborted();
			const mirrorUrl = mirrors[mirrorIdx % mirrors.length];
			const rangeEnd =
				totalSize !== null
					? Math.min(offset + chunkBytes - 1, totalSize - 1)
					: offset + chunkBytes - 1;
			let response = null;
			try {
				const opened = await openWeb(mirrorUrl, {
					signal: ctx.signal,
					localOrigin: ctx.localOrigin,
					proxy: ctx.proxy,
					scutilRunner: ctx.scutilRunner,
					retries: 0,
					allowKnownPort: true,
					headers: {
						'user-agent': DEFAULT_WEB_UA,
						referer: BILIBILI_REFERER,
						origin: BILIBILI_ORIGIN,
						accept: '*/*',
						range: `bytes=${offset}-${rangeEnd}`,
					},
				});
				response = opened.response;
				const contentType = String(response.headers['content-type'] ?? '').toLowerCase();
				if (/text\/html|application\/json/.test(contentType)) {
					response.destroy();
					throw Object.assign(new Error('Unexpected non-media response'), {retryableMirror: true});
				}

				if (response.statusCode === 206) {
					const rangeHeader = String(response.headers['content-range'] ?? '').trim();
					const match = /^bytes\s+(\d+)-(\d+)\/(\d+|\*)$/i.exec(rangeHeader);
					if (!match) {
						response.destroy();
						throw Object.assign(new Error('Invalid Content-Range'), {retryableMirror: true});
					}
					const start = Number(match[1]);
					const end = Number(match[2]);
					const total = match[3] === '*' ? null : Number(match[3]);
					if (start !== offset || end < start) {
						response.destroy();
						throw Object.assign(new Error('Mismatched Content-Range start'), {
							retryableMirror: true,
						});
					}
					if (total !== null) {
						if (total <= 0) {
							response.destroy();
							throw new EngineError('output_invalid', '媒体流长度为零。');
						}
						if (totalSize === null) {
							if (priorBytes + total > maxBytes) {
								response.destroy();
								throw new EngineError('size_limit', '视频超过当前下载体积上限。');
							}
							totalSize = total;
							ctx.onTrackTotal?.(totalSize);
						} else if (total !== totalSize) {
							response.destroy();
							throw Object.assign(new Error('Mirror file size mismatch'), {retryableMirror: true});
						}
					}

					const expectedChunkBytes = end - start + 1;
					let chunkReceived = 0;
					for await (const chunk of response) {
						ctx.signal?.throwIfAborted();
						if (priorBytes + offset + chunkReceived + chunk.length > maxBytes) {
							throw new EngineError('size_limit', '视频超过当前下载体积上限。');
						}
						await writeChunkFully(handle, chunk, offset + chunkReceived);
						chunkReceived += chunk.length;
						ctx.onProgressBytes?.(offset + chunkReceived);
					}
					if (chunkReceived !== expectedChunkBytes) {
						throw Object.assign(new Error('Truncated 206 chunk'), {
							code: 'ECONNRESET',
							retryableMirror: true,
						});
					}
					offset = end + 1;
					consecutiveFailures = 0;
					if (totalSize === null && chunkReceived < rangeEnd - start + 1) {
						totalSize = offset;
					}
				} else if (response.statusCode === 200) {
					if (offset > 0) {
						response.destroy();
						throw Object.assign(new Error('Mirror ignored Range mid-download'), {
							retryableMirror: true,
						});
					}
					const declared = Number(response.headers['content-length']) || 0;
					if (declared > 0) {
						if (priorBytes + declared > maxBytes) {
							response.destroy();
							throw new EngineError('size_limit', '视频超过当前下载体积上限。');
						}
						totalSize = declared;
						ctx.onTrackTotal?.(totalSize);
					}
					let received = 0;
					for await (const chunk of response) {
						ctx.signal?.throwIfAborted();
						if (priorBytes + received + chunk.length > maxBytes) {
							throw new EngineError('size_limit', '视频超过当前下载体积上限。');
						}
						await writeChunkFully(handle, chunk, received);
						received += chunk.length;
						ctx.onProgressBytes?.(received);
					}
					if (!received || (declared > 0 && received !== declared)) {
						throw Object.assign(new Error('Truncated 200 stream'), {
							code: 'ECONNRESET',
							retryableMirror: true,
						});
					}
					offset = received;
					totalSize = received;
					consecutiveFailures = 0;
				} else {
					response.destroy();
					throw Object.assign(new Error(`Unexpected HTTP ${response.statusCode}`), {
						httpStatus: response.statusCode,
						retryableMirror: true,
					});
				}
			} catch (error) {
				response?.destroy();
				if (ctx.signal?.aborted || error?.code === 'cancelled') {
					throw new EngineError('cancelled', '任务已取消。');
				}
				const storageErr = fileWriteError(error);
				if (storageErr) throw storageErr;
				if (['size_limit', 'output_invalid'].includes(error?.code)) throw error;

				const status = error?.httpStatus;
				if (status === 416 && totalSize === null && offset > 0) {
					totalSize = offset;
					break;
				}
				const retryable =
					error?.retryableMirror === true ||
					!status ||
					status === 403 ||
					status === 404 ||
					status === 408 ||
					status === 410 ||
					status === 429 ||
					status === 567 ||
					status >= 500;

				consecutiveFailures++;
				mirrorIdx++;
				await handle.truncate(offset);
				ctx.onProgressBytes?.(offset);

				if (!retryable || consecutiveFailures >= maxChunkAttempts) {
					if (status === 404) {
						throw new EngineError('unavailable', 'B 站媒体资源不存在或已失效。');
					}
					throw new EngineError('network_error', 'B 站媒体分片下载失败，请检查网络或稍后重试。');
				}

				if (consecutiveFailures >= mirrors.length) {
					const round = consecutiveFailures - mirrors.length + 1;
					const waitMs = Math.min(1500, (ctx.retryDelayMs ?? 200) * round);
					try {
						await delay(waitMs, undefined, {signal: ctx.signal});
					} catch {
						throw new EngineError('cancelled', '任务已取消。');
					}
				}
			}
		}

		if (offset < 1) {
			throw new EngineError('output_invalid', '下载的媒体流为空。');
		}
		return {bytes: offset};
	} catch (error) {
		await handle.close().catch(() => {});
		await rm(destPath, {force: true}).catch(() => {});
		throw error;
	} finally {
		await handle.close().catch(() => {});
	}
}

export async function downloadWithBilibiliNative(target, options = {}, kind = 'video') {
	checkOptions(target, options, kind);
	const timeoutMs = options.timeoutMs ?? 30 * 60_000;
	const startedAt = Date.now();
	const remaining = () => {
		if (options.signal?.aborted) throw new EngineError('cancelled', '任务已取消。');
		const left = timeoutMs - (Date.now() - startedAt);
		if (left < 1) throw new EngineError('timeout', '任务超过时间限制。');
		return left;
	};

	emit(options, 'resolving');
	const extracted = await extractBilibiliSession(target, options, kind);
	const {selected} = extracted;
	const maxBytes = options.maxBytes ?? DEFAULT_MAX_BYTES;
	const outputDir = path.resolve(options.outputDir ?? 'downloads');
	let directory;
	try {
		await mkdir(outputDir, {recursive: true});
		directory = await mkdtemp(path.join(outputDir, '.fetchy-'));
	} catch (error) {
		throw fileWriteError(error) ?? new EngineError('output_invalid', '无法创建下载目录。');
	}

	let successful = false;
	try {
		const binaries = await resolveMediaBinaries(options);
		const tracks = [];
		if (selected.mode === 'dash') {
			if (kind === 'video' && selected.video) {
				tracks.push({
					role: 'video',
					path: path.join(directory, 'video.m4s'),
					mirrors: selected.video.mirrors,
					estimatedSize: selected.video.size ?? 0,
				});
			}
			if (selected.audio) {
				tracks.push({
					role: 'audio',
					path: path.join(directory, 'audio.m4s'),
					mirrors: selected.audio.mirrors,
					estimatedSize: selected.audio.size ?? 0,
				});
			}
		} else {
			for (const [idx, seg] of selected.segments.entries()) {
				tracks.push({
					role: 'segment',
					path: path.join(directory, `segment-${String(idx).padStart(4, '0')}.part`),
					mirrors: seg.mirrors,
					estimatedSize: seg.size ?? 0,
				});
			}
		}

		const knownTotals = tracks.map((t) => (t.estimatedSize > 0 ? t.estimatedSize : 0));
		const completedBytes = tracks.map(() => 0);
		let lastEmitAt = 0;
		const reportProgress = (force = false) => {
			const now = Date.now();
			if (!force && now - lastEmitAt < 120) return;
			lastEmitAt = now;
			const downloaded = completedBytes.reduce((sum, n) => sum + n, 0);
			const allTotalsKnown = knownTotals.every((n) => n > 0);
			const total = allTotalsKnown ? knownTotals.reduce((sum, n) => sum + n, 0) : 0;
			emit(options, 'downloading', {
				bytes: downloaded,
				downloadedBytes: downloaded,
				totalBytes: total >= downloaded ? total : 0,
			});
		};

		emit(options, 'downloading', {bytes: 0, downloadedBytes: 0, totalBytes: 0});
		let cumulativeBytes = 0;
		for (const [idx, track] of tracks.entries()) {
			remaining();
			const res = await downloadStreamWithRanges(track.mirrors, track.path, {
				signal: options.signal,
				localOrigin: options.localOrigin,
				proxy: options.proxy,
				scutilRunner: options.scutilRunner,
				chunkBytes: options._chunkBytes,
				retryDelayMs: options._retryDelayMs,
				maxBytes,
				priorBytes: cumulativeBytes,
				onTrackTotal: (exactTotal) => {
					knownTotals[idx] = exactTotal;
					reportProgress(true);
				},
				onProgressBytes: (trackBytes) => {
					completedBytes[idx] = trackBytes;
					reportProgress(false);
				},
			});
			completedBytes[idx] = res.bytes;
			knownTotals[idx] = res.bytes;
			cumulativeBytes += res.bytes;
			reportProgress(true);
		}

		remaining();
		emit(options, 'postprocessing');

		let stagedInputPath;
		if (selected.mode === 'durl') {
			if (tracks.length === 1) {
				stagedInputPath = tracks[0].path;
			} else {
				const listFile = path.join(directory, 'concat.txt');
				const concatBody = tracks
					.map((t) => `file '${t.path.replaceAll("'", "'\\''")}'`)
					.join('\n');
				await writeFile(listFile, concatBody, {mode: 0o600});
				const joined = path.join(directory, 'joined.mkv');
				const joinRes = await runProcess(
					binaries.ffmpeg,
					[
						'-hide_banner',
						'-loglevel',
						'error',
						'-nostdin',
						'-y',
						'-f',
						'concat',
						'-safe',
						'0',
						'-i',
						listFile,
						'-c',
						'copy',
						joined,
					],
					{signal: options.signal, timeoutMs: remaining()},
				);
				if (joinRes.code !== 0) {
					throw (
						fileWriteError(joinRes.stderr) ??
						new EngineError('conversion_failed', '无法拼接分段视频文件。')
					);
				}
				stagedInputPath = joined;
			}
		}

		let finalTaskPath;
		let conversionMode;

		if (kind === 'audio') {
			const audioSource = selected.mode === 'dash' ? tracks[0].path : stagedInputPath;
			const outM4a = path.join(directory, 'audio-out.m4a');
			let copied = false;
			if (selected.mode === 'dash' && isAacCodec(selected.audio?.acodec)) {
				const copyRes = await runProcess(
					binaries.ffmpeg,
					[
						'-hide_banner',
						'-loglevel',
						'error',
						'-nostdin',
						'-y',
						'-i',
						audioSource,
						'-vn',
						'-map',
						'0:a:0',
						'-map_metadata',
						'-1',
						'-c:a',
						'copy',
						'-movflags',
						'+faststart',
						outM4a,
					],
					{signal: options.signal, timeoutMs: remaining()},
				);
				copied = copyRes.code === 0;
			}
			if (!copied) {
				await rm(outM4a, {force: true});
				const encRes = await runProcess(
					binaries.ffmpeg,
					[
						'-hide_banner',
						'-loglevel',
						'error',
						'-nostdin',
						'-y',
						'-i',
						audioSource,
						'-vn',
						'-map',
						'0:a:0',
						'-map_metadata',
						'-1',
						'-c:a',
						'aac',
						'-b:a',
						'192k',
						'-movflags',
						'+faststart',
						outM4a,
					],
					{signal: options.signal, timeoutMs: remaining()},
				);
				if (encRes.code !== 0) {
					throw (
						fileWriteError(encRes.stderr) ??
						new EngineError('conversion_failed', '无法封装或转换 M4A 音频文件。')
					);
				}
			}
			finalTaskPath = await realpath(outM4a);
			conversionMode = copied ? 'copy' : 'extract-audio';
		} else {
			let muxedSource;
			if (selected.mode === 'dash') {
				const videoTrack = tracks.find((t) => t.role === 'video');
				const audioTrack = tracks.find((t) => t.role === 'audio');
				const canDirectMp4 =
					isH264Codec(selected.video?.vcodec, selected.video?.codecid) &&
					(!audioTrack || isAacCodec(selected.audio?.acodec));
				const muxTarget = path.join(directory, canDirectMp4 ? 'muxed.mp4' : 'muxed.mkv');
				const muxArgs = [
					'-hide_banner',
					'-loglevel',
					'error',
					'-nostdin',
					'-y',
					'-i',
					videoTrack.path,
					...(audioTrack ? ['-i', audioTrack.path] : []),
					'-map',
					'0:v:0',
					...(audioTrack ? ['-map', '1:a:0'] : []),
					'-map_metadata',
					'-1',
					'-map_chapters',
					'-1',
					'-c',
					'copy',
					...(canDirectMp4 ? ['-movflags', '+faststart', '-f', 'mp4'] : []),
					muxTarget,
				];
				let muxRes = await runProcess(binaries.ffmpeg, muxArgs, {
					signal: options.signal,
					timeoutMs: remaining(),
				});
				if (muxRes.code !== 0 && canDirectMp4) {
					// If raw stream copy into MP4 container failed (e.g. non-MP4 audio packetization),
					// remux into Matroska first and let ensureCompatibleMp4 transcode cleanly.
					await rm(muxTarget, {force: true});
					const fallbackMkv = path.join(directory, 'muxed.mkv');
					muxRes = await runProcess(
						binaries.ffmpeg,
						[
							'-hide_banner',
							'-loglevel',
							'error',
							'-nostdin',
							'-y',
							'-i',
							videoTrack.path,
							...(audioTrack ? ['-i', audioTrack.path] : []),
							'-map',
							'0:v:0',
							...(audioTrack ? ['-map', '1:a:0'] : []),
							'-c',
							'copy',
							fallbackMkv,
						],
						{signal: options.signal, timeoutMs: remaining()},
					);
					if (muxRes.code === 0) muxedSource = fallbackMkv;
				} else if (muxRes.code === 0) {
					muxedSource = muxTarget;
				}
				if (!muxedSource) {
					throw (
						fileWriteError(muxRes.stderr) ??
						new EngineError('conversion_failed', '无法合并 B 站音视频流，请检查 FFmpeg。')
					);
				}
			} else {
				muxedSource = stagedInputPath;
			}

			const conversion = await ensureCompatibleMp4(muxedSource, {
				ffmpegLocation: options.ffmpegLocation,
				ffprobePath: binaries.ffprobe,
				signal: options.signal,
				timeoutMs: remaining(),
			});
			finalTaskPath = conversion.filepath;
			conversionMode = conversion.mode;
		}

		remaining();
		emit(options, 'validating');
		const expectedHasAudio =
			kind === 'audio' ? true : selected.mode === 'dash' ? Boolean(selected.audio) : true;
		const validationInfo = {
			duration: extracted.durationSeconds,
			requested_formats:
				kind === 'audio'
					? [{vcodec: 'none', acodec: 'aac'}]
					: [
							{vcodec: 'h264', acodec: 'none'},
							...(expectedHasAudio ? [{vcodec: 'none', acodec: 'aac'}] : []),
						],
		};
		const validation = await validateMediaOutput(
			finalTaskPath,
			directory,
			validationInfo,
			{
				ffprobePath: binaries.ffprobe,
				signal: options.signal,
				timeoutMs: remaining(),
			},
			kind,
		);

		const publish = kind === 'audio' ? publishAudioFile : publishVideoFile;
		const filepath = await publish(finalTaskPath, {
			title: extracted.title,
			platform: target.platform,
			id: target.id,
			outputDir,
			signal: options.signal,
		});
		successful = true;
		const output = {
			platform: target.platform,
			id: target.id,
			sourceId: extracted.sourceId,
			title: extracted.title,
			engine: 'bilibili-native',
			filepath,
			transport: options.transport ?? 'auto',
			selectionPolicy: kind === 'audio' ? 'best-audio' : 'prefer-native-h264-aac',
			conversion: conversionMode,
			...validation,
		};
		emit(options, 'complete', {filepath, bytes: output.bytes});
		return output;
	} catch (error) {
		if (options.signal?.aborted) throw new EngineError('cancelled', '任务已取消。');
		throw fileWriteError(error) ?? error;
	} finally {
		await rm(directory, {recursive: true, force: true}).catch((error) => {
			if (!successful) throw error;
		});
	}
}
