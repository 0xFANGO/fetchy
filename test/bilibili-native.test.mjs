import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {chmod, mkdtemp, readFile, readdir, rm, writeFile} from 'node:fs/promises';
import http from 'node:http';
import {tmpdir} from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {downloadAudio} from '../src/audio.mjs';
import {
	collectStreamMirrors,
	deriveMixinKey,
	downloadWithBilibiliNative,
	parseNetscapeCookies,
	resolveWithBilibiliNative,
	signWbiParams,
} from '../src/bilibili-native.mjs';
import {downloadVideo, resolveVideo} from '../src/index.mjs';
import {runProcess} from '../src/process.mjs';

const hasRealMediaTools = ['ffmpeg', 'ffprobe'].every(
	(command) => spawnSync(command, ['-version'], {stdio: 'ignore', timeout: 5000}).status === 0,
);

const IMG_URL = 'https://i0.hdslb.com/bfs/wbi/7cd084941338484aae1ad9425b84077c.png';
const SUB_URL = 'https://i0.hdslb.com/bfs/wbi/4932caff0ff746eab6f01bf08b70ac45.png';
// Official documented WBI mixin key for the standard 64-byte table on the two hashes above:
const EXPECTED_MIXIN_KEY = 'ea1db124af3c7062474693fa704f4ff8';

test('WBI key derivation, parameter signing, cookie parsing, and CDN mirror sorting obey Bilibili spec', () => {
	const mixinKey = deriveMixinKey(IMG_URL, SUB_URL);
	assert.equal(mixinKey, EXPECTED_MIXIN_KEY);

	const signed = signWbiParams({foo: '114', bar: "514!()*'", baz: '1919810'}, mixinKey, 1702204169);
	const expectedQuery = 'bar=514&baz=1919810&foo=114&wts=1702204169';
	const expectedRid = createHash('md5')
		.update(expectedQuery + EXPECTED_MIXIN_KEY)
		.digest('hex');
	assert.equal(signed, `${expectedQuery}&w_rid=${expectedRid}`);

	const cookies = parseNetscapeCookies(
		[
			'# Netscape HTTP Cookie File',
			'#HttpOnly_.bilibili.com\tTRUE\t/\tTRUE\t0\tSESSDATA\tsess-secret',
			'.bilibili.com\tTRUE\t/\tFALSE\t4102444800\tbuvid3\tdevice-123',
			'.bilibili.com\tTRUE\t/\tFALSE\t1\tstale\texpired-val',
			'.bilibili.com\tTRUE\t/\tFALSE\t-1\ttombstone\tdead',
			'.other.example\tTRUE\t/\tFALSE\t0\tSESSDATA\twrong-host',
		].join('\n'),
		1_700_000_000_000,
	);
	assert.equal(cookies.get('SESSDATA'), 'sess-secret');
	assert.equal(cookies.get('buvid3'), 'device-123');
	assert.equal(cookies.has('stale'), false);
	assert.equal(cookies.has('tombstone'), false);

	const mirrors = collectStreamMirrors({
		baseUrl: 'https://xy123.mcdn.bilivideo.cn:8000/v1.m4s?token=a',
		backupUrl: [
			'https://evil.example.com/v1.m4s',
			'https://upos-sz-mirrorcos.bilivideo.com/v1.m4s?token=b',
			'https://upos-hz-mirrorakam.akamaized.net/v1.m4s?token=c',
		],
	});
	assert.deepEqual(mirrors, [
		'https://upos-sz-mirrorcos.bilivideo.com/v1.m4s?token=b',
		'https://upos-hz-mirrorakam.akamaized.net/v1.m4s?token=c',
		'https://xy123.mcdn.bilivideo.cn:8000/v1.m4s?token=a',
	]);
});

