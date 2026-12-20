import {openWeb, readBounded} from '../public-http.mjs';
import {problem} from './storage.mjs';
import {matchingTarget} from '../urls.mjs';

// Post pages are read as HTML, either by the extension with a same-site request
// from the user's tab or by the native worker with the desktop sign-in. Parsing
// happens only here so both routes produce the same entry.
export const PAGE_LIMIT = 8 * 1024 * 1024;
const MEDIA_HOSTS = {
	xiaohongshu: ['xhscdn.com', 'xhsimg.com', 'xiaohongshu.com'],
	zhihu: ['zhimg.com'],
	x: ['pbs.twimg.com', 'video.twimg.com'],
};
const isHost = (host, domain) => host === domain || host.endsWith('.' + domain);

// Only a test may name a loopback origin, as with the other page readers.
function mediaUrl(raw, platform, loopback) {
	if (typeof raw !== 'string' || !raw) return null;
	let u;
	try {
		if (loopback && raw.startsWith(loopback + '/')) return new URL(raw).href;
		u = new URL(raw.replace(/^\/\//, 'https://').replace(/^http:\/\//i, 'https://'));
	} catch {
		return null;
	}
	if (u.protocol !== 'https:' || u.username || u.password || u.port) return null;
	const hosts = MEDIA_HOSTS[platform];
	const regionalMedia =
		platform === 'xiaohongshu' &&
		['sns-web-i10.rednotecdn.com', 'sns-v8.rednotecdn.com', 'sns-v8-ae.rednotecdn.com'].includes(
			u.hostname,
		);
	if (hosts && !regionalMedia && !hosts.some((d) => isHost(u.hostname, d))) return null;
	if (platform === 'x') {
		if (
			u.hostname === 'pbs.twimg.com' &&
			/^\/(?:profile_images|profile_banners|emoji|hashflags)\//i.test(u.pathname)
		)
			return null;
		if (u.hostname === 'pbs.twimg.com' && u.pathname.startsWith('/media/')) {
			if (/:(?:small|medium|large|thumb|orig)$/i.test(u.pathname)) {
				u.pathname = u.pathname.replace(/:(?:small|medium|large|thumb|orig)$/i, '');
				u.searchParams.set('name', 'orig');
			} else if (u.searchParams.has('name') || u.searchParams.has('format')) {
				u.searchParams.set('name', 'orig');
			}
		}
	}
	u.hash = '';
	return u.href;
}
const mediaFor = (loopback) => {
	const fn = (kind, raw, platform, alt = '') => {
		const url = mediaUrl(raw, platform, loopback);
		return url ? {kind, url, alt} : {kind, missing: true, alt};
	};
	fn.resolve = (raw, platform) => mediaUrl(raw, platform, loopback);
	return fn;
};

// Some sites serialise their state as a JavaScript literal with bare `undefined`,
// `NaN`/`Infinity`, or constructors like `new Map([])` / `new Set([])`.
export function looseJson(source) {
	let out = '',
		inString = false,
		quote = '';
	const skipBalancedParens = (start) => {
		let depth = 0,
			str = false,
			q = '';
		for (let j = start; j < source.length; j++) {
			const ch = source[j];
			if (str) {
				if (ch === '\\') j++;
				else if (ch === q) str = false;
				continue;
			}
			if (ch === '"' || ch === "'") {
				str = true;
				q = ch;
			} else if (ch === '(') {
				depth++;
			} else if (ch === ')') {
				depth--;
				if (depth === 0) return j;
			}
		}
		return -1;
	};
	for (let i = 0; i < source.length; i++) {
		const c = source[i];
		if (inString) {
			out += c;
			if (c === '\\') out += source[++i] ?? '';
			else if (c === quote) inString = false;
			continue;
		}
		if (c === '"' || c === "'") {
			inString = true;
			quote = c;
			out += c;
			continue;
		}
		const prev = source[i - 1] ?? '';
		if (!/[\w$]/.test(prev)) {
			if (source.startsWith('undefined', i) && !/[\w$]/.test(source[i + 9] ?? '')) {
				out += 'null';
				i += 8;
				continue;
			}
			if (source.startsWith('NaN', i) && !/[\w$]/.test(source[i + 3] ?? '')) {
				out += 'null';
				i += 2;
				continue;
			}
			if (source.startsWith('Infinity', i) && !/[\w$]/.test(source[i + 8] ?? '')) {
				if (out.endsWith('-')) out = out.slice(0, -1);
				out += 'null';
				i += 7;
				continue;
			}
			if (source.startsWith('new ', i)) {
				const ctor = /^new\s+(?:Map|Set|Date)\s*\(/.exec(source.slice(i));
				if (ctor) {
					const end = skipBalancedParens(i + ctor[0].length - 1);
					if (end !== -1) {
						out += 'null';
						i = end;
						continue;
					}
				}
			}
		}
		out += c;
	}
	return JSON.parse(out);
}

function scriptAfter(html, marker) {
	const start = html.indexOf(marker);
	if (start === -1) return null;
	const end = html.indexOf('</script>', start);
	if (end === -1) return null;
	return html
		.slice(start + marker.length, end)
		.trim()
		.replace(/;$/, '');
}
const decode = (s) =>
	s
		.replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)))
		.replace(/&#x([\da-f]+);/gi, (_, n) => String.fromCodePoint(parseInt(n, 16)))
		.replaceAll('&quot;', '"')
		.replaceAll('&#39;', "'")
		.replaceAll('&lt;', '<')
		.replaceAll('&gt;', '>')
		.replaceAll('&nbsp;', ' ')
		.replaceAll('&amp;', '&');

function postPageError(finalUrl) {
	const path = (() => {
		try {
			return new URL(finalUrl).pathname;
		} catch {
			return '';
		}
	})();
	if (/captcha|verify|security-check/i.test(path))
		return problem('verification_required', 'The site asked for verification.');
	if (/(?:^|\/)(?:website-)?login|signin|passport/i.test(path))
		return problem('login_required', 'The site asked for sign-in.');
	return problem('source_unavailable', 'The page did not contain this post.');
}

function entry(platform, id, sourceUrl, fields) {
	return {
		platform,
		id,
		sourceUrl,
		title: '',
		author: '',
		body: '',
		bodyFormat: 'text',
		bodyComplete: false,
		attachments: [],
		...fields,
	};
}

function nonNegativeNumber(value) {
	if ((typeof value !== 'number' && typeof value !== 'string') || value === '') return null;
	const n = Number(value);
	return Number.isFinite(n) && n >= 0 ? n : null;
}

function xhsAudioCodecState(value) {
	if (typeof value !== 'string') return 'unknown';
	const cleaned = value.trim();
	if (!cleaned || /^(?:none|no|null|mute|muted|silent)$/i.test(cleaned)) return 'absent';
	return 'present';
}

function xhsStreamAudioScore(item, family) {
	let hasExplicitNo = false;
	let hasExplicitYes = false;

	if (
		item.hasAudio === false ||
		item.videoOnly === true ||
		item.noAudio === true ||
		item.mute === true ||
		item.muted === true ||
		item.audio === false ||
		item.audioStream === false ||
		(item.audioFileId !== undefined && item.audioFileId !== null && item.audioFileId !== '')
	) {
		hasExplicitNo = true;
	}
	if (item.hasAudio === true || item.audio === true || item.audioStream === true) {
		hasExplicitYes = true;
	}

	const codecState = xhsAudioCodecState(item.audioCodec);
	if (codecState === 'absent') hasExplicitNo = true;
	else if (codecState === 'present') hasExplicitYes = true;

	const audioBitrate = nonNegativeNumber(item.audioBitrate);
	if (audioBitrate === 0) hasExplicitNo = true;
	else if (audioBitrate !== null && audioBitrate > 0) hasExplicitYes = true;

	const audioChannels = nonNegativeNumber(item.audioChannels);
	if (audioChannels === 0) hasExplicitNo = true;
	else if (audioChannels !== null && audioChannels > 0) hasExplicitYes = true;

	for (const nested of [item.audio, item.audioStream]) {
		if (typeof nested === 'string') {
			const trimmed = nested.trim();
			if (/^https?:\/\//i.test(trimmed) || /^(?:none|no|null|false)$/i.test(trimmed)) {
				hasExplicitNo = true;
			} else if (trimmed) {
				hasExplicitYes = true;
			}
		} else if (nested && typeof nested === 'object' && !Array.isArray(nested)) {
			if (
				(typeof nested.masterUrl === 'string' && nested.masterUrl) ||
				(typeof nested.url === 'string' && nested.url) ||
				(typeof nested.src === 'string' && nested.src)
			) {
				hasExplicitNo = true;
			} else {
				const nestedCodec = xhsAudioCodecState(nested.codec ?? nested.audioCodec);
				if (nestedCodec === 'absent') hasExplicitNo = true;
				else if (nestedCodec === 'present') hasExplicitYes = true;
				const nestedBitrate = nonNegativeNumber(nested.bitrate ?? nested.audioBitrate);
				if (nestedBitrate === 0) hasExplicitNo = true;
				else if (nestedBitrate !== null && nestedBitrate > 0) hasExplicitYes = true;
				const nestedChannels = nonNegativeNumber(nested.channels ?? nested.audioChannels);
				if (nestedChannels === 0) hasExplicitNo = true;
				else if (nestedChannels !== null && nestedChannels > 0) hasExplicitYes = true;
			}
		}
	}

	const codecList = [item.codecs, item.codec, item.mimeType].find(
		(v) => typeof v === 'string' && v,
	);
	if (codecList) {
		if (/\b(?:mp4a(?:\.[\da-f.]+)?|aac|opus|mp3|vorbis|flac|ac-?3|ec-?3)\b/i.test(codecList)) {
			hasExplicitYes = true;
		} else if (/\b(?:avc1|hvc1|hev1|av01|vp0?9)\b/i.test(codecList) && !codecList.includes(',')) {
			hasExplicitNo = true;
		}
	}

	const streamType = typeof item.streamType === 'string' ? item.streamType : '';
	const format = typeof item.format === 'string' ? item.format : '';
	const streamDesc = typeof item.streamDesc === 'string' ? item.streamDesc : '';
	const familyName = typeof family === 'string' ? family : '';
	const videoOnlyRe = /(?:video[_-]?only|no[_-]?audio|silent|mute|pure[_-]?video|dash[_-]?video)/i;
	if (
		(streamType && (videoOnlyRe.test(streamType) || /^video$/i.test(streamType.trim()))) ||
		(format && videoOnlyRe.test(format)) ||
		(streamDesc && /(?:video[_-]?only|no[_-]?audio|无音|静音)/i.test(streamDesc)) ||
		(familyName && videoOnlyRe.test(familyName))
	) {
		hasExplicitNo = true;
	} else if (streamType && /(?:mux|audio[_-]?video|^av$)/i.test(streamType.trim())) {
		hasExplicitYes = true;
	}
	if (
		!hasExplicitYes &&
		((format && /^dash$/i.test(format.trim())) || (streamType && /^dash$/i.test(streamType.trim())))
	) {
		hasExplicitNo = true;
	}

	if (hasExplicitNo) return 0;
	if (hasExplicitYes) return 2;
	return 1;
}

function xhsVideoCodecScore(value) {
	if (typeof value !== 'string') return 0;
	if (/^(?:h264|avc|ef4)$/i.test(value.trim())) return 2;
	if (/^(?:h265|hevc)$/i.test(value.trim())) return 1;
	return 0;
}

function extractXhsVideoCandidates(note, resolveUrl) {
	const streams = note.video?.media?.stream;
	if (!streams || typeof streams !== 'object' || Array.isArray(streams)) return [];
	const ranked = [];
	for (const [family, items] of Object.entries(streams)) {
		if (!Array.isArray(items)) continue;
		for (const item of items) {
			if (!item || typeof item !== 'object') continue;
			const rawUrls = [item.masterUrl, ...(Array.isArray(item.backupUrls) ? item.backupUrls : [])];
			const urls = [];
			for (const raw of rawUrls) {
				const resolved = resolveUrl(raw);
				if (resolved && !urls.includes(resolved)) urls.push(resolved);
			}
			if (!urls.length) continue;
			const width = Number(item.width);
			const height = Number(item.height);
			const area = width > 0 && height > 0 ? width * height : 0;
			const fps = Number(item.fps) > 0 ? Number(item.fps) : 0;
			const bitrate =
				Number(item.avgBitrate ?? item.bitRate) > 0 ? Number(item.avgBitrate ?? item.bitRate) : 0;
			ranked.push({
				audioScore: xhsStreamAudioScore(item, family),
				area,
				fps,
				vcodecScore: xhsVideoCodecScore(item.videoCodec),
				bitrate,
				urls,
			});
		}
	}
	ranked.sort(
		(a, b) =>
			b.audioScore - a.audioScore ||
			b.area - a.area ||
			b.fps - a.fps ||
			b.vcodecScore - a.vcodecScore ||
			b.bitrate - a.bitrate,
	);
	const candidates = [];
	for (const stream of ranked) {
		for (const u of stream.urls) {
			if (!candidates.includes(u)) candidates.push(u);
		}
	}
	return candidates;
}

function xiaohongshu(id, html, sourceUrl, media) {
	const raw = scriptAfter(html, 'window.__INITIAL_STATE__=');
	if (!raw) return null;
	let state;
	try {
		state = looseJson(raw);
	} catch {
		return null;
	}
	const note = state?.note?.noteDetailMap?.[id]?.note;
	if (!note || note.noteId !== id) return null;
	const attachments = [];
	if (note.type === 'video') {
		const candidates = extractXhsVideoCandidates(note, (rawUrl) =>
			media.resolve(rawUrl, 'xiaohongshu'),
		);
		if (candidates.length) {
			attachments.push({
				kind: 'video',
				url: candidates[0],
				alt: '',
				candidates,
				fallbackUrls: candidates.slice(1),
				expectAudio: true,
			});
		} else {
			attachments.push({kind: 'video', missing: true, alt: ''});
		}
	} else {
		for (const img of Array.isArray(note.imageList) ? note.imageList : []) {
			const original =
				img.urlDefault || img.url || img.infoList?.find((x) => x.imageScene === 'WB_DFT')?.url;
			attachments.push(media('image', original, 'xiaohongshu'));
			if (img.livePhoto || img.livePhotoUrl)
				attachments.push(media('video', img.livePhotoUrl || img.videoUrl, 'xiaohongshu'));
		}
	}
	return entry('xiaohongshu', id, sourceUrl, {
		kind: note.type === 'video' ? 'video' : 'post',
		title: String(note.title || ''),
		author: String(note.user?.nickname || ''),
		body: typeof note.desc === 'string' ? note.desc : '',
		bodyComplete: typeof note.desc === 'string',
		attachments,
		...(note.type !== 'video' && !Array.isArray(note.imageList) ? {missing: ['image list']} : {}),
	});
}

function htmlText(fragment, platform, media) {
	const attachments = [];
	const text = fragment
		.replace(/<img\b[^>]*>/gi, (tag) => {
			const src =
				/\bdata-original="([^"]+)"/i.exec(tag)?.[1] ||
				/\bdata-actualsrc="([^"]+)"/i.exec(tag)?.[1] ||
				/\bsrc="([^"]+)"/i.exec(tag)?.[1];
			if (src && !src.startsWith('data:')) attachments.push(media('image', decode(src), platform));
			return '';
		})
		.replace(/<(?:br|\/p|\/h\d|\/li|\/blockquote|\/figure)\b[^>]*>/gi, '\n')
		.replace(/<[^>]+>/g, '');
	return {
		body: decode(text)
			.replace(/\n{3,}/g, '\n\n')
			.trim(),
		attachments,
	};
}

