/**
 * Read only the selected video's public playback state.
 * Keep this function self-contained: callers may evaluate its toString() in a page.
 * URLs are ephemeral download inputs; do not persist the result in public logs.
 */
export function extractPageMedia({platform, expectedId, snapshot} = {}) {
	function fail(code, message) {
		throw Object.assign(new Error(message), {code});
	}
	function positive(value) {
		if ((typeof value !== 'number' && typeof value !== 'string') || value === '') return null;
		const number = Number(value);
		return Number.isFinite(number) && number > 0 ? number : null;
	}
	function nonNegative(value) {
		if ((typeof value !== 'number' && typeof value !== 'string') || value === '') return null;
		const number = Number(value);
		return Number.isFinite(number) && number >= 0 ? number : null;
	}
	function text(value) {
		return typeof value === 'string' && value ? value : null;
	}
	// Read only cover fields inside the already identity-checked target. No DOM
	// image fallback: a recommendation or advertisement is not a video cover.
	function coverUrl(value) {
		if (typeof value === 'string') return value;
		if (Array.isArray(value)) {
			for (const item of value) {
				const url = coverUrl(item);
				if (url) return url;
			}
			return null;
		}
		if (!value || typeof value !== 'object') return null;
		return (
			text(value.urlDefault) ||
			text(value.urlPre) ||
			text(value.src) ||
			text(value.url) ||
			coverUrl(value.urlList) ||
			coverUrl(value.url_list) ||
			coverUrl(value.infoList)
		);
	}
	function permittedUrls(values) {
		const suffix = platform === 'xiaohongshu' ? '.xhscdn.com' : '.douyinvod.com';
		const mirrors =
			platform === 'xiaohongshu'
				? ['sns-v8.rednotecdn.com', 'sns-v8-ae.rednotecdn.com']
				: ['v5-dy-ov-experiment.zjcdn.com', 'v3-dy-o.zjcdn.com'];
		const found = [];
		for (const value of values) {
			if (typeof value !== 'string') continue;
			try {
				const url = new URL(value);
				const permittedHost =
					(url.hostname.endsWith(suffix) && url.hostname.length > suffix.length) ||
					mirrors.includes(url.hostname);
				if (value !== value.trim() || url.username || url.password || url.port || !permittedHost)
					continue;
				// XHS SSR can publish HTTP addresses for CDN resources observed over HTTPS.
				// Upgrade only this verified CDN family; retain the signed query byte-for-byte.
				const candidate =
					platform === 'xiaohongshu' && url.protocol === 'http:'
						? value.replace(/^http:/i, 'https:')
						: value;
				if (url.protocol !== 'https:' && !(platform === 'xiaohongshu' && url.protocol === 'http:'))
					continue;
				if (!found.includes(candidate)) found.push(candidate);
			} catch {
				/* Ignore malformed media candidates, never execute their content. */
			}
		}
		return found;
	}
	function xhsCodec(value) {
		if (typeof value !== 'string') return null;
		// EF4 was verified against this investigation's decoded sample. Other opaque
		// platform labels remain unknown until independently verified.
		const codecs = {EF4: 'h264', h264: 'h264', h265: 'h265', hevc: 'h265', av1: 'av1'};
		return Object.prototype.hasOwnProperty.call(codecs, value) ? codecs[value] : null;
	}
	function audioCodecHint(value) {
		if (typeof value !== 'string') return {state: 'unknown', codec: null};
		const cleaned = value.trim();
		if (!cleaned || /^(?:none|no|null|mute|muted|silent)$/i.test(cleaned)) {
			return {state: 'absent', codec: null};
		}
		return {state: 'present', codec: cleaned};
	}
	function xhsAudioInfo(item, family) {
		let hasExplicitNo = false;
		let hasExplicitYes = false;
		let acodec = null;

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

		const codecInfo = audioCodecHint(item.audioCodec);
		if (codecInfo.state === 'absent') hasExplicitNo = true;
		else if (codecInfo.state === 'present') {
			hasExplicitYes = true;
			acodec = codecInfo.codec;
		}

		const audioBitrate = nonNegative(item.audioBitrate);
		if (audioBitrate === 0) hasExplicitNo = true;
		else if (audioBitrate !== null && audioBitrate > 0) hasExplicitYes = true;

		const audioChannels = nonNegative(item.audioChannels);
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
				if (text(nested.masterUrl) || text(nested.url) || text(nested.src)) {
					// A separate audio track address indicates this stream URL is video-only.
					hasExplicitNo = true;
				} else {
					const nestedCodec = audioCodecHint(nested.codec ?? nested.audioCodec);
					if (nestedCodec.state === 'absent') hasExplicitNo = true;
					else if (nestedCodec.state === 'present') {
						hasExplicitYes = true;
						acodec ??= nestedCodec.codec;
					}
					const nestedBitrate = nonNegative(nested.bitrate ?? nested.audioBitrate);
					if (nestedBitrate === 0) hasExplicitNo = true;
					else if (nestedBitrate !== null && nestedBitrate > 0) hasExplicitYes = true;
					const nestedChannels = nonNegative(nested.channels ?? nested.audioChannels);
					if (nestedChannels === 0) hasExplicitNo = true;
					else if (nestedChannels !== null && nestedChannels > 0) hasExplicitYes = true;
				}
			}
		}

		const streamType = text(item.streamType);
		const format = text(item.format);
		const streamDesc = text(item.streamDesc);
		const familyName = text(family);
		const videoOnlyRe =
			/(?:video[_-]?only|no[_-]?audio|silent|mute|pure[_-]?video|dash[_-]?video)/i;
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

		const codecList = text(item.codecs) || text(item.codec) || text(item.mimeType);
		if (codecList) {
			const audioMatch = /\b(mp4a(?:\.[\da-f.]+)?|aac|opus|mp3|vorbis|flac|ac-?3|ec-?3)\b/i.exec(
				codecList,
			);
			if (audioMatch) {
				hasExplicitYes = true;
				acodec ??= audioMatch[1].toLowerCase().startsWith('mp4a')
					? 'aac'
					: audioMatch[1].toLowerCase();
			} else if (
				!hasExplicitYes &&
				/\b(?:avc1|hvc1|hev1|av01|vp0?9)\b/i.test(codecList) &&
				!codecList.includes(',')
			) {
				hasExplicitNo = true;
			}
		}

		if (
			!hasExplicitYes &&
			((format && /^dash$/i.test(format.trim())) ||
				(streamType && /^dash$/i.test(streamType.trim())))
		) {
			hasExplicitNo = true;
		}

		if (hasExplicitNo) return {hasAudio: false, audioScore: 0, acodec: null};
		if (hasExplicitYes) return {hasAudio: true, audioScore: 2, acodec};
		return {hasAudio: null, audioScore: 1, acodec: null};
	}
	function record(id, item, urls, codecs = {}) {
		const hasAudio = codecs.hasAudio === true ? true : codecs.hasAudio === false ? false : null;
		return {
			id,
			ext: 'mp4',
			protocol: 'https',
			width: positive(item.width),
			height: positive(item.height),
			fps: positive(item.fps),
			vcodec: text(codecs.vcodec),
			acodec: text(codecs.acodec),
			bitrate: positive(item.avgBitrate ?? item.bitRate),
			size: positive(item.size ?? item.dataSize),
			// Audio presence reflects stream metadata; the downloader must still verify both tracks.
			hasVideo: true,
			hasAudio,
			urls,
		};
	}
	if (!['xiaohongshu', 'douyin'].includes(platform))
		fail('unsupported_platform', '当前页面解析器仅支持小红书和抖音。');
	if (
		typeof expectedId !== 'string' ||
		!(platform === 'xiaohongshu' ? /^[a-f\d]{24}$/i : /^\d{10,25}$/).test(expectedId)
	) {
		fail('invalid_options', '需要平台视频的完整字符串 ID。');
	}
	if (
		snapshot !== undefined &&
		(!snapshot || typeof snapshot !== 'object' || Array.isArray(snapshot))
	) {
		fail('invalid_options', '页面快照必须是对象。');
	}

	let selected;
	if (platform === 'xiaohongshu') {
		if (snapshot !== undefined) selected = snapshot.note;
		else {
			if (globalThis.location?.href) {
				const url = new URL(globalThis.location.href);
				const hosts = ['xiaohongshu.com', 'www.xiaohongshu.com', 'rednote.com', 'www.rednote.com'];
				const id =
					/^\/(?:explore|discovery\/item|board\/[\w-]+|user\/profile\/[a-f\d]+)\/([a-f\d]{24})\/?$/i.exec(
						url.pathname,
					)?.[1];
				if (
					url.protocol !== 'https:' ||
					url.port ||
					url.username ||
					url.password ||
					!hosts.includes(url.hostname) ||
					id !== expectedId
				)
					fail('identity_mismatch', '当前页面与请求的笔记不一致。');
			}
			const doc = globalThis.document;
			const app =
				doc?.querySelector?.('[data-v-app]')?.__vue_app__ ??
				doc?.querySelector?.('#app')?.__vue_app__;
			const unwrap = (value) => (value?.__v_isRef === true ? value.value : value);
			const read = (store) => {
				const map = unwrap(unwrap(store)?.noteDetailMap);
				return unwrap(unwrap(map?.[expectedId])?.note);
			};
			const live = app?.config?.globalProperties?.$pinia?.state?.value?.note;
			selected = read(live) ?? read(globalThis.window?.__INITIAL_STATE__?.note);
		}
	} else if (snapshot !== undefined) {
		selected = snapshot.detail;
	} else {
		try {
			const raw =
				typeof document !== 'undefined'
					? document.getElementById('RENDER_DATA')?.textContent
					: null;
			selected = raw ? JSON.parse(decodeURIComponent(raw))?.app?.videoDetail : null;
		} catch {
			/* Hydrated detail pages can provide player state without usable SSR data. */
		}
		if (selected?.awemeId !== expectedId && typeof document !== 'undefined') {
			// /video pages omit app.videoDetail. Inspect only initialized players'
			// ancestor props, never the whole React tree or neighboring recommendations.
			const videos = Array.from(document.querySelectorAll?.('video') || []).slice(0, 8);
			players: for (const video of videos) {
				if (!(video.readyState >= 1)) continue;
				for (
					let element = video, depth = 0;
					element && depth < 8;
					element = element.parentElement, depth++
				) {
					const key = Object.keys(element).find((name) => name.startsWith('__reactFiber$'));
					for (
						let fiber = element[key], level = 0;
						fiber && level < 24;
						fiber = fiber.return, level++
					) {
						const detail = fiber.memoizedProps?.awemeInfo;
						if (detail?.awemeId === expectedId) {
							selected = detail;
							break players;
						}
					}
				}
			}
		}
	}
	if (!selected || typeof selected !== 'object' || Array.isArray(selected)) {
		fail('browser_state_missing', '当前页面尚未提供目标视频详情。');
	}
	const actualId = platform === 'xiaohongshu' ? selected.noteId : selected.awemeId;
	if (typeof actualId !== 'string' || actualId !== expectedId) {
		fail('identity_mismatch', '页面内容与请求的视频 ID 不一致，请重新打开目标视频。');
	}

	const formats = [];
	let durationSeconds = null;
	if (platform === 'xiaohongshu') {
		const streams = selected.video?.media?.stream;
		const ranked = [];
		if (streams && typeof streams === 'object' && !Array.isArray(streams)) {
			for (const [family, items] of Object.entries(streams)) {
				if (!Array.isArray(items)) continue;
				items.forEach((item, index) => {
					if (!item || typeof item !== 'object') return;
					const urls = permittedUrls([
						item.masterUrl,
						...(Array.isArray(item.backupUrls) ? item.backupUrls : []),
					]);
					if (!urls.length) return;
					const audioInfo = xhsAudioInfo(item, family);
					ranked.push({
						audioScore: audioInfo.audioScore,
						format: record(`${family}-${index}`, item, urls, {
							vcodec: xhsCodec(item.videoCodec),
							acodec: audioInfo.acodec,
							hasAudio: audioInfo.hasAudio,
						}),
					});
					durationSeconds ??=
						positive(item.duration) === null ? null : positive(item.duration) / 1000;
				});
			}
		}
		ranked.sort((a, b) => b.audioScore - a.audioScore);
		for (const entry of ranked) formats.push(entry.format);
	} else {
		const video = selected.video;
		durationSeconds = positive(video?.duration) === null ? null : positive(video.duration) / 1000;
		const rates = Array.isArray(video?.bitRateList) ? video.bitRateList : [];
		const candidates = rates.length ? rates : video ? [video] : [];
		candidates.forEach((item, index) => {
			if (
				!item ||
				typeof item !== 'object' ||
				// Hydrated muxed rates include audioFileId: undefined; split rates have an ID.
				item.audioFileId !== undefined
			)
				return;
			const urls = permittedUrls(
				(Array.isArray(item.playAddr) ? item.playAddr : []).map((address) => address?.src),
			);
			if (!urls.length) return;
			// videoFormat is the container (e.g. mp4), not a codec identifier.
			const codec =
				item.isH265 === true || item.isH265 === 1
					? 'h265'
					: item.isH265 === false || item.isH265 === 0
						? 'h264'
						: null;
			formats.push(
				record(`${text(item.gearName) || 'play'}-${index}`, item, urls, {
					vcodec: codec,
					acodec: null,
					hasAudio: true,
				}),
			);
		});
	}
	if (!formats.length) fail('no_formats', '没有找到当前支持的合流视频候选。');
	return {
		platform,
		id: actualId,
		title: text(platform === 'xiaohongshu' ? selected.title : selected.desc) || actualId,
		thumbnailUrl:
			platform === 'xiaohongshu'
				? coverUrl(selected.imageList?.[0]) || coverUrl(selected.video?.cover)
				: coverUrl(selected.video?.originCover) || coverUrl(selected.video?.cover),
		durationSeconds,
		formats,
		engine: 'browser',
		availability: 'ready',
	};
}
