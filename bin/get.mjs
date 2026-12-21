import {constants, createReadStream} from 'node:fs';
import {createHash} from 'node:crypto';
import {copyFile, lstat, mkdir, mkdtemp, open, realpath, rm, stat} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {parseArgs} from 'node:util';
import {downloadVideo, resolveVideo, resolveTarget, EngineError} from '../src/index.mjs';
import {extractSingleUrl} from '../src/urls.mjs';
import {resolveWithYtDlp, downloadWithYtDlp} from '../src/yt-dlp.mjs';
import {ytDlpCommand} from '../src/dependencies.mjs';
import {downloadAudio, resolveAudio} from '../src/audio.mjs';
import {
	downloadGeneric,
	resolveGeneric,
	readWebArticle,
	webIdentity,
} from '../src/generic-media.mjs';
import {explicitLocalOrigin, webUrl} from '../src/public-http.mjs';
import {siteForHost, siteForPlatform, usesPageMedia} from '../src/sites/index.mjs';
import {browserPostTarget} from '../src/sites/page-posts.mjs';
import {isRednoteHost} from '../src/sites/xiaohongshu.mjs';
import {videoFilename} from '../src/filenames.mjs';
import {importLibrary, libraryRoot, searchLibrary} from '../src/library/index.mjs';
import {entryIdentity, publicUrl, renderWork} from '../src/library/content.mjs';
import {
	hasSession,
	downloadWithSession,
	captureWithSession,
	extractMediaWithSession,
} from './desktop.mjs';
import {normalizeBrowserSpec, siteCookieHeader, withSiteCookies} from './accounts.mjs';
import {browserHeaders, fetchPostPage, preferRicherXEntry} from '../src/library/post-pages.mjs';
import {createProgress, formatGetResult, formatInfoResult, isHumanOutput} from './format.mjs';

const invalid = (message) => new EngineError('invalid_arguments', message);

const HTTP_SHORT_HOSTS = new Set([
	'xhslink.com',
	'www.xhslink.com',
	'v.douyin.com',
	'b23.tv',
	'bili2233.cn',
]);

const SCHEME_LESS_LINK_RE = /^[\w-]+(?:\.[\w-]+)+\//i;
const SAME_ORIGIN_SESSION_PLATFORMS = new Set(['peertube']);
const POST_CAPABLE_PLATFORMS = new Set([
	'xiaohongshu',
	'x',
	'zhihu',
	'threads',
	'instagram',
	'kuaishou',
	'web',
]);

const PAGE_MEDIA_FALLBACK_CODES = [
	'session_required',
	'no_formats',
	'auth_required',
	'login_expired',
	'verification_required',
	'unavailable',
	'network_error',
];

const ANON_FALLBACK_CODES = ['no_formats', 'engine_error'];

const POST_FALLBACK_CODES = [
	'no_formats',
	'no_video',
	'unsupported_content',
	'not_video',
	'session_required',
];