function zhihu(id, html, sourceUrl, media) {
	const raw = /<script id="js-initialData" type="text\/json">([\s\S]*?)<\/script>/.exec(html)?.[1];
	if (!raw) return null;
	let data;
	try {
		data = JSON.parse(raw);
	} catch {
		return null;
	}
	const entities = data?.initialState?.entities;
	const answer = entities?.answers?.[id];
	const record = answer || entities?.articles?.[id];
	if (!record || String(record.id) !== id || typeof record.content !== 'string') return null;
	const {body, attachments} = htmlText(record.content, 'zhihu', media);
	return entry('zhihu', id, sourceUrl, {
		title: String((answer ? answer.question?.title : record.title) || ''),
		author: String(record.author?.name || ''),
		body,
		bodyComplete: body.length > 0,
		attachments,
	});
}

function metaContent(html, name) {
	for (const m of html.matchAll(/<meta\b[^>]*>/gi)) {
		const tag = m[0];
		const key = /\b(?:property|name)="([^"]+)"/i.exec(tag)?.[1];
		if (key?.toLowerCase() !== name) continue;
		const content = /\bcontent="([^"]*)"/i.exec(tag)?.[1];
		if (content !== undefined) return decode(content);
	}
	return '';
}

// Without a site reader, OpenGraph only gives a preview; the entry stays partial.
function openGraph(platform, id, html, sourceUrl, media) {
	const title = metaContent(html, 'og:title');
	const description = metaContent(html, 'og:description');
	const video = metaContent(html, 'og:video:secure_url') || metaContent(html, 'og:video');
	const image = metaContent(html, 'og:image');
	if (!title && !description && !video && !image) return null;
	const attachments = [];
	if (video) attachments.push(media('video', video, platform));
	else if (image) attachments.push(media('image', image, platform));
	return entry(platform, id, sourceUrl, {
		title,
		body: description,
		bodyComplete: false,
		attachments: attachments.filter((a) => !a.missing),
		coverage: 'preview',
	});
}

