import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {mkdtemp, readFile, readdir, rm} from 'node:fs/promises';
import path from 'node:path';
import {tmpdir} from 'node:os';
import vm from 'node:vm';
import {extractPageMedia} from '../src/page-extract.mjs';
import {downloadWithBrowser, rankBrowserFormats} from '../src/browser.mjs';
import {ensureCompatibleMp4, probeMedia} from '../src/mp4.mjs';
import {parsePostPage} from '../src/library/post-pages.mjs';
import {downloadAttachment} from '../src/library/content.mjs';
import {searchLibrary} from '../src/library/index.mjs';
import {LibraryBridge} from '../native/library-bridge.mjs';
import {runProcess} from '../src/process.mjs';

const [encoderCheck, probeCheck] = await Promise.all([
	runProcess('ffmpeg', ['-hide_banner', '-encoders'], {timeoutMs: 10_000}).catch(() => null),
	runProcess('ffprobe', ['-version'], {timeoutMs: 10_000}).catch(() => null),
]);
const canBuildMp4 =
	encoderCheck?.code === 0 &&
	probeCheck?.code === 0 &&
	encoderCheck.stdout.includes('libx264') &&
	encoderCheck.stdout.includes('aac');
const skipReason = canBuildMp4 ? false : 'Requires local FFmpeg/ffprobe with libx264 and aac';

const noteId = '6adb92b90000000031037a66';

async function buildSyntheticMp4(root, name, {width, height, withAudio}) {
	const filepath = path.join(root, name);
	const args = [
		'-hide_banner',
		'-loglevel',
		'error',
		'-nostdin',
		'-y',
		'-f',
		'lavfi',
		'-i',
		`testsrc2=size=${width}x${height}:rate=10:duration=0.6`,
	];
	if (withAudio) {
		args.push(
			'-f',
			'lavfi',
			'-i',
			'sine=frequency=440:sample_rate=48000:duration=0.6',
			'-map',
			'0:v:0',
			'-map',
			'1:a:0',
			'-c:v',
			'libx264',
			'-preset',
			'ultrafast',
			'-pix_fmt',
			'yuv420p',
			'-c:a',
			'aac',
			'-ac',
			'2',
		);
	} else {
		args.push(
			'-map',
			'0:v:0',
			'-c:v',
			'libx264',
			'-preset',
			'ultrafast',
			'-pix_fmt',
			'yuv420p',
			'-an',
		);
	}
	args.push('-movflags', '+faststart', filepath);
	const res = await runProcess('ffmpeg', args, {timeoutMs: 30_000});
	assert.equal(res.code, 0, `ffmpeg failed for ${name}: ${res.stderr}`);
	return {filepath, bytes: await readFile(filepath)};
}

async function startFixtureServer(t, routes) {
	const requests = [];
	const server = createServer((req, res) => {
		requests.push(req.url);
		const entry = routes[req.url];
		if (!entry) return res.writeHead(404).end();
		res
			.writeHead(entry.status ?? 200, {
				'content-type': entry.contentType ?? 'video/mp4',
				'content-length': String(entry.body.length),
			})
			.end(entry.body);
	});
	await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
	t.after(async () => {
		server.closeAllConnections();
		await new Promise((resolve) => server.close(resolve));
	});
	return {origin: `http://127.0.0.1:${server.address().port}`, requests};
}

function xhsVideoHtml(id, stream) {
	const state = {
		note: {
			noteDetailMap: {
				[id]: {
					note: {
						noteId: id,
						type: 'video',
						title: 'XHS Audio Fixture',
						desc: 'Video post description',
						user: {nickname: 'Author'},
						video: {media: {stream}},
					},
				},
			},
		},
	};
	return `<html><body><script>window.__INITIAL_STATE__=${JSON.stringify(state)}</script></body></html>`;
}