export const GET_HELP = {
	get: `用法: fetchy get <链接或分享文案> [选项]
      fetchy get -i <文件或 -> [选项]

把视频、音频或图文保存到本机资料库，可选另存到指定目录。

选项:
  -o, --output <目录>             另存一份到指定目录
  --audio                         只提取音频（.m4a）
  --subtitles                     同时下载可用字幕（.vtt / .srt）
  --subtitle-langs <语言列表>     字幕语言代码（默认 zh-Hans,zh-Hant,zh,en.*,en）
  -b, --from-browser <浏览器>     临时借用本机浏览器登录态（如 ego、chrome、chrome:Profile 1）
  --no-cookies                    匿名访问，忽略已保存登录态
  --cookies-file <文件>           显式提供 Netscape Cookie 文件
  --max-height <像素>             视频帧高度上限（如 1080）
  --transport auto|hls            YouTube 传输方式（默认 auto）
  --timeout-ms <毫秒>             单条超时（默认 30 分钟）
  -i, --input <文件或 ->          按行或 JSON 数组批量读取链接
  --allow-local                   允许读取本机回环 HTTP 测试地址
  --json                          始终输出原始 JSON
  -h, --help                      显示此帮助`,
	info: `用法: fetchy info <链接或分享文案> [选项]

解析作品标题、时长与可用格式，不下载媒体文件。

选项:
  --audio                         查看音频流信息
  -b, --from-browser <浏览器>     临时借用本机浏览器登录态
  --no-cookies                    匿名访问，忽略已保存登录态
  --cookies-file <文件>           显式提供 Netscape Cookie 文件
  --max-height <像素>             过滤帧高度上限
  --transport auto|hls            YouTube 传输方式
  --timeout-ms <毫秒>             超时时间
  --allow-local                   允许读取本机回环 HTTP 测试地址
  --json                          始终输出原始 JSON
  -h, --help                      显示此帮助`,
	batch: `用法: fetchy batch -i <文件或 -> [选项]
      fetchy batch <链接1> <链接2> ... [选项]

批量保存多条链接，逐行输出 JSON 结果（同 fetchy get -i）。

选项:
  -i, --input <文件或 ->          每行一个链接或 JSON URL 数组（- 表示标准输入）
  -o, --output <目录>             另存一份到指定目录
  --audio                         只提取音频（.m4a）
  --subtitles                     同时下载可用字幕（.vtt / .srt）
  --subtitle-langs <语言列表>     字幕语言代码（默认 zh-Hans,zh-Hant,zh,en.*,en）
  -b, --from-browser <浏览器>     临时借用本机浏览器登录态
  --no-cookies                    匿名访问
  --max-height <像素>             视频帧高度上限
  --timeout-ms <毫秒>             单条超时
  --json                          输出 JSON（批量模式默认启用）
  -h, --help                      显示此帮助`,
};

/**
 * Extract a clean URL from a direct link or mobile share prose at the CLI boundary,
 * unescaping shell-escaped query delimiters, normalizing scheme-less links, and upgrading
 * known mobile HTTP short links to HTTPS without weakening core URL checks.
 */