function extractElementByTestId(html, testId) {
	const openRe = new RegExp(
		`<([a-z][a-z0-9]*)\\b[^>]*\\bdata-testid=["']${testId.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}["'][^>]*>`,
		'i',
	);
	const m = openRe.exec(html);
	if (!m) return null;
	const tag = m[1];
	const start = m.index;
	const innerStart = start + m[0].length;
	const tokenRe = new RegExp(`<(\\/)?${tag}\\b[^>]*>`, 'gi');
	tokenRe.lastIndex = innerStart;
	let depth = 1;
	let token;
	while ((token = tokenRe.exec(html))) {
		if (token[1]) depth--;
		else if (!token[0].endsWith('/>')) depth++;
		if (depth === 0) {
			return {
				outer: html.slice(start, token.index + token[0].length),
				inner: html.slice(innerStart, token.index),
			};
		}
	}
	return null;
}

function stripTags(fragment) {
	return decode(String(fragment || '').replace(/<[^>]+>/g, ''))
		.replace(/\s+/g, ' ')
		.trim();
}

function collectHtmlImages(fragment, platform, media, seen = new Set()) {
	const attachments = [];
	for (const m of String(fragment || '').matchAll(/<img\b[^>]*>/gi)) {
		const tag = m[0];
		const src =
			/\bdata-original=["']([^"']+)["']/i.exec(tag)?.[1] ||
			/\bdata-src=["']([^"']+)["']/i.exec(tag)?.[1] ||
			/\bsrc=["']([^"']+)["']/i.exec(tag)?.[1];
		if (!src || src.startsWith('data:')) continue;
		const alt = decode(/\balt=["']([^"']*)["']/i.exec(tag)?.[1] || '');
		const item = media('image', decode(src), platform, alt);
		if (item.missing) continue;
		if (item.url && seen.has(item.url)) continue;
		if (item.url) seen.add(item.url);
		attachments.push(item);
	}
	return attachments;
}