test('page-extract ranks confirmed audio-bearing XHS streams ahead of video-only and unknown streams while keeping fallbacks', () => {
	const note = {
		noteId,
		title: '音频排序测试',
		video: {
			media: {
				stream: {
					h265: [
						{
							width: 1080,
							height: 1920,
							fps: 60,
							avgBitrate: 5_000_000,
							videoCodec: 'h265',
							audioCodec: '',
							audioBitrate: 0,
							audioChannels: 0,
							masterUrl: 'https://sns-video-v4.xhscdn.com/high-video-only.mp4',
						},
						{
							width: 1080,
							height: 1920,
							fps: 30,
							avgBitrate: 4_000_000,
							videoCodec: 'h265',
							streamType: 'video_only',
							masterUrl: 'https://sns-video-v4.xhscdn.com/stream-type-video-only.mp4',
						},
						{
							width: 1080,
							height: 1920,
							fps: 30,
							avgBitrate: 3_500_000,
							videoCodec: 'h265',
							format: 'dash',
							audioStream: {masterUrl: 'https://sns-video-v4.xhscdn.com/separate-audio.m4a'},
							masterUrl: 'https://sns-video-v4.xhscdn.com/dash-split.mp4',
						},
						{
							width: 1080,
							height: 1920,
							fps: 30,
							avgBitrate: 3_000_000,
							videoCodec: 'h265',
							masterUrl: 'https://sns-video-v4.xhscdn.com/unknown-audio.mp4',
						},
					],
					h264: [
						{
							width: 720,
							height: 1280,
							fps: 30,
							avgBitrate: 1_500_000,
							videoCodec: 'h264',
							audioCodec: 'aac',
							audioBitrate: 128_000,
							audioChannels: 2,
							masterUrl: 'https://sns-video-v4.xhscdn.com/muxed-720p.mp4',
							backupUrls: ['https://sns-bak-v1.xhscdn.com/muxed-720p-bak.mp4'],
						},
						{
							width: 540,
							height: 960,
							fps: 30,
							avgBitrate: 800_000,
							videoCodec: 'h264',
							audio: {codec: 'aac', channels: 2, bitrate: 96_000},
							masterUrl: 'https://sns-video-v4.xhscdn.com/muxed-540p.mp4',
						},
					],
				},
			},
		},
	};

	const result = extractPageMedia({platform: 'xiaohongshu', expectedId: noteId, snapshot: {note}});
	assert.deepEqual(
		result.formats.map((f) => [f.id, f.hasAudio, f.acodec]),
		[
			['h264-0', true, 'aac'],
			['h264-1', true, 'aac'],
			['h265-3', null, null],
			['h265-0', false, null],
			['h265-1', false, null],
			['h265-2', false, null],
		],
	);
	assert.deepEqual(result.formats[0].urls, [
		'https://sns-video-v4.xhscdn.com/muxed-720p.mp4',
		'https://sns-bak-v1.xhscdn.com/muxed-720p-bak.mp4',
	]);

	// Verify serialized execution inside a fresh VM realm still works with zero closures.
	const vmResult = vm.runInNewContext(
		`(${extractPageMedia.toString()})(${JSON.stringify({platform: 'xiaohongshu', expectedId: noteId, snapshot: {note}})})`,
		{URL},
	);
	assert.equal(vmResult.formats[0].id, 'h264-0');
	assert.equal(vmResult.formats[0].hasAudio, true);
	assert.equal(vmResult.formats[3].hasAudio, false);

	// Browser ranking excludes explicit video-only formats and ranks confirmed audio before unknown audio.
	const ranked = rankBrowserFormats(result.formats);
	assert.deepEqual(
		ranked.map((f) => f.id),
		['h264-0', 'h264-1', 'h265-3'],
	);
});