test(
	'native Bilibili engine bootstraps visitor buvid, signs WBI playurl, fails over Range chunks on 567/403/ECONNRESET, and merges MP4 & M4A',
	{
		skip: hasRealMediaTools ? false : 'Requires FFmpeg and ffprobe for real DASH stream muxing',
	},
	async (t) => {
		const root = await mkdtemp(path.join(tmpdir(), 'fetchy-bili-native-'));
		t.after(() => rm(root, {recursive: true, force: true}));

		const videoFile = path.join(root, 'dash-video.mp4');
		const audioFile = path.join(root, 'dash-audio.m4a');
		const mkVideo = await runProcess('ffmpeg', [
			'-hide_banner',
			'-loglevel',
			'error',
			'-nostdin',
			'-y',
			'-f',
			'lavfi',
			'-i',
			'testsrc2=size=320x180:rate=12:duration=1.2',
			'-c:v',
			'libx264',
			'-preset',
			'ultrafast',
			'-pix_fmt',
			'yuv420p',
			'-an',
			'-movflags',
			'frag_keyframe+empty_moov',
			videoFile,
		]);
		assert.equal(mkVideo.code, 0);
		const mkAudio = await runProcess('ffmpeg', [
			'-hide_banner',
			'-loglevel',
			'error',
			'-nostdin',
			'-y',
			'-f',
			'lavfi',
			'-i',
			'sine=frequency=440:sample_rate=48000:duration=1.2',
			'-vn',
			'-c:a',
			'aac',
			'-b:a',
			'128k',
			'-movflags',
			'frag_keyframe+empty_moov',
			audioFile,
		]);
		assert.equal(mkAudio.code, 0);

		const videoBuf = await readFile(videoFile);
		const audioBuf = await readFile(audioFile);

		const apiLog = [];
		const cdnLog = [];
		let backupResetDone = false;

		const server = http.createServer((req, res) => {
			const u = new URL(req.url, 'http://127.0.0.1');
			if (u.pathname.startsWith('/x/')) {
				apiLog.push({
					pathname: u.pathname,
					searchParams: Object.fromEntries(u.searchParams.entries()),
					cookie: req.headers.cookie ?? '',
					referer: req.headers.referer ?? '',
				});
				if (u.pathname === '/x/frontend/finger/spi') {
					return res
						.writeHead(200, {'content-type': 'application/json'})
						.end(JSON.stringify({code: 0, data: {b_3: 'guest-b3-uuid', b_4: 'guest-b4-uuid'}}));
				}
				if (u.pathname === '/x/web-interface/nav') {
					return res.writeHead(200, {'content-type': 'application/json'}).end(
						JSON.stringify({
							code: -101,
							data: {isLogin: false, wbi_img: {img_url: IMG_URL, sub_url: SUB_URL}},
						}),
					);
				}
				if (u.pathname === '/x/web-interface/view') {
					return res.writeHead(200, {'content-type': 'application/json'}).end(
						JSON.stringify({
							code: 0,
							data: {
								bvid: 'BV19Pnb6REhD',
								aid: 987654,
								title: '深入解析：B站分片下载实测',
								pic: 'http://i0.hdslb.com/bfs/archive/sample-cover.jpg',
								duration: 2,
								pages: [
									{cid: 1111, page: 1, part: '第一讲', duration: 1},
									{cid: 2222, page: 2, part: '第二讲：Range 容错', duration: 1.2},
								],
							},
						}),
					);
				}
				if (u.pathname === '/x/player/wbi/playurl') {
					// Verify WBI signature on server side!
					const {w_rid, wts, ...rest} = Object.fromEntries(u.searchParams.entries());
					assert.ok(w_rid && wts);
					const expected = signWbiParams(rest, EXPECTED_MIXIN_KEY, Number(wts));
					assert.ok(expected.endsWith(`&w_rid=${w_rid}`), 'Server must verify valid w_rid');
					const origin = `http://127.0.0.1:${server.address().port}`;
					return res.writeHead(200, {'content-type': 'application/json'}).end(
						JSON.stringify({
							code: 0,
							data: {
								quality: 80,
								timelength: 1200,
								dash: {
									duration: 1,
									video: [
										{
											id: 80,
											codecid: 7,
											codecs: 'avc1.640028',
											width: 320,
											height: 180,
											frameRate: '12',
											bandwidth: 400_000,
											baseUrl: `${origin}/cdn/edgeone-567/video.m4s?sign=SECRET_SIGN`,
											backupUrl: [`${origin}/cdn/backup-ok/video.m4s?sign=SECRET_SIGN`],
										},
									],
									audio: [
										{
											id: 30280,
											codecs: 'mp4a.40.2',
											bandwidth: 128_000,
											baseUrl: `${origin}/cdn/forbidden-403/audio.m4s?sign=SECRET_SIGN`,
											backupUrl: [`${origin}/cdn/backup-ok/audio.m4s?sign=SECRET_SIGN`],
										},
									],
								},
							},
						}),
					);
				}
			}

			if (u.pathname.startsWith('/cdn/')) {
				cdnLog.push({
					pathname: u.pathname,
					range: req.headers.range ?? '',
					referer: req.headers.referer ?? '',
					cookie: req.headers.cookie ?? '',
					ua: req.headers['user-agent'] ?? '',
				});
				if (u.pathname.includes('/edgeone-567/')) {
					return res.writeHead(567).end('EdgeOne blocked');
				}
				if (u.pathname.includes('/forbidden-403/')) {
					return res.writeHead(403).end('Forbidden mirror');
				}
				const buf = u.pathname.endsWith('/video.m4s') ? videoBuf : audioBuf;
				const rangeMatch = /^bytes=(\d+)-(\d+)$/.exec(req.headers.range || '');
				assert.ok(rangeMatch, 'CDN requests must send explicit Range header');
				const start = Number(rangeMatch[1]);
				const end = Math.min(Number(rangeMatch[2]), buf.length - 1);
				if (u.pathname.endsWith('/video.m4s') && start > 0 && !backupResetDone) {
					backupResetDone = true;
					res.writeHead(206, {
						'content-type': 'video/iso.segment',
						'content-range': `bytes ${start}-${end}/${buf.length}`,
						'content-length': String(end - start + 1),
					});
					// Send half the chunk then abruptly drop TCP connection to test mid-chunk truncation recovery!
					res.write(buf.subarray(start, start + Math.max(1, Math.floor((end - start) / 2))));
					res.destroy();
					return;
				}
				const slice = buf.subarray(start, end + 1);
				return res
					.writeHead(206, {
						'content-type': 'video/iso.segment',
						'content-range': `bytes ${start}-${end}/${buf.length}`,
						'content-length': String(slice.length),
					})
					.end(slice);
			}
			res.writeHead(404).end();
		});
		await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
		t.after(async () => {
			server.closeAllConnections();
			await new Promise((resolve) => server.close(resolve));
		});
		const origin = `http://127.0.0.1:${server.address().port}`;
		const outputDir = path.join(root, 'downloads');

		const resolved = await resolveVideo('https://www.bilibili.com/video/BV19Pnb6REhD/?p=2', {
			apiBaseUrl: origin,
			localOrigin: origin,
		});
		assert.equal(resolved.engine, 'bilibili-native');
		assert.equal(resolved.sourceId, 'BV19Pnb6REhD_p2');
		assert.equal(resolved.title, '深入解析：B站分片下载实测 - P2 第二讲：Range 容错');
		assert.equal(resolved.thumbnailUrl, 'https://i0.hdslb.com/bfs/archive/sample-cover.jpg');
		assert.doesNotMatch(JSON.stringify(resolved), /SECRET_SIGN/);

		// Verify visitor buvid3/buvid4 were bootstrapped via /x/frontend/finger/spi and sent to nav/view/playurl
		assert.equal(apiLog[0].pathname, '/x/frontend/finger/spi');
		assert.match(apiLog[1].cookie, /buvid3=guest-b3-uuid/);
		assert.match(apiLog[1].cookie, /buvid4=guest-b4-uuid/);
		assert.equal(
			apiLog.find((r) => r.pathname === '/x/player/wbi/playurl').searchParams.cid,
			'2222',
		);

		const progressEvents = [];
		const downloaded = await downloadVideo('https://www.bilibili.com/video/BV19Pnb6REhD/?p=2', {
			apiBaseUrl: origin,
			localOrigin: origin,
			outputDir,
			_chunkBytes: 4096,
			_retryDelayMs: 5,
			onProgress: (ev) => progressEvents.push(ev),
		});
		assert.equal(downloaded.engine, 'bilibili-native');
		assert.equal(downloaded.platform, 'bilibili');
		assert.equal(downloaded.id, 'BV19Pnb6REhD');
		assert.equal(downloaded.sourceId, 'BV19Pnb6REhD_p2');
		assert.equal(downloaded.title, '深入解析：B站分片下载实测 - P2 第二讲：Range 容错');
		assert.equal(downloaded.validation.video, true);
		assert.equal(downloaded.validation.audio, true);
		assert.equal(downloaded.validation.videoCodec, 'h264');
		assert.equal(downloaded.validation.audioCodec, 'aac');
		assert.equal(downloaded.validation.compatibleMp4, true);
		assert.equal(backupResetDone, true, 'mid-chunk TCP drop recovery was exercised');

		// Verify CDN security & headers: Referer set, modern UA set, Range chunked, zero cookies leaked to CDN
		assert.ok(cdnLog.length >= 4);
		assert.ok(cdnLog.every((entry) => entry.referer === 'https://www.bilibili.com/'));
		assert.ok(cdnLog.every((entry) => entry.cookie === ''));
		assert.ok(cdnLog.every((entry) => entry.range.startsWith('bytes=')));
		assert.ok(
			progressEvents.some(
				(e) =>
					e.stage === 'downloading' &&
					e.bytes > 0 &&
					e.totalBytes === videoBuf.length + audioBuf.length,
			),
		);

		// Also verify cookie forwarding when cookiesFile already contains buvid3 + SESSDATA, and audio (.m4a) extraction!
		apiLog.length = 0;
		const cookiesFile = path.join(root, 'cookies.txt');
		await writeFile(
			cookiesFile,
			'# Netscape HTTP Cookie File\n.bilibili.com\tTRUE\t/\tTRUE\t0\tSESSDATA\tvip-session\n.bilibili.com\tTRUE\t/\tFALSE\t0\tbuvid3\texisting-buvid3\n',
			{mode: 0o600},
		);
		const audioOut = await downloadAudio('https://www.bilibili.com/video/av987654/?p=2', {
			apiBaseUrl: origin,
			localOrigin: origin,
			outputDir,
			cookiesFile,
			audioFromVideo: true,
			_chunkBytes: 4096,
			_retryDelayMs: 5,
		});
		assert.equal(
			apiLog.some((r) => r.pathname === '/x/frontend/finger/spi'),
			false,
			'must skip /x/frontend/finger/spi when cookiesFile already supplies buvid3',
		);
		assert.match(apiLog[0].cookie, /SESSDATA=vip-session/);
		assert.equal(audioOut.engine, 'bilibili-native');
		assert.equal(audioOut.kind, 'audio');
		assert.equal(audioOut.validation.container, 'm4a');
		assert.equal(audioOut.validation.audioCodec, 'aac');
		assert.equal(path.extname(audioOut.filepath), '.m4a');
		const savedFiles = await readdir(outputDir);
		assert.equal(savedFiles.length, 2);
	},
);