function xHtmlToMarkdown(fragment, media) {
	let cleaned = String(fragment || '').replace(
		/<(?:script|style|nav|aside|footer|button|form)\b[^>]*>[\s\S]*?<\/(?:script|style|nav|aside|footer|button|form)>/gi,
		'',
	);
	const titleBlock = extractElementByTestId(cleaned, 'twitter-article-title');
	if (titleBlock) cleaned = cleaned.replace(titleBlock.outer, '');
	const quoteBlock = extractElementByTestId(cleaned, 'quoteTweet');
	if (quoteBlock) cleaned = cleaned.replace(quoteBlock.outer, '');
	const attachments = collectHtmlImages(cleaned, 'x', media);
	const text = cleaned
		.replace(/<a\b([^>]*)>([\s\S]*?)<\/a>/gi, (_, attrs, inner) => {
			const href = /\bhref=["']([^"']+)["']/i.exec(attrs)?.[1];
			const label = stripTags(inner);
			if (!href || !label) return label;
			try {
				const u = new URL(decode(href));
				if (u.protocol === 'https:' && !u.username && !u.password && !u.port) {
					return `[${label}](${u.href})`;
				}
			} catch {}
			return label;
		})
		.replace(/<h([1-6])\b[^>]*>([\s\S]*?)<\/h\1>/gi, (_, level, inner) => {
			const heading = stripTags(inner);
			return heading ? `\n\n${'#'.repeat(Number(level))} ${heading}\n\n` : '';
		})
		.replace(/<blockquote\b[^>]*>([\s\S]*?)<\/blockquote>/gi, (_, inner) => {
			const quoted = stripTags(inner);
			return quoted ? `\n\n> ${quoted}\n\n` : '';
		})
		.replace(/<pre\b[^>]*>([\s\S]*?)<\/pre>/gi, (_, inner) => {
			const code = decode(inner.replace(/<[^>]+>/g, '')).trim();
			return code ? `\n\n\`\`\`\n${code}\n\`\`\`\n\n` : '';
		})
		.replace(/<li\b[^>]*>([\s\S]*?)<\/li>/gi, (_, inner) => {
			const item = stripTags(inner);
			return item ? `- ${item}\n` : '';
		})
		.replace(/<(?:ul|ol)\b[^>]*>/gi, '\n\n')
		.replace(/<\/(?:ul|ol)\b[^>]*>/gi, '\n\n')
		.replace(/<(?:br|\/p|\/div|\/section|\/article|\/figure)\b[^>]*>/gi, '\n')
		.replace(/<[^>]+>/g, '');
	return {
		body: decode(text)
			.replace(/[ \t]+\n/g, '\n')
			.replace(/\n{3,}/g, '\n\n')
			.trim(),
		attachments,
	};
}