test(
	'browser downloader skips high-res video-only stream via ffprobe and falls back to second audio-bearing candidate',
	{skip: skipReason},
	async (t) => {
		const root = await mkdtemp(path.join(tmpdir(), 'fetchy-xhs-browser-audio-'));
		t.after(() => rm(root, {recursive: true, force: true}));

		const silentHigh = await buildSyntheticMp4(root, 'high-silent.mp4', {
			width: 320,
			height: 180,
			withAudio: false,
		});
		const muxedLow = await buildSyntheticMp4(root, 'low-muxed.mp4', {
			width: 192,
			height: 128,
			withAudio: true,
		});

		const {origin, requests} = await startFixtureServer(t, {
			'/high-silent.mp4': {body: silentHigh.bytes},
			'/low-muxed.mp4': {body: muxedLow.bytes},
		});

		const realFetch = globalThis.fetch;
		t.mock.method(globalThis, 'fetch', (rawUrl, init) => {
			const u = new URL(rawUrl);
			if (u.hostname === 'sns-video-v4.xhscdn.com') {
				return realFetch(origin + u.pathname, init);
			}
			return realFetch(rawUrl, init);
		});

		const target = {
			platform: 'xiaohongshu',
			id: noteId,
			url: `https://www.xiaohongshu.com/explore/${noteId}`,
		};
		const media = {
			platform: 'xiaohongshu',
			id: noteId,
			title: '小红书回退有声流',
			durationSeconds: 0.6,
			formats: [
				{
					id: 'h265-0',
					ext: 'mp4',
					protocol: 'https',
					width: 1080,
					height: 1920,
					fps: 30,
					vcodec: 'h265',
					acodec: 'aac',
					bitrate: 4_000_000,
					hasVideo: true,
					hasAudio: true,
					urls: ['https://sns-video-v4.xhscdn.com/high-silent.mp4'],
				},
				{
					id: 'h264-0',
					ext: 'mp4',
					protocol: 'https',
					width: 720,
					height: 1280,
					fps: 30,
					vcodec: 'h264',
					acodec: 'aac',
					bitrate: 1_500_000,
					hasVideo: true,
					hasAudio: true,
					urls: ['https://sns-video-v4.xhscdn.com/low-muxed.mp4'],
				},
			],
		};

		const outputDir = path.join(root, 'out');
		const result = await downloadWithBrowser(target, {
			pageMedia: {media, userAgent: 'TestUA'},
			outputDir,
		});

		assert.deepEqual(requests, ['/high-silent.mp4', '/low-muxed.mp4']);
		assert.equal(result.format.id, 'h264-0');
		assert.equal(result.validation.video, true);
		assert.equal(result.validation.audio, true);
		assert.equal(result.validation.hasAudio, true);
		assert.equal(result.validation.audioChannels, 2);
		assert.equal(result.skippedSilentCandidates, 1);

		const probed = await probeMedia(result.filepath);
		assert.equal(probed.hasVideo, true);
		assert.equal(probed.hasAudio, true);
		assert.equal(probed.audioChannels, 2);
		assert.equal(probed.audioCodec, 'aac');
	},
);

test(
	'browser downloader records explicit missing_audio failure when all candidates lack audio',
	{skip: skipReason},
	async (t) => {
		const root = await mkdtemp(path.join(tmpdir(), 'fetchy-xhs-browser-silent-'));
		t.after(() => rm(root, {recursive: true, force: true}));

		const silentA = await buildSyntheticMp4(root, 'silent-a.mp4', {
			width: 320,
			height: 180,
			withAudio: false,
		});
		const silentB = await buildSyntheticMp4(root, 'silent-b.mp4', {
			width: 192,
			height: 128,
			withAudio: false,
		});

		const {origin, requests} = await startFixtureServer(t, {
			'/silent-a.mp4': {body: silentA.bytes},
			'/silent-b.mp4': {body: silentB.bytes},
		});

		const realFetch = globalThis.fetch;
		t.mock.method(globalThis, 'fetch', (rawUrl, init) => {
			const u = new URL(rawUrl);
			if (u.hostname === 'sns-video-v4.xhscdn.com') {
				return realFetch(origin + u.pathname, init);
			}
			return realFetch(rawUrl, init);
		});

		const target = {
			platform: 'xiaohongshu',
			id: noteId,
			url: `https://www.xiaohongshu.com/explore/${noteId}`,
		};
		const media = {
			platform: 'xiaohongshu',
			id: noteId,
			title: '全部无音轨视频',
			durationSeconds: 0.6,
			formats: [
				{
					id: 'h265-0',
					width: 1080,
					height: 1920,
					hasVideo: true,
					hasAudio: true,
					urls: [
						'https://sns-video-v4.xhscdn.com/silent-a.mp4',
						'https://sns-video-v4.xhscdn.com/silent-b.mp4',
					],
				},
			],
		};

		const outputDir = path.join(root, 'out');
		await assert.rejects(
			downloadWithBrowser(target, {pageMedia: {media, userAgent: 'TestUA'}, outputDir}),
			(error) => {
				assert.equal(error.code, 'output_invalid');
				assert.equal(error.reason, 'missing_audio');
				assert.equal(error.warning, 'missing_audio');
				assert.equal(error.attemptedCandidates, 2);
				assert.equal(error.missingAudioCandidates, 2);
				assert.equal(error.details.video, true);
				assert.equal(error.details.audio, false);
				return true;
			},
		);
		assert.deepEqual(requests, ['/silent-a.mp4', '/silent-b.mp4']);
		assert.deepEqual(await readdir(outputDir), []);
	},
);