test('auto engine falls back from bilibili-native to yt-dlp only on non-fatal extraction errors', async (t) => {
	const root = await mkdtemp(path.join(tmpdir(), 'fetchy-bili-fallback-'));
	t.after(() => rm(root, {recursive: true, force: true}));

	const trace = path.join(root, 'yt-dlp-calls.txt');
	const fakeYtDlp = path.join(root, 'fake-yt-dlp.mjs');
	const fakeProbe = path.join(root, 'fake-ffprobe.mjs');
	const info = {
		id: 'BV19Pnb6REhD',
		title: 'Fallback Title',
		duration: 10,
		vcodec: 'h264',
		acodec: 'aac',
		formats: [
			{
				format_id: '1',
				vcodec: 'h264',
				acodec: 'aac',
				width: 640,
				height: 360,
				url: 'https://a.test/v',
			},
		],
	};
	await writeFile(
		fakeYtDlp,
		[
			'#!/usr/bin/env node',
			`import {appendFileSync, writeFileSync} from 'node:fs';`,
			`const args = process.argv.slice(2);`,
			`appendFileSync(${JSON.stringify(trace)}, JSON.stringify(args) + '\\n');`,
			`if (args.includes('--dump-single-json')) { console.log(${JSON.stringify(JSON.stringify(info))}); process.exit(0); }`,
			`const out = args[args.indexOf('--output') + 1].replaceAll('%%', '%').replace('%(ext)s', 'mp4');`,
			`writeFileSync(out, 'fallback-video');`,
			`writeFileSync(args[args.indexOf('--print-to-file') + 2].replaceAll('%%', '%'), JSON.stringify({filepath: out, id: 'BV19Pnb6REhD'}));`,
		].join('\n'),
	);
	await writeFile(
		fakeProbe,
		`#!/usr/bin/env node\nconsole.log(${JSON.stringify(
			JSON.stringify({
				streams: [
					{codec_type: 'video', codec_name: 'h264', pix_fmt: 'yuv420p', width: 640, height: 360},
					{codec_type: 'audio', codec_name: 'aac', channels: 2},
				],
				format: {duration: '10', format_name: 'mov,mp4,m4a'},
			}),
		)});\n`,
	);
	await chmod(fakeYtDlp, 0o755);
	await chmod(fakeProbe, 0o755);

	const biliUrl = 'https://www.bilibili.com/video/BV19Pnb6REhD/';

	// Non-fatal codes MUST fall back to yt-dlp under engine: 'auto'
	for (const code of ['unavailable', 'no_formats', 'network_error', 'engine_error']) {
		const res = await resolveVideo(biliUrl, {
			ytDlpPath: fakeYtDlp,
			ffprobePath: fakeProbe,
			biliFetch: async () => {
				throw Object.assign(new Error(`native ${code}`), {code});
			},
		});
		assert.equal(res.engine, 'yt-dlp');
		assert.equal(res.title, 'Fallback Title');
	}

	// Fatal / policy codes MUST NEVER fall back to yt-dlp
	await writeFile(trace, '');
	for (const fatalCode of [
		'drm',
		'premium_required',
		'wrong_video',
		'output_invalid',
		'invalid_options',
	]) {
		await assert.rejects(
			resolveVideo(biliUrl, {
				ytDlpPath: fakeYtDlp,
				ffprobePath: fakeProbe,
				biliFetch: async () => {
					throw Object.assign(new Error(`fatal ${fatalCode}`), {code: fatalCode});
				},
			}),
			{code: fatalCode},
		);
	}
	await assert.rejects(
		resolveVideo(biliUrl, {
			ytDlpPath: fakeYtDlp,
			ffprobePath: fakeProbe,
			signal: AbortSignal.abort(),
		}),
		{code: 'cancelled'},
	);
	assert.equal(
		await readFile(trace, 'utf8'),
		'',
		'yt-dlp must never be spawned after fatal native error',
	);

	// Direct invocation checks target guard
	await assert.rejects(
		resolveWithBilibiliNative({
			platform: 'youtube',
			id: 'abc',
			url: 'https://www.youtube.com/watch?v=abc',
		}),
		{code: 'unsupported_platform'},
	);
	await assert.rejects(
		downloadWithBilibiliNative(
			{platform: 'bilibili', id: 'BV19Pnb6REhD', url: biliUrl},
			{format: 'best'},
		),
		{code: 'invalid_options'},
	);
});