function xJsonLd(id, html, sourceUrl, media) {
	for (const m of html.matchAll(
		/<script\b[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi,
	)) {
		let parsed;
		try {
			parsed = JSON.parse(m[1].trim());
		} catch {
			continue;
		}
		const nodes = Array.isArray(parsed)
			? parsed
			: Array.isArray(parsed?.['@graph'])
				? parsed['@graph']
				: [parsed];
		for (const node of nodes) {
			if (!node || typeof node !== 'object') continue;
			const rawBody =
				typeof node.articleBody === 'string'
					? node.articleBody.trim()
					: typeof node.text === 'string'
						? node.text.trim()
						: '';
			if (!rawBody) continue;
			const ref = String(node.identifier || node.url || node.mainEntityOfPage?.['@id'] || '');
			const refId =
				/\/(?:status|articles?)\/(\d+)/.exec(ref)?.[1] || (/^\d+$/.test(ref) ? ref : '');
			if (refId && refId !== id) continue;
			const isArticle =
				typeof node.articleBody === 'string' ||
				/article/i.test(String(node['@type'] || '')) ||
				/\/articles?\//.test(sourceUrl);
			const author =
				typeof node.author === 'string'
					? node.author.trim()
					: String(node.author?.name || node.author?.alternateName || '').trim();
			const title = String(node.headline || node.name || '').trim() || rawBody.slice(0, 120);
			const rawImages = Array.isArray(node.image) ? node.image : node.image ? [node.image] : [];
			const seen = new Set();
			const attachments = [];
			for (const img of rawImages) {
				const rawUrl = typeof img === 'string' ? img : img?.url || img?.contentUrl;
				if (!rawUrl) continue;
				const item = media('image', rawUrl, 'x');
				if (item.missing || (item.url && seen.has(item.url))) continue;
				if (item.url) seen.add(item.url);
				attachments.push(item);
			}
			return entry('x', id, sourceUrl, {
				kind: isArticle ? 'article' : 'post',
				title,
				author,
				body: rawBody,
				bodyFormat: isArticle ? 'markdown' : 'text',
				bodyComplete: true,
				attachments,
			});
		}
	}
	return null;
}

function x(id, html, sourceUrl, media) {
	const readView = extractElementByTestId(html, 'twitterArticleReadView');
	const richView =
		extractElementByTestId(readView?.inner || html, 'twitterArticleRichTextView') ||
		extractElementByTestId(readView?.inner || html, 'longformRichTextComponent');
	if (readView || richView) {
		const titleEl = extractElementByTestId(readView?.inner || html, 'twitter-article-title');
		const authorEl = extractElementByTestId(html, 'User-Name');
		const {body} = xHtmlToMarkdown(richView?.inner || readView?.inner || '', media);
		const attachments = collectHtmlImages(readView?.inner || richView?.inner || '', 'x', media);
		const title =
			stripTags(titleEl?.inner) ||
			metaContent(html, 'og:title') ||
			body
				.split('\n')[0]
				?.replace(/^#+\s*/, '')
				.slice(0, 120) ||
			id;
		const author = stripTags(authorEl?.inner)
			.replace(/\s*·.*$/, '')
			.trim();
		const truncated = /data-testid=["'](?:tweet-text-show-more-link|paywall)["']/i.test(
			readView?.inner || richView?.inner || '',
		);
		if (body || attachments.length) {
			return entry('x', id, sourceUrl, {
				kind: 'article',
				title,
				author,
				body,
				bodyFormat: 'markdown',
				bodyComplete: Boolean(body) && !truncated,
				attachments,
			});
		}
	}
	const ld = xJsonLd(id, html, sourceUrl, media);
	if (ld) return ld;
	const tweetText = extractElementByTestId(html, 'tweetText');
	if (tweetText) {
		const body = decode(
			tweetText.inner
				.replace(/<br\b[^>]*>/gi, '\n')
				.replace(/<\/(?:p|div)\b[^>]*>/gi, '\n')
				.replace(/<[^>]+>/g, ''),
		)
			.replace(/\n{3,}/g, '\n\n')
			.trim();
		const authorEl = extractElementByTestId(html, 'User-Name');
		const author = stripTags(authorEl?.inner)
			.replace(/\s*·.*$/, '')
			.trim();
		const truncated = /data-testid=["']tweet-text-show-more-link["']/i.test(html);
		const attachments = collectHtmlImages(
			extractElementByTestId(html, 'tweetPhoto')?.inner || '',
			'x',
			media,
		);
		if (body || attachments.length) {
			return entry('x', id, sourceUrl, {
				title: body.replace(/\s+/g, ' ').slice(0, 120) || metaContent(html, 'og:title') || id,
				author,
				body,
				bodyFormat: 'text',
				bodyComplete: Boolean(body) && !truncated,
				attachments,
			});
		}
	}
	return openGraph('x', id, html, sourceUrl, media);
}

export const readablePlatforms = new Set(['xiaohongshu', 'zhihu', 'x']);

/**
 * Turn one post page into a library entry. `pageUrl` is where the HTML came
 * from after redirects. Throws with a stable code when the page is not the post.
 */
export function parsePostPage({platform, id, sourceUrl}, html, pageUrl, {localOrigin} = {}) {
	if (typeof html !== 'string' || html.length > PAGE_LIMIT)
		throw problem('source_unavailable', 'The post page is empty or too large.');
	if (platform === 'xiaohongshu' && !(localOrigin && pageUrl?.startsWith(localOrigin + '/'))) {
		const served = matchingTarget(pageUrl, {platform, id});
		if (!served) throw postPageError(pageUrl);
		sourceUrl = new URL('/explore/' + id, served.url).href;
	}
	const reader = {xiaohongshu, zhihu, x}[platform];
	const media = mediaFor(localOrigin);
	const parsed = reader
		? reader(id, html, sourceUrl, media)
		: openGraph(platform, id, html, sourceUrl, media);
	if (parsed) return parsed;
	throw postPageError(pageUrl);
}

const BROWSER_UA =
	'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36';
export const browserHeaders = (userAgent) => ({
	'user-agent': typeof userAgent === 'string' && userAgent.length < 512 ? userAgent : BROWSER_UA,
	accept: 'text/html,application/xhtml+xml,*/*;q=0.8',
	'accept-language': 'zh-CN,zh;q=0.9,en;q=0.8',
});

/** Read a post page from the native side. `cookie` belongs to this site only. */
export function normalizeXiaohongshuPostUrl(rawUrl, localOrigin) {
	if (typeof rawUrl !== 'string' || !rawUrl) return rawUrl;
	if (localOrigin && rawUrl.startsWith(localOrigin + '/')) return rawUrl;
	try {
		const u = new URL(rawUrl);
		const m =
			/^\/(?:user\/profile\/[a-f\d]+|board\/[\w-]+|discovery\/item)\/([a-f\d]{24})\/?$/i.exec(
				u.pathname,
			);
		if (!m) return rawUrl;
		const next = new URL('/explore/' + m[1], u.origin);
		for (const key of ['xsec_token', 'xsec_source']) {
			if (u.searchParams.has(key)) next.searchParams.set(key, u.searchParams.get(key));
		}
		return next.href;
	} catch {
		return rawUrl;
	}
}

export async function fetchPostPage(
	item,
	{
		url = item.sourceUrl,
		cookie,
		cookieHeader,
		userAgent,
		signal,
		localOrigin,
		timeoutMs = 60_000,
		capturePage,
	} = {},
) {
	if (item.platform === 'xiaohongshu') {
		url = normalizeXiaohongshuPostUrl(url, localOrigin);
	}
	const headers = browserHeaders(userAgent);
	if (item.platform === 'xiaohongshu' && !(localOrigin && url?.startsWith(localOrigin + '/'))) {
		try {
			headers.referer = new URL('/explore', url).href;
		} catch {}
	}
	// A regional redirect can lead to the same note on another site with its own sign-in.
	let cookieForUrl;
	if (item.platform === 'xiaohongshu' && cookieHeader) {
		cookieForUrl = (next) => {
			if (matchingTarget(next.href, item) || next.origin === localOrigin)
				return cookieHeader(next.href);
			return '';
		};
	} else {
		const initialCookie = cookie ?? (await cookieHeader?.(url));
		if (initialCookie) headers.cookie = initialCookie;
	}
	// One stalled site must not hold the serial native queue.
	const deadline = AbortSignal.timeout(timeoutMs);
	const limit = signal ? AbortSignal.any([deadline, signal]) : deadline;
	const isLocal = Boolean(localOrigin && url?.startsWith(localOrigin + '/'));
	let captureAttempted = false;
	let captureError = null;
	const tryCaptureX = async () => {
		if (item.platform !== 'x' || typeof capturePage !== 'function' || captureAttempted) return null;
		captureAttempted = true;
		try {
			const captured = await capturePage(url, {signal: limit, timeoutMs});
			const capturedEntry = captured?.type === 'post' ? captured.entry : captured;
			if (!capturedEntry || typeof capturedEntry !== 'object') return null;
			if (capturedEntry.platform !== 'x' || capturedEntry.id !== item.id) {
				throw problem('identity_mismatch', 'The captured page did not match this post.');
			}
			if (!capturedEntry.body && !capturedEntry.attachments?.length) return null;
			return capturedEntry;
		} catch (err) {
			signal?.throwIfAborted();
			if (err?.code === 'identity_mismatch') throw err;
			captureError = err;
			return null;
		}
	};
	if (item.platform === 'x' && !isLocal && typeof capturePage === 'function') {
		const captured = await tryCaptureX();
		if (captured) return captured;
	}
	try {
		const {response, url: finalUrl} = await openWeb(url, {
			cookieForUrl,
			signal: limit,
			localOrigin,
			headers,
		});
		const stop = () => response.destroy();
		limit.addEventListener('abort', stop, {once: true});
		try {
			const html = (await readBounded(response, PAGE_LIMIT)).toString('utf8');
			const parsed = parsePostPage(item, html, finalUrl.href, {localOrigin});
			if (
				item.platform === 'x' &&
				typeof capturePage === 'function' &&
				(!parsed.bodyComplete || parsed.coverage === 'preview')
			) {
				const captured = await tryCaptureX();
				if (
					captured &&
					(captured.bodyComplete ||
						String(captured.body || '').length > String(parsed.body || '').length ||
						(captured.attachments?.length ?? 0) > (parsed.attachments?.length ?? 0))
				) {
					return captured;
				}
			}
			return parsed;
		} finally {
			limit.removeEventListener('abort', stop);
		}
	} catch (error) {
		signal?.throwIfAborted();
		if (deadline.aborted) throw problem('timeout', 'The post page did not load in time.');
		if (item.platform === 'x' && typeof capturePage === 'function' && !captureAttempted) {
			const captured = await tryCaptureX();
			if (captured) return captured;
		}
		if (
			captureError &&
			['auth_required', 'login_required', 'verification_required'].includes(captureError.code)
		) {
			throw captureError;
		}
		if (error.code === 'auth_required')
			throw problem('login_required', 'The site asked for sign-in.');
		throw error;
	}
}