test(
	'mp4 probeMedia and ensureCompatibleMp4 expose audio presence and signal missing_audio',
	{skip: skipReason},
	async (t) => {
		const root = await mkdtemp(path.join(tmpdir(), 'fetchy-xhs-mp4-audio-'));
		t.after(() => rm(root, {recursive: true, force: true}));

		const silent = await buildSyntheticMp4(root, 'silent.mp4', {
			width: 192,
			height: 128,
			withAudio: false,
		});
		const muxed = await buildSyntheticMp4(root, 'muxed.mp4', {
			width: 192,
			height: 128,
			withAudio: true,
		});

		const silentProbe = await probeMedia(silent.filepath);
		assert.equal(silentProbe.hasVideo, true);
		assert.equal(silentProbe.hasAudio, false);
		assert.equal(silentProbe.audioChannels, 0);

		const muxedProbe = await probeMedia(muxed.filepath);
		assert.equal(muxedProbe.hasVideo, true);
		assert.equal(muxedProbe.hasAudio, true);
		assert.equal(muxedProbe.audioChannels, 2);

		const silentCompat = await ensureCompatibleMp4(silent.filepath);
		assert.equal(silentCompat.hasAudio, false);
		assert.equal(silentCompat.audioChannels, 0);
		assert.equal(silentCompat.warning, 'missing_audio');

		await assert.rejects(ensureCompatibleMp4(silent.filepath, {requireAudio: true}), {
			code: 'output_invalid',
			reason: 'missing_audio',
		});

		const muxedCompat = await ensureCompatibleMp4(muxed.filepath, {requireAudio: true});
		assert.equal(muxedCompat.hasAudio, true);
		assert.equal(muxedCompat.audioChannels, 2);
		assert.equal(muxedCompat.warning, undefined);
	},
);