export function extractCliUrl(input) {
	if (typeof input !== 'string') return '';
	let trimmed = input.trim();
	if (!trimmed) return '';
	// Unescape zsh-pasted `\?`, `\&`, `\=`, `\#` on both bare URLs and share prose.
	trimmed = trimmed.replace(/\\([&?=#])/g, '$1');
	if (!/^[a-z][a-z0-9+.-]*:/i.test(trimmed)) {
		if (SCHEME_LESS_LINK_RE.test(trimmed) && !/[\s<>"\u3000]/.test(trimmed)) {
			trimmed = 'https://' + trimmed;
		} else if (!/https?:\/\//i.test(trimmed)) {
			trimmed = trimmed.replace(
				/(^|[\s<>"\u3000【】（）()])((?:[\w-]+\.)+[a-z]{2,}\/[^\s<>"\u3000]*)/i,
				'$1https://$2',
			);
		}
	}
	// Direct URL with no surrounding prose: keep verbatim (including CJK paths/queries).
	const isBareUrl = /^https?:\/\//i.test(trimmed) && !/[\s<>"\u3000]/.test(trimmed);
	if (isBareUrl) {
		try {
			const parsed = new URL(trimmed);
			const host = parsed.hostname.toLowerCase();
			if (HTTP_SHORT_HOSTS.has(host)) {
				// Short-link paths without a query string are strictly ASCII; trim CJK share text stuck after them,
				// while preserving direct URLs that carry query parameters.
				const cleaned = parsed.search
					? trimmed
					: trimmed.replace(/[\u3001-\u303F\uFF00-\uFFEF\u4E00-\u9FFF].*$/u, '');
				const shortUrl = new URL(cleaned);
				if (shortUrl.protocol === 'http:') shortUrl.protocol = 'https:';
				return shortUrl.href;
			}
			return parsed.href;
		} catch {}
	}
	let candidate = trimmed;
	try {
		candidate = extractSingleUrl(trimmed).href;
	} catch {}
	try {
		const parsed = new URL(candidate);
		if (parsed.protocol === 'http:' && HTTP_SHORT_HOSTS.has(parsed.hostname.toLowerCase())) {
			parsed.protocol = 'https:';
			return parsed.href;
		}
	} catch {}
	return candidate;
}

async function targetFor(input, options) {
	const u = webUrl(input);
	const post = browserPostTarget(u);
	if (post) return post;
	if (siteForHost(u.hostname) && !u.port) return resolveTarget(input, options);
	return {platform: 'web', id: webIdentity(u), url: u.href};
}

async function media(action, target, input, options) {
	const downloading = action === 'get';
	const checkSession = options._hasSession ?? hasSession;
	const lendCookies = options._withSiteCookies ?? withSiteCookies;
	const extractMedia = options._extractMedia ?? extractMediaWithSession;

	if (options.audio && (target.platform === 'web' || target.pageOnly))
		throw invalid('--audio 只支持已适配平台的链接。');
	if (target.pageOnly && target.platform === 'instagram' && !(await checkSession(input))) {
		try {
			return await (downloading ? downloadWithYtDlp : resolveWithYtDlp)(target, {
				...options,
				ytDlpPath: ytDlpCommand(options),
			});
		} catch (error) {
			if (
				![
					'not_video',
					'no_video',
					'no_formats',
					'auth_required',
					'session_required',
					'unavailable',
					'network_error',
					'verification_required',
				].includes(error.code)
			)
				throw error;
		}
	}
	if (target.pageOnly)
		throw new EngineError('no_formats', '请在扩展或 Fetchy 专属浏览器打开此帖以读取图文。');
	const category = siteForPlatform(target.platform)?.kind;
	const signedIn = !options.publicOnly && !options.cookiesFile;
	if (target.platform === 'web') {
		let priorSessionError = null;
		// A generic site signed in through Fetchy is read by WebKit with its own storage.
		if (downloading && signedIn && (await checkSession(input))) {
			try {
				return await downloadWithSession(input, options);
			} catch (error) {
				if (!['no_formats', 'network_error', 'unavailable'].includes(error.code)) throw error;
				// An explicitly opened loopback site may also be a signed-in article.
				if (explicitLocalOrigin(input, true) && !options.localOrigin && error.code === 'no_formats')
					throw error;
				priorSessionError = error;
			}
		}
		try {
			return await (downloading ? downloadGeneric : resolveGeneric)(input, options);
		} catch (e) {
			if (e.code === 'auth_required')
				throw new EngineError(e.code, '该页面要求登录。运行 fetchy login <原链接> 登录后重试。');
			if (priorSessionError && priorSessionError.code !== 'no_formats' && e.code === 'no_formats')
				throw priorSessionError;
			throw e;
		}
	}
	const run = (cookiesFile) => {
		const settings = cookiesFile ? {...options, cookiesFile} : options;
		const asAudio = () =>
			(downloading ? downloadAudio : resolveAudio)(target.url, {
				...settings,
				audioFromVideo: !['audio', 'mixed'].includes(category),
			});
		if (category === 'audio' || options.audio) return asAudio();
		return (downloading ? downloadVideo : resolveVideo)(target.url, settings).catch((e) => {
			if (category === 'mixed' && e.code === 'no_video') return asAudio();
			throw e;
		});
	};
	// A site signed in through Fetchy or a local browser lends its cookies for this request only.
	if (!signedIn) return run(options.cookiesFile);
	let lentCookies = false;
	const runTracked = (cookiesFile) => {
		lentCookies = Boolean(cookiesFile);
		return run(cookiesFile);
	};
	try {
		return await lendCookies(input, runTracked, {
			fromBrowser: options.fromBrowser,
			onAuthSource: (info) => {
				try {
					options.onProgress?.({stage: 'auth', ...info});
				} catch {}
			},
		});
	} catch (error) {
		const isRednoteAudio =
			options.audio &&
			target.platform === 'xiaohongshu' &&
			isRednoteHost(new URL(target.url).hostname);

		// Platforms whose media URLs live in signed-in page JS state (Douyin, Xiaohongshu)
		// fall back to Fetchy's signed-in WebKit extractor + browser download engine.
		let triedPageMedia = false;
		if (
			!options.audio &&
			usesPageMedia(target.platform) &&
			PAGE_MEDIA_FALLBACK_CODES.includes(error.code) &&
			(await checkSession(input))
		) {
			triedPageMedia = true;
			try {
				try {
					options.onProgress?.({
						stage: 'extracting',
						engine: 'browser',
						reason: '使用已登录会话解析页面媒体',
					});
				} catch {}
				const pageMedia = await extractMedia(target, options);
				return await (downloading ? downloadVideo : resolveVideo)(target.url, {
					...options,
					engine: 'browser',
					pageMedia,
				});
			} catch (browserError) {
				if (
					browserError?.code === 'missing_audio' ||
					(browserError?.code === 'output_invalid' &&
						(browserError?.reason === 'missing_audio' || browserError?.warning === 'missing_audio'))
				) {
					const missingAudio = new EngineError(
						'missing_audio',
						browserError.message || '下载文件缺少有效音轨，所有候选视频流均无音频。',
					);
					missingAudio.reason = 'missing_audio';
					missingAudio.warning = 'missing_audio';
					if (browserError.details) missingAudio.details = browserError.details;
					throw missingAudio;
				}
				if (
					[
						'no_formats',
						'not_video',
						'identity_mismatch',
						'cancelled',
						'timeout',
						'verification_required',
						'login_required',
						'auth_required',
						'unavailable',
						'output_invalid',
					].includes(browserError.code)
				)
					throw browserError;
			}
		}

		// When implicit cookies break a public video (e.g. YouTube challenge or stale cookies),
		// retry once anonymously before surfacing the error.
		if (
			lentCookies &&
			!options.fromBrowser &&
			!usesPageMedia(target.platform) &&
			ANON_FALLBACK_CODES.includes(error.code)
		) {
			try {
				try {
					options.onProgress?.({
						stage: 'retrying',
						engine: 'yt-dlp',
						reason: '带登录态解析失败，尝试匿名方式',
					});
				} catch {}
				const fallbackResult = await run(undefined);
				return {...fallbackResult, cookieFallback: 'anonymous'};
			} catch {}
		}

		if (
			!downloading ||
			triedPageMedia ||
			isRednoteAudio ||
			!SAME_ORIGIN_SESSION_PLATFORMS.has(target.platform) ||
			!['no_formats', 'network_error', 'unavailable'].includes(error.code) ||
			!(await checkSession(input))
		)
			throw error;
		try {
			return await downloadWithSession(input, options);
		} catch (sessionError) {
			if (sessionError?.code === 'no_formats') throw error;
			throw sessionError;
		}
	}
}

const cloneFile = (from, to) =>
	copyFile(from, to, constants.COPYFILE_EXCL | constants.COPYFILE_FICLONE);
async function copyResult(source, dir, record, ext) {
	await mkdir(dir, {recursive: true});
	const name = videoFilename(record.title, record).slice(0, -4);
	const size = (await stat(source)).size;
	for (let n = 1; n <= 1000; n++) {
		const file = path.resolve(dir, name + (n === 1 ? '' : ' (' + n + ')') + ext);
		try {
			await cloneFile(source, file);
			return file;
		} catch (e) {
			if (e.code !== 'EEXIST') throw e;
		}
		const existing = await lstat(file);
		if (existing.isFile() && existing.size === size) {
			const digest = createHash('sha256');
			for await (const bytes of createReadStream(file)) digest.update(bytes);
			if (digest.digest('hex') === path.basename(source, path.extname(source))) return file;
		}
	}
	throw new EngineError('output_exists', '保存目录有过多同名文件。');
}

function subtitleOutputSuffix(name, archivePath) {
	const ext = path.extname(archivePath).toLowerCase() || path.extname(name || '').toLowerCase();
	const langMatch = /\.([A-Za-z0-9_-]{1,32})\.(?:vtt|srt)$/i.exec(name || '');
	return langMatch ? `.${langMatch[1]}${ext}` : ext;
}

async function copySubtitleResult(source, dir, mediaFilepath, attachmentName) {
	await mkdir(dir, {recursive: true});
	const stem = path.basename(mediaFilepath, path.extname(mediaFilepath));
	const suffix = subtitleOutputSuffix(attachmentName, source);
	const size = (await stat(source)).size;
	for (let n = 1; n <= 1000; n++) {
		const file = path.resolve(dir, stem + (n === 1 ? '' : ' (' + n + ')') + suffix);
		try {
			await cloneFile(source, file);
			return file;
		} catch (e) {
			if (e.code !== 'EEXIST') throw e;
		}
		const existing = await lstat(file);
		if (existing.isFile() && existing.size === size) {
			const digest = createHash('sha256');
			for await (const bytes of createReadStream(file)) digest.update(bytes);
			if (digest.digest('hex') === path.basename(source, path.extname(source))) return file;
		}
	}
	throw new EngineError('output_exists', '保存目录有过多同名文件。');
}

async function exportPost(record, root, destination) {
	const output = path.resolve(destination);
	await mkdir(output, {recursive: true});
	const title = videoFilename(record.title, record).slice(0, -4);
	const dir = await mkdtemp(path.join(output, title + '-'));
	try {
		const files = new Set(record.attachments.map((a) => a.path).filter(Boolean));
		if (files.size) await mkdir(path.join(dir, 'media'));
		for (const relative of files) {
			if (!/^media[/\\][a-f0-9]{64}\.[a-z0-9]+$/.test(relative))
				throw new EngineError('invalid_attachment', '无效附件路径。');
			const from = path.join(root, relative),
				to = path.join(dir, relative);
			await cloneFile(from, to);
		}
		return await renderWork(dir, record, path.join(dir, 'index.html'));
	} catch (e) {
		await rm(dir, {recursive: true, force: true});
		throw e;
	}
}

export function capturePostPage(url, options) {
	return captureWithSession(url, options);
}

async function postFor(target, input, settings, error, action) {
	if (settings.audio) throw error;
	if (settings.maxHeight !== undefined && error.code === 'no_formats') throw error;
	if (!target.pageOnly && !POST_CAPABLE_PLATFORMS.has(target.platform)) throw error;
	const checkSession = settings._hasSession ?? hasSession;
	const capturePost = settings._captureWithSession ?? captureWithSession;
	const readPost = settings._fetchPostPage ?? fetchPostPage;
	const regional = target.platform === 'xiaohongshu' && isRednoteHost(new URL(target.url).hostname);
	const isX = target.platform === 'x';
	if (!regional && action === 'info' && !isX && error.code !== 'no_formats') throw error;
	if (!regional && !target.pageOnly && !POST_FALLBACK_CODES.includes(error.code)) throw error;
	let entry;
	let captureError = null;
	if (regional) {
		if (
			settings.publicOnly ||
			settings.cookiesFile ||
			!['unsupported_content', 'no_formats', 'no_video', 'not_video'].includes(error.code)
		)
			throw error;
		// yt-dlp's Xiaohongshu extractor only handles the domestic website.
		try {
			entry = await readPost(
				{...target, sourceUrl: target.url},
				{
					cookieHeader: (u) => siteCookieHeader(u, {fromBrowser: settings.fromBrowser}),
					signal: settings.signal,
					timeoutMs: settings.timeoutMs,
				},
			);
		} catch (pageError) {
			if (pageError.code === 'source_unavailable' || [404, 410].includes(pageError.httpStatus))
				throw new EngineError('unavailable', '该页面未提供这篇笔记。');
			throw pageError;
		}
	} else if (
		!settings.publicOnly &&
		!settings.cookiesFile &&
		((await checkSession(input)) || target.pageOnly)
	) {
		try {
			const page = await capturePost(input, {
				...settings,
				...(target.platform !== 'web'
					? {expectedPlatform: target.platform, expectedId: target.id}
					: {}),
			});
			if (page?.type === 'post') entry = page.entry;
		} catch (err) {
			captureError = err;
			if (err?.code === 'identity_mismatch') throw err;
			if (
				!isX &&
				target.pageOnly &&
				['auth_required', 'login_required', 'verification_required'].includes(err?.code)
			) {
				throw err;
			}
			if (!isX) throw error;
		}
	} else if (target.platform === 'web' && error.code === 'no_formats') {
		try {
			entry = await readWebArticle(input, {
				...settings,
				signal: AbortSignal.any([
					AbortSignal.timeout(settings.timeoutMs || 30000),
					...(settings.signal ? [settings.signal] : []),
				]),
			});
		} catch {
			throw error;
		}
	}
	if (isX && (!entry || !entry.bodyComplete || (!entry.body && !entry.attachments?.length))) {
		try {
			const fallback = await readPost(
				{...target, sourceUrl: target.url},
				{
					cookieHeader:
						settings.publicOnly || settings.cookiesFile
							? undefined
							: (u) => siteCookieHeader(u, {fromBrowser: settings.fromBrowser}),
					signal: settings.signal,
					localOrigin: settings.localOrigin,
					timeoutMs: settings.timeoutMs,
				},
			);
			if (fallback) {
				entry = entry ? preferRicherXEntry(entry, fallback) : fallback;
			}
		} catch (pageError) {
			if (pageError?.code === 'identity_mismatch') throw pageError;
			if (
				!entry &&
				target.pageOnly &&
				['auth_required', 'login_required', 'verification_required'].includes(captureError?.code)
			) {
				throw captureError;
			}
		}
	}
	if (!entry || (!entry.body && !entry.attachments?.length)) {
		if (
			target.pageOnly &&
			['auth_required', 'login_required', 'verification_required'].includes(captureError?.code)
		) {
			throw captureError;
		}
		throw error;
	}
	if (target.platform !== 'web' && (entry.platform !== target.platform || entry.id !== target.id))
		throw new EngineError('identity_mismatch', '页面与所请求的作品不符。');
	return entry;
}

/** The durable archive owns one copy. A user-selected output directory gets a named file. */
export async function getOne(action, input, options = {}) {
	const cleanInput = extractCliUrl(input);
	const localOrigin = explicitLocalOrigin(cleanInput, options.allowLocal);
	const target = await targetFor(cleanInput, options);
	const source = target.platform === 'web' ? cleanInput : target.url;
	const settings = {...options, localOrigin};
	if (action === 'info') {
		try {
			return await media(action, target, source, settings);
		} catch (error) {
			const entry = await postFor(target, source, settings, error, action);

			return {
				platform: entry.platform,
				id: entry.id,
				title: entry.title,
				kind: 'post',
				bodyComplete: entry.bodyComplete,
				attachments: entry.attachments.map((a) => ({kind: a.kind})),
				formats: [],
			};
		}
	}
	const root = libraryRoot(options);
	const tmp = await realpath(await mkdtemp(path.join(tmpdir(), 'fetchy-get-')));
	try {
		let result;
		try {
			result = await media(action, target, source, {...settings, outputDir: tmp});
		} catch (error) {
			if (
				options.publicOnly ||
				options.audio ||
				(options.maxHeight !== undefined && error.code === 'no_formats') ||
				!POST_FALLBACK_CODES.includes(error.code)
			)
				throw error;
			const entry = await postFor(target, source, settings, error, action);
			const {stageAttachments} = await import('../native/library-bridge.mjs');
			// Media hosts often check that the request comes from the post's site.
			await stageAttachments([entry], tmp, null, {
				...settings,
				headers: {
					'user-agent': browserHeaders()['user-agent'],
					referer: new URL(entry.sourceUrl || source).origin + '/',
				},
			});
			try {
				options.onProgress?.({stage: 'saving'});
			} catch {}
			const task = await importLibrary(
				{version: 1, items: [entry]},
				{
					root,
					sourceDir: tmp,
					signal: options.signal,
					outputDir: options.directFiles ? options.outputDir : undefined,
				},
			);
			if (!task.items[0]?.filepath) throw new EngineError('output_invalid', '无法写入离线正文。');
			const [record] = await searchLibrary({key: task.items[0].key}, {root});
			const filepath = options.directFiles
				? record.savedFiles?.[0] || record.savedDir || record.filepath
				: options.outputDir
					? await exportPost(record, root, options.outputDir)
					: record.filepath;
			return {
				platform: entry.platform,
				id: entry.id,
				title: entry.title,
				kind: 'post',
				engine: 'article',
				filepath,
				offlinePage: task.items[0].filepath,
				taskId: task.id,
				status: task.items[0].status,
			};
		}
		if (
			target.platform !== 'web' &&
			(result.platform !== target.platform || result.id !== target.id)
		)
			throw new EngineError('identity_mismatch', '媒体与所请求的作品不符。');
		const isAudio = result.kind === 'audio',
			kind = isAudio ? 'audio' : 'video';
		const subtitleAttachments = Array.isArray(result.subtitles)
			? result.subtitles
					.filter((subPath) => typeof subPath === 'string' && subPath)
					.map((subPath) => {
						const ext = path.extname(subPath).toLowerCase();
						return {
							kind: 'subtitle',
							mimeType: ext === '.srt' ? 'application/x-subrip' : 'text/vtt',
							name: path.basename(subPath),
							path: path.relative(tmp, subPath),
						};
					})
			: [];
		const entry = {
			platform: target.platform,
			id: target.id,
			sourceUrl: target.url,
			title:
				options.title ||
				result.title ||
				path.basename(result.filepath, path.extname(result.filepath)),
			kind,
			body: '',
			bodyComplete: true,
			attachments: [
				{
					kind,
					mimeType: isAudio ? 'audio/mp4' : 'video/mp4',
					name: path.basename(result.filepath),
					path: path.relative(tmp, result.filepath),
				},
				...subtitleAttachments,
			],
		};
		try {
			options.onProgress?.({stage: 'saving'});
		} catch {}
		const task = await importLibrary(
			{version: 1, items: [entry]},
			{
				root,
				sourceDir: tmp,
				signal: options.signal,
				...(options.ffprobePath !== undefined ? {ffprobePath: options.ffprobePath} : {}),
				outputDir: options.directFiles ? options.outputDir : undefined,
			},
		);
		const {key} = entryIdentity(entry);
		const [record] = await searchLibrary({key}, {root});
		const saved = record?.attachments.find((a) => a.kind === kind && a.path);
		if (!saved) throw new EngineError('output_invalid', '媒体未能写入资料库。');
		const archivePath = path.join(root, saved.path);
		const filepath = options.directFiles
			? saved.savedPath || record.savedFiles?.[0] || archivePath
			: options.outputDir
				? await copyResult(archivePath, options.outputDir, record, isAudio ? '.m4a' : '.mp4')
				: archivePath;
		let outputSubtitles;
		if (options.subtitles === true || Array.isArray(result.subtitles)) {
			const savedSubs = (record?.attachments ?? []).filter((a) => a.kind === 'subtitle' && a.path);
			outputSubtitles = [];
			for (const sub of savedSubs) {
				const subArchivePath = path.join(root, sub.path);
				if (options.directFiles) {
					outputSubtitles.push(sub.savedPath || subArchivePath);
				} else if (options.outputDir) {
					outputSubtitles.push(
						await copySubtitleResult(subArchivePath, options.outputDir, filepath, sub.name),
					);
				} else {
					outputSubtitles.push(subArchivePath);
				}
			}
		}
		return {
			...result,
			platform: entry.platform,
			id: record.id,
			title: record.title || entry.title,
			filepath,
			...(outputSubtitles !== undefined ? {subtitles: outputSubtitles} : {}),
			taskId: task.id,
			offlinePage: record.filepath,
			status: task.items[0].status,
		};
	} finally {
		await rm(tmp, {recursive: true, force: true});
	}
}

async function readInputs(filename) {
	const handle = filename === '-' ? null : await open(filename, 'r');
	const stream = handle ? handle.createReadStream() : process.stdin;
	let len = 0;
	const chunks = [];
	try {
		for await (const chunk of stream) {
			len += Buffer.byteLength(chunk);
			if (len > 8 * 1024 ** 2) throw invalid('输入文件过大。');
			chunks.push(Buffer.from(chunk));
		}
	} finally {
		await handle?.close();
	}
	const s = Buffer.concat(chunks).toString('utf8').trim();
	if (s.startsWith('[')) {
		let a;
		try {
			a = JSON.parse(s);
		} catch {
			throw invalid('请输入 JSON URL 数组或每行一个链接。');
		}
		if (!Array.isArray(a) || !a.every((v) => typeof v === 'string'))
			throw invalid('需要 URL 字符串数组。');
		return a;
	}
	return s
		.split(/\r?\n/)
		.map((v) => v.trim())
		.filter(Boolean);
}

function collapseShareProse(positionals) {
	if (positionals.length <= 1) return positionals;
	const hasPlainWord = positionals.some((p) => !/https?:\/\/|^[\w-]+(?:\.[\w-]+)+\//i.test(p));
	if (!hasPlainWord) return positionals;
	const joined = positionals.join(' ');
	try {
		extractSingleUrl(joined);
		return [joined];
	} catch {
		return positionals;
	}
}

export async function runGetCommand(action, args) {
	const {values, positionals} = parseArgs({
		args,
		allowPositionals: true,
		options: {
			input: {type: 'string', short: 'i'},
			output: {type: 'string', short: 'o'},
			audio: {type: 'boolean'},
			subtitles: {type: 'boolean'},
			'subtitle-langs': {type: 'string'},
			'allow-local': {type: 'boolean'},
			'max-height': {type: 'string'},
			'cookies-file': {type: 'string'},
			'from-browser': {type: 'string', short: 'b'},
			'no-cookies': {type: 'boolean'},
			public: {type: 'boolean'},
			'timeout-ms': {type: 'string'},
			transport: {type: 'string'},
			json: {type: 'boolean'},
			help: {type: 'boolean', short: 'h'},
		},
	});
	if (values.help) {
		console.log(GET_HELP[action] ?? GET_HELP.get);
		return;
	}
	const publicOnly = Boolean(values['no-cookies'] || values.public);
	if (values['cookies-file'] && (values['from-browser'] || publicOnly))
		throw invalid('不能同时使用 --cookies-file 与 --from-browser / --no-cookies。');
	if (values['from-browser'] && publicOnly)
		throw invalid('不能同时使用 --from-browser 与 --no-cookies。');
	if (values['from-browser']) normalizeBrowserSpec(values['from-browser']);
	if (values['subtitle-langs'] !== undefined && !values['subtitle-langs'].trim())
		throw invalid('--subtitle-langs 不能为空。');

	const numericOpts = {};
	for (const [name, key] of [
		['timeout-ms', 'timeoutMs'],
		['max-height', 'maxHeight'],
	]) {
		if (values[name] !== undefined) {
			const n = Number(values[name]);
			if (!Number.isSafeInteger(n) || n < 1 || n > 2147483647)
				throw invalid('超时和高度必须为正整数。');
			numericOpts[key] = n;
		}
	}

	const normalizedPositionals = values.input ? positionals : collapseShareProse(positionals);
	const inputs = [
		...normalizedPositionals,
		...(values.input ? await readInputs(values.input) : []),
	];
	if (!inputs.length || inputs.length > 10000 || (action === 'info' && inputs.length !== 1))
		throw invalid('需要有效的链接或 -i 输入文件。');
	const singleMode = inputs.length === 1 && !values.input && action !== 'batch';
	const human = isHumanOutput(values.json) && singleMode;
	const progress = createProgress({json: values.json});
	const controller = new AbortController();
	const cancel = () => controller.abort();
	process.once('SIGINT', cancel);
	try {
		for (const [i, input] of inputs.entries()) {
			try {
				const opt = {
					outputDir: values.output,
					audio: values.audio,
					subtitles: Boolean(values.subtitles),
					...(values['subtitle-langs'] !== undefined
						? {subtitleLangs: values['subtitle-langs']}
						: {}),
					allowLocal: values['allow-local'],
					cookiesFile: values['cookies-file'],
					fromBrowser: values['from-browser'],
					publicOnly,
					transport: values.transport,
					...numericOpts,
					signal: controller.signal,
					onProgress: (event) => progress.update(event),
				};
				const result = await getOne(action === 'info' ? 'info' : 'get', input, opt);
				progress.clear();
				if (human) {
					console.log(
						action === 'info'
							? formatInfoResult(result)
							: formatGetResult(result, {usedOutputDir: Boolean(values.output)}),
					);
				} else {
					console.log(JSON.stringify(result));
				}
				if (result.status === 'partial') process.exitCode = 1;
			} catch (e) {
				progress.clear();
				const known = e instanceof EngineError || /^[a-z][a-z_]+$/.test(e?.code);
				const error = {
					code: known ? e.code : 'engine_error',
					message: known ? e.message : '无法完成此任务。',
					...(e?.warning ? {warning: e.warning} : {}),
				};
				// One link on the command line fails as a command; a list (-i) reports each line.
				if (singleMode) {
					const singleErr = new EngineError(error.code, error.message);
					if (e?.warning) singleErr.warning = e.warning;
					singleErr.context = {
						fromBrowser: values['from-browser'],
						input,
					};
					throw singleErr;
				}
				console.log(JSON.stringify({index: i, sourceUrl: publicUrl(input), error}));
				process.exitCode = 1;
			}
			if (controller.signal.aborted) {
				process.exitCode = 130;
				break;
			}
		}
	} finally {
		progress.clear();
		process.removeListener('SIGINT', cancel);
	}
}