test(
	'post-pages ranks audio-bearing XHS streams first and content/library falls back from silent candidate to muxed MP4',
	{skip: skipReason},
	async (t) => {
		const root = await mkdtemp(path.join(tmpdir(), 'fetchy-xhs-library-audio-'));
		t.after(() => rm(root, {recursive: true, force: true}));

		const silentHigh = await buildSyntheticMp4(root, 'silent-high.mp4', {
			width: 320,
			height: 180,
			withAudio: false,
		});
		const muxedBackup = await buildSyntheticMp4(root, 'muxed-backup.mp4', {
			width: 192,
			height: 128,
			withAudio: true,
		});

		const {origin, requests} = await startFixtureServer(t, {
			'/silent-high.mp4': {body: silentHigh.bytes},
			'/muxed-backup.mp4': {body: muxedBackup.bytes},
			'/silent-only-1.mp4': {body: silentHigh.bytes},
			'/silent-only-2.mp4': {body: silentHigh.bytes},
		});

		// 1. Metadata ranking in parsePostPage: confirmed audio 720p must outrank video-only 1080p.
		const rankedHtml = xhsVideoHtml(noteId, {
			h265: [
				{
					width: 1080,
					height: 1920,
					audioCodec: '',
					audioBitrate: 0,
					masterUrl: origin + '/silent-high.mp4',
				},
			],
			h264: [
				{
					width: 720,
					height: 1280,
					audioCodec: 'aac',
					audioBitrate: 128_000,
					masterUrl: origin + '/muxed-backup.mp4',
					backupUrls: [origin + '/silent-only-1.mp4'],
				},
			],
		});
		const rankedEntry = parsePostPage(
			{
				platform: 'xiaohongshu',
				id: noteId,
				sourceUrl: `https://www.xiaohongshu.com/explore/${noteId}`,
			},
			rankedHtml,
			`${origin}/explore/${noteId}`,
			{localOrigin: origin},
		);
		assert.equal(rankedEntry.attachments.length, 1);
		assert.equal(rankedEntry.attachments[0].url, origin + '/muxed-backup.mp4');
		assert.deepEqual(rankedEntry.attachments[0].candidates, [
			origin + '/muxed-backup.mp4',
			origin + '/silent-only-1.mp4',
			origin + '/silent-high.mp4',
		]);
		assert.deepEqual(rankedEntry.attachments[0].fallbackUrls, [
			origin + '/silent-only-1.mp4',
			origin + '/silent-high.mp4',
		]);
		assert.equal(rankedEntry.attachments[0].expectAudio, true);

		// 2. Runtime ffprobe fallback in downloadAttachment when top candidate claims audio but is silent.
		const libDir = path.join(root, 'lib-direct');
		let verifiedInfo = null;
		const savedRel = await downloadAttachment(libDir, origin + '/silent-high.mp4', 'video', {
			localOrigin: origin,
			fallbackUrls: [origin + '/muxed-backup.mp4'],
			expectAudio: true,
			onVerified: (info) => {
				verifiedInfo = info;
			},
		});
		assert.deepEqual(requests, ['/silent-high.mp4', '/muxed-backup.mp4']);
		assert.equal(verifiedInfo.hasAudio, true);
		assert.equal(verifiedInfo.audioChannels, 2);
		assert.equal(verifiedInfo.skippedSilentCandidates, 1);
		const savedProbe = await probeMedia(path.join(libDir, savedRel));
		assert.equal(savedProbe.hasAudio, true);
		assert.equal(savedProbe.audioChannels, 2);

		// 3. Explicit missing_audio error when ALL candidates lack audio in downloadAttachment.
		await assert.rejects(
			downloadAttachment(libDir, origin + '/silent-only-1.mp4', 'video', {
				localOrigin: origin,
				fallbackUrls: [origin + '/silent-only-2.mp4'],
				expectAudio: true,
			}),
			(error) => {
				assert.equal(error.code, 'missing_audio');
				assert.equal(error.warning, 'missing_audio');
				assert.equal(error.details.video, true);
				assert.equal(error.details.audio, false);
				assert.equal(error.details.attemptedCandidates, 2);
				assert.equal(error.details.missingAudioCandidates, 2);
				return true;
			},
		);

		// 4. End-to-end LibraryBridge post-page ingestion: fallback succeeds for item 1, explicit missing_audio for item 2.
		const idFallback = '1'.repeat(24);
		const idAllSilent = '2'.repeat(24);
		const bridgeDir = path.join(root, 'bridge');
		const bridge = new LibraryBridge(bridgeDir, {
			session: {cookieHeader: async () => '', withCookies: (_u, action) => action()},
		});
		bridge.options.localOrigin = origin;

		const task = await bridge.request('libraryStart', {
			manifest: {
				version: 1,
				items: [
					{
						platform: 'xiaohongshu',
						id: idFallback,
						sourceUrl: 'https://www.xiaohongshu.com/explore/' + idFallback,
						title: 'Fallback Video',
					},
					{
						platform: 'xiaohongshu',
						id: idAllSilent,
						sourceUrl: 'https://www.xiaohongshu.com/explore/' + idAllSilent,
						title: 'All Silent Video',
					},
				],
			},
			feed: true,
		});

		const fallbackHtml = xhsVideoHtml(idFallback, {
			h265: [
				{
					width: 1080,
					height: 1920,
					audioCodec: 'aac',
					masterUrl: origin + '/silent-high.mp4',
					backupUrls: [origin + '/muxed-backup.mp4'],
				},
			],
		});
		const allSilentHtml = xhsVideoHtml(idAllSilent, {
			h265: [
				{
					width: 1080,
					height: 1920,
					audioCodec: 'aac',
					masterUrl: origin + '/silent-only-1.mp4',
					backupUrls: [origin + '/silent-only-2.mp4'],
				},
			],
		});

		await bridge.request('libraryPage', {
			id: task.id,
			key: 'xiaohongshu:' + idFallback,
			url: origin + '/explore/' + idFallback,
			html: fallbackHtml,
		});
		await bridge.request('libraryPage', {
			id: task.id,
			key: 'xiaohongshu:' + idAllSilent,
			url: origin + '/explore/' + idAllSilent,
			html: allSilentHtml,
		});
		await bridge.request('libraryFeed', {id: task.id, active: false});
		await bridge.tail;

		const done = await bridge.request('libraryTask', {id: task.id});
		assert.deepEqual(
			done.items.map((item) => [item.key, item.status, item.reason]),
			[
				['xiaohongshu:' + idFallback, 'added', null],
				['xiaohongshu:' + idAllSilent, 'failed', 'missing_audio'],
			],
		);

		const [savedWork] = await searchLibrary({key: 'xiaohongshu:' + idFallback}, bridge.options);
		assert.equal(savedWork.status, 'complete');
		assert.equal(savedWork.attachments[0].hasAudio, true);
		assert.equal(savedWork.attachments[0].audioChannels, 2);
		const workMediaProbe = await probeMedia(
			path.join(bridge.options.root, savedWork.attachments[0].path),
		);
		assert.equal(workMediaProbe.hasAudio, true);
		assert.equal(workMediaProbe.audioChannels, 2);

		// Silent-only video must not be silently saved as a complete muxed work.
		const silentWorks = await searchLibrary({key: 'xiaohongshu:' + idAllSilent}, bridge.options);
		assert.equal(silentWorks.length, 0);
	},
);
