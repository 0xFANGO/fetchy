import assert from 'node:assert/strict';
import test from 'node:test';
import path from 'node:path';
import {runProcess} from '../src/process.mjs';
import {tmpdir} from 'node:os';
import {mkdtemp, rm, stat, writeFile, readFile, readdir} from 'node:fs/promises';
import {
	importLibrary,
	prepareLibraryTask,
	runLibraryTask,
	getLibraryTask,
	searchLibrary,
	exportLibrary,
	removeLibraryWorks,
	renameLibraryWork,
	readBilibiliPage,
	discoverBilibiliFolders,
} from '../src/library/index.mjs';
import {stashFile} from '../src/library/content.mjs';

const png =
	'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/w8AAgMBgSeYB6kAAAAASUVORK5CYII=';
async function shortVideo(opts) {
	const f = path.join(path.dirname(opts.root), 'fixture.mp4');
	const r = await runProcess('ffmpeg', [
		'-v',
		'error',
		'-y',
		'-f',
		'lavfi',
		'-i',
		'color=size=16x16:rate=4',
		'-t',
		'0.5',
		'-c:v',
		'mpeg4',
		f,
	]);
	assert.equal(r.code, 0);
	return readFile(f);
}
const post = (id, extra = {}) => ({
	platform: 'x',
	id,
	sourceUrl: 'https://x.com/sample/status/' + id,
	title: 'Title ' + id,
	author: 'Author',
	body: 'Post ' + id,
	bodyComplete: true,
	...extra,
});
const manifest = (items) => ({version: 1, items});
const folder = (id, items) => ({id, name: 'Folder ' + id, platform: 'x', items});
async function setup(t) {
	const dir = await mkdtemp(path.join(tmpdir(), 'fetchy-library-test-'));
	t.after(() => rm(dir, {recursive: true, force: true}));
	return {root: path.join(dir, 'library')};
}
test('full backfill selects across pages, keeps all memberships and skips previously saved work', async (t) => {
	const opts = await setup(t);
	const image = {kind: 'image', mimeType: 'image/png', data: png};
	const full = {
		version: 1,
		folders: [
			{
				...folder('a'),
				total: 3,
				pages: [
					{
						cursor: null,
						nextCursor: 'older',
						items: [post('1', {attachments: [image]}), post('2')],
					},
					{cursor: 'older', nextCursor: null, items: [post('3')]},
				],
			},
			folder('b', [
				post('1', {attachments: [image], savedAt: '2026-01-01T00:00:00Z', topics: ['volcanoes']}),
			]),
		],
	};
	const selected = await importLibrary(full, {...opts, selected: ['x:1', 'x:3']});
	assert.deepEqual(selected.counts, {added: 2, skipped: 0, partial: 0, failed: 0, pending: 0});
	assert.equal(selected.folders[0].pagesRead, 2);
	assert.equal(selected.folders[0].complete, true);
	const [first] = await searchLibrary({folder: 'b', topic: 'volcanoes', query: 'Author'}, opts);
	assert.deepEqual(
		first.folders.map((f) => f.id),
		['a', 'b'],
	);
	assert.equal(first.folders[1].savedAt, '2026-01-01T00:00:00Z');
	assert.equal((await readdir(path.join(opts.root, 'media'))).length, 1);
	const all = await importLibrary(full, opts);
	assert.equal(all.counts.added, 1);
	assert.equal(all.counts.skipped, 2);
	const rerun = await importLibrary(full, opts);
	assert.equal(rerun.counts.skipped, 3);
	full.folders[1].items.push(post('4'));
	const later = await importLibrary(full, opts);
	assert.equal(later.counts.added, 1);
	assert.equal(later.counts.skipped, 3);
	const out = await exportLibrary({key: 'x:1'}, opts);
	assert.equal(out.items[0].savedAt, '2026-01-01T00:00:00Z');
	assert.ok(!('filepath' in out.items[0]));
	const importedInto = await setup(t);
	const reimport = await importLibrary(out, {...importedInto, sourceDir: opts.root});
	assert.equal(reimport.status, 'completed');
	assert.deepEqual((await searchLibrary({}, importedInto))[0].attachments, first.attachments);
});
test('original body, text-only posts, Markdown links, missing items and attachment order survive offline', async (t) => {
	const opts = await setup(t);
	const file = await importLibrary(
		manifest([
			post('11', {
				body: '# Beginning\n\nmiddle [original](https://example.org/post)\n\nend <unsafe>',
				bodyFormat: 'markdown',
				attachments: [
					{kind: 'image', mimeType: 'image/png', data: png, alt: 'First'},
					{kind: 'video', missing: true},
					{kind: 'image', mimeType: 'image/png', data: png, alt: 'Last'},
				],
				notes: 'personal',
				translation: 'translated',
			}),
			post('12'),
			post('13', {body: '', bodyComplete: false}),
		]),
		opts,
	);
	assert.equal(file.counts.partial, 2);
	assert.equal(file.counts.added, 1);
	const html = await readFile(file.items[0].filepath, 'utf8');
	for (const part of [
		'<h1>Beginning</h1>',
		'middle <a',
		'end &lt;unsafe&gt;',
		'Notes',
		'personal',
		'Translation',
	])
		assert.ok(html.includes(part));
	assert.ok(html.indexOf('alt="First"') < html.indexOf('Missing video'));
	assert.ok(html.indexOf('Missing video') < html.indexOf('alt="Last"'));
	const article = await importLibrary(
		manifest([
			post('11', {
				body: '# More complete',
				bodyFormat: 'markdown',
				attachments: [
					{kind: 'image', mimeType: 'image/png', data: png},
					{
						kind: 'video',
						mimeType: 'video/mp4',
						data: (await shortVideo(opts)).toString('base64'),
					},
					{kind: 'image', mimeType: 'image/png', data: png},
				],
			}),
		]),
		opts,
	);
	assert.equal(article.counts.added, 1);
	assert.equal((await searchLibrary({key: 'x:11'}, opts))[0].status, 'complete');
});
test('worker interruption resumes pending entries; failure-only retries and malformed entries do not erase successes', async (t) => {
	const opts = await setup(t);
	const signal = new AbortController();
	const task = await prepareLibraryTask(manifest([post('1'), post('2'), post('3')]), opts);
	await assert.rejects(
		runLibraryTask(task.id, {...opts, signal: signal.signal, onProgress: () => signal.abort()}),
		{name: 'AbortError'},
	);
	assert.equal((await getLibraryTask(task.id, opts)).status, 'interrupted');
	const result = await runLibraryTask(task.id, opts);
	assert.equal(result.counts.added, 3);
	const input = manifest([
		{...post('100'), kind: 'video', body: '', bodyComplete: false},
		post('5'),
		{},
	]);
	const failed = await importLibrary(input, {
		...opts,
		downloadVideo: async () => {
			throw Object.assign(new Error(), {code: 'network_error'});
		},
	});
	assert.equal(failed.counts.failed, 2);
	assert.equal(failed.counts.added, 1);
	let n = 0;
	const fixed = await runLibraryTask(failed.id, {
		...opts,
		retryFailed: true,
		downloadVideo: async (_url, options) => {
			n++;
			const filepath = path.join(options.outputDir, 'clip.mp4');
			await writeFile(filepath, await shortVideo(opts));
			return {platform: 'x', id: '100', filepath, title: 'new'};
		},
	});
	assert.equal(n, 1);
	assert.equal(fixed.counts.added, 2);
	assert.equal(fixed.counts.failed, 1);
});
test('separate task handles save the same video once; a preview-only manifest never reads arbitrary local paths', async (t) => {
	const opts = await setup(t);
	const src = manifest([{...post('10'), kind: 'video', body: ''}]);
	let calls = 0;
	const downloadVideo = async (_, options) => {
		calls++;
		await new Promise((r) => setTimeout(r, 40));
		const filepath = path.join(options.outputDir, 'x.mp4');
		await writeFile(filepath, await shortVideo(opts));
		return {id: '10', platform: 'x', filepath};
	};
	const [a, b] = await Promise.all([
		importLibrary(src, {...opts, downloadVideo}),
		importLibrary(src, {...opts, downloadVideo}),
	]);
	assert.equal(calls, 1);
	assert.equal(a.counts.skipped + b.counts.skipped, 1);
	const p = await importLibrary(
		manifest([
			post('6', {
				attachments: [
					{kind: 'image', path: '/outside.png'},
					{kind: 'image', path: '../outside.png'},
					{
						kind: 'image',
						mimeType: 'image/png',
						data: Buffer.from('this is not an image').toString('base64'),
					},
				],
			}),
		]),
		{...opts, sourceDir: opts.root},
	);
	assert.equal(p.counts.partial, 1);
});
test('duplicate offline cursor is marked partial; a Bilibili page failure resumes from the first unread page', async (t) => {
	const opts = await setup(t);
	const malformed = await importLibrary(
		{
			version: 1,
			folders: [
				{
					...folder('x'),
					pages: [
						{cursor: null, nextCursor: 'a', items: [post('a')]},
						{cursor: 'a', nextCursor: 'a', items: [post('b')]},
					],
				},
			],
		},
		opts,
	);
	assert.equal(malformed.folders[0].reason, 'incomplete_cursor');
	assert.equal(malformed.status, 'partial');
	const fav = {
		version: 1,
		folders: [{id: '123', platform: 'bilibili', source: {type: 'bilibili', id: '123'}}],
	};
	const calls = [];
	let allow = false;
	const fetchImpl = async (u) => {
		const n = Number(u.searchParams.get('pn'));
		calls.push(n);
		if (n === 2 && !allow) throw new Error('network');
		return Response.json({
			code: 0,
			data: {
				info: {id: 123, media_count: 2, title: 'Fav'},
				has_more: n === 1,
				medias: [
					{
						type: 2,
						bvid: n === 1 ? 'BV1TeJ96EE5t' : 'BV19Pnb6REhD',
						title: 'Video',
						fav_time: 1720000000,
					},
				],
			},
		});
	};
	const limited = await importLibrary(fav, {...opts, selected: [], fetchImpl});
	assert.equal(limited.status, 'partial');
	assert.equal(limited.folders[0].nextPage, 2);
	assert.deepEqual(calls, [1, 2]);
	allow = true;
	const ok = await runLibraryTask(limited.id, {...opts, fetchImpl});
	assert.equal(ok.status, 'completed');
	assert.deepEqual(calls, [1, 2, 2]);
	assert.equal(ok.folders[0].read, 2);
	const page = await readBilibiliPage('123', 2, {fetchImpl});
	assert.equal(page.items[0].savedAt, '2024-07-03T09:46:40.000Z');
});
test('Bilibili account discovery scopes cookies to its HTTPS API and reports partial list counts', async (t) => {
	const opts = await setup(t),
		file = path.join(path.dirname(opts.root), 'test-cookies.txt');
	await writeFile(
		file,
		'.bilibili.com\tTRUE\t/\tTRUE\t0\tSESSDATA\tfake-test\n.other.example\tTRUE\t/\tTRUE\t0\tprivate\twrong',
	);
	const result = await discoverBilibiliFolders({
		cookiesFile: file,
		fetchImpl: async (url, options) => {
			assert.equal(url.origin, 'https://api.bilibili.com');
			assert.equal(options.redirect, 'error');
			assert.equal(options.headers.Cookie, 'SESSDATA=fake-test');
			return Response.json({
				code: 0,
				data: url.pathname.endsWith('nav')
					? {mid: 55, isLogin: true}
					: {count: 2, list: [{id: 1, title: 'one', media_count: 4}]},
			});
		},
	});
	assert.equal(result.scope, 'created');
	assert.equal(result.complete, false);
	assert.equal(result.folders[0].id, '1');
});

test('different Bilibili parts have different archive identities, and absent selections stay visible', async (t) => {
	const opts = await setup(t),
		platform = 'bilibili',
		id = 'BV1TeJ96EE5t';
	const base = {
		platform,
		id,
		sourceUrl: 'https://www.bilibili.com/video/' + id + '/',
		body: 'part one',
		bodyComplete: true,
	};
	const result = await importLibrary(
		manifest([base, {...base, sourceUrl: base.sourceUrl + '?p=2', body: 'part two'}]),
		{...opts, selected: ['bilibili:' + id, 'bilibili:' + id + '_p2', 'bilibili:gone']},
	);
	assert.equal(result.counts.added, 2);
	assert.equal(result.counts.failed, 1);
	assert.equal(result.items.find((x) => x.key === 'bilibili:gone').reason, 'selection_missing');
	const rows = await searchLibrary({platform}, opts);
	assert.notEqual(rows[0].filepath, rows[1].filepath);
});

test('a standalone download fills its slot in a post and preserves the body and adjacent images in either import order', async (t) => {
	const mp4 = await shortVideo(await setup(t));
	const media = {kind: 'video', mimeType: 'video/mp4', data: mp4.toString('base64')};
	const first = {kind: 'image', mimeType: 'image/png', data: png, alt: 'First photo'};
	const last = {...first, alt: 'Last photo'};
	const original = post('655', {
		title: 'Original title',
		body: '# First\nMiddle\nLast',
		bodyFormat: 'markdown',
		attachments: [first, {kind: 'video', missing: true, alt: 'The clip'}, last],
		notes: 'My own notes',
		topics: ['research'],
	});
	const standalone = post('655', {
		kind: 'video',
		body: '',
		author: '',
		title: 'clip.mp4',
		bodyComplete: true,
		attachments: [media],
	});
	for (const inputs of [
		[original, standalone],
		[standalone, original],
	]) {
		const opts = await setup(t);
		for (const item of inputs) await importLibrary(manifest([item]), opts);
		for (const item of inputs) {
			const repeated = await importLibrary(manifest([item]), opts);
			assert.equal(repeated.counts.skipped, 1);
		}
		const [entry] = await searchLibrary({key: 'x:655'}, opts);
		assert.equal(entry.body, original.body);
		assert.equal(entry.bodyFormat, 'markdown');
		assert.equal(entry.title, original.title);
		assert.equal(entry.author, original.author);
		assert.equal(entry.notes, original.notes);
		assert.deepEqual(entry.topics, original.topics);
		assert.deepEqual(
			entry.attachments.map((a) => [a.kind, a.alt, !!a.path]),
			[
				['image', 'First photo', true],
				['video', 'The clip', true],
				['image', 'Last photo', true],
			],
		);
		assert.equal(entry.status, 'complete');
	}
});

test('a media-only refresh preserves missing original text and specific partial coverage', async (t) => {
	const opts = await setup(t);
	const data = (await shortVideo(opts)).toString('base64');
	const attachment = {kind: 'video', mimeType: 'video/mp4', data};
	await importLibrary(
		manifest([
			post('656', {
				body: 'Caption preview',
				bodyComplete: false,
				attachments: [{kind: 'video', missing: true}],
				missing: ['album coverage unknown'],
			}),
		]),
		opts,
	);
	const updated = await importLibrary(
		manifest([
			post('656', {kind: 'video', body: '', bodyComplete: true, attachments: [attachment]}),
		]),
		opts,
	);
	assert.equal(updated.counts.partial, 1);
	const [record] = await searchLibrary({key: 'x:656'}, opts);
	assert.equal(record.body, 'Caption preview');
	assert.equal(record.bodyComplete, false);
	assert.deepEqual(record.missing, ['album coverage unknown', 'full text']);
	const full = await importLibrary(
		manifest([
			post('656', {body: 'All original text', bodyComplete: true, attachments: [attachment]}),
		]),
		opts,
	);
	assert.equal(full.counts.added, 1);
	assert.deepEqual((await searchLibrary({key: 'x:656'}, opts))[0].missing, []);
});

test('retry selection only touches requested failed items and leaves completed rows alone', async (t) => {
	const opts = await setup(t);
	const selected = ['701', '702'].map((id) =>
		post(id, {kind: 'video', body: '', bodyComplete: false}),
	);
	const failed = await importLibrary(manifest([...selected, post('703')]), {
		...opts,
		downloadVideo: async () => {
			throw Object.assign(new Error(), {code: 'unavailable'});
		},
	});
	const attempted = [];
	const fixture = await shortVideo(opts);
	const downloadVideo = async (url, {outputDir}) => {
		const id = new URL(url).pathname.split('/').pop();
		attempted.push(id);
		const filepath = path.join(outputDir, 'fixture.mp4');
		await writeFile(filepath, fixture);
		return {id, platform: 'x', filepath};
	};
	await assert.rejects(runLibraryTask(failed.id, {...opts, retryFailed: true, selected: 'x:701'}), {
		code: 'invalid_options',
	});
	const one = await runLibraryTask(failed.id, {
		...opts,
		retryFailed: true,
		selected: ['x:702', 'x:703'],
		downloadVideo,
	});
	assert.deepEqual(attempted, ['702']);
	assert.deepEqual(one.counts, {added: 2, skipped: 0, partial: 0, failed: 1, pending: 0});
	assert.equal(one.items.find((x) => x.key === 'x:701').reason, 'unavailable');
	await runLibraryTask(failed.id, {...opts, retryFailed: true, selected: [], downloadVideo});
	assert.deepEqual(attempted, ['702']);
	const rest = await runLibraryTask(failed.id, {...opts, retryFailed: true, downloadVideo});
	assert.equal(rest.counts.failed, 0);
	assert.deepEqual(attempted, ['702', '701']);
});

test('renaming keeps the new title through later saves; removing leaves media another work still uses', async (t) => {
	const opts = await setup(t);
	const image = {kind: 'image', mimeType: 'image/png', data: png};
	await importLibrary(
		manifest([post('1', {attachments: [image]}), post('2', {attachments: [image]})]),
		opts,
	);
	assert.deepEqual(await renameLibraryWork('x:1', '  My  name ', opts), {
		key: 'x:1',
		title: 'My name',
	});
	await importLibrary(manifest([post('1', {attachments: [image], body: 'Edited'})]), opts);
	const [renamed] = await searchLibrary({key: 'x:1'}, opts);
	assert.equal(renamed.customTitle, 'My name');
	assert.equal(renamed.title, 'Title 1');
	assert.match(await readFile(renamed.filepath, 'utf8'), /<h1>My name<\/h1>/);
	assert.equal((await searchLibrary({query: 'my name'}, opts)).length, 1);
	await renameLibraryWork('x:1', '', opts);
	assert.equal((await searchLibrary({key: 'x:1'}, opts))[0].customTitle, undefined);

	const [shared] = (await searchLibrary({key: 'x:2'}, opts))[0].attachments;
	const first = await removeLibraryWorks(['x:1'], opts);
	assert.deepEqual(first.removed, ['x:1']);
	assert.deepEqual(first.files, [path.dirname(renamed.filepath)]);
	const second = await removeLibraryWorks(['x:2', 'x:missing'], opts);
	assert.deepEqual(second.removed, ['x:2']);
	assert.ok(second.files.includes(path.join(opts.root, shared.path)));
	assert.equal((await searchLibrary({}, opts)).length, 0);
	await assert.rejects(renameLibraryWork('x:2', 'Gone', opts), {code: 'not_found'});
	await assert.rejects(removeLibraryWorks('x:1', opts), {code: 'invalid_options'});
	await stat(path.join(opts.root, shared.path));
});
test('task entries carry the title and link of entries that never saved', async (t) => {
	const opts = await setup(t);
	const task = await importLibrary(
		manifest([post('1'), post('2', {coverage: 'unavailable_resource', title: 'Gone post'})]),
		opts,
	);
	const items = (await getLibraryTask(task.id, opts)).items;
	const gone = items.find((i) => i.key === 'x:2');
	assert.equal(gone.status, 'failed');
	assert.equal(gone.title, 'Gone post');
	assert.equal(gone.sourceUrl, 'https://x.com/sample/status/2');
	assert.equal(gone.platform, 'x');
	assert.equal(gone.filepath, null);
});

test('saveItem forwards tool paths and maxHeight, stash uses ffprobePath, and selection accepts Set or Array', async (t) => {
	const opts = await setup(t);
	const dir = path.dirname(opts.root);
	const probeTrace = path.join(dir, 'ffprobe-trace.txt');
	const fakeProbe = path.join(dir, 'custom-ffprobe.mjs');
	await writeFile(
		fakeProbe,
		[
			'#!/usr/bin/env node',
			`import {appendFileSync} from 'node:fs';`,
			`appendFileSync(${JSON.stringify(probeTrace)}, process.argv.slice(2).join(' ') + '\\n');`,
			`console.log(JSON.stringify({streams: [{codec_type: 'video', width: 16, height: 16}], format: {duration: '1.2'}}));`,
		].join('\n'),
		{mode: 0o755},
	);

	let forwardedOpts = null;
	const mp4Bytes = await shortVideo(opts);
	const customDownload = async (_url, downloadOpts) => {
		forwardedOpts = downloadOpts;
		const out = path.join(downloadOpts.outputDir, 'downloaded.mp4');
		await writeFile(out, mp4Bytes);
		return {
			platform: 'x',
			id: '901',
			title: 'Forwarded video title',
			filepath: out,
			bytes: mp4Bytes.length,
			validation: {video: true, durationSeconds: 0.5},
		};
	};

	const result = await importLibrary(
		manifest([
			post('901', {kind: 'video', body: '', bodyComplete: false}),
			post('902', {kind: 'video', body: '', bodyComplete: false}),
		]),
		{
			...opts,
			selected: new Set(['x:901']),
			ytDlpPath: '/custom/bin/yt-dlp',
			ffmpegLocation: '/custom/bin/ffmpeg',
			ffprobePath: fakeProbe,
			maxHeight: 720,
			downloadVideo: customDownload,
		},
	);
	assert.equal(result.counts.added, 1);
	assert.ok(forwardedOpts);
	assert.equal(forwardedOpts.ytDlpPath, '/custom/bin/yt-dlp');
	assert.equal(forwardedOpts.ffmpegLocation, '/custom/bin/ffmpeg');
	assert.equal(forwardedOpts.ffprobePath, fakeProbe);
	assert.equal(forwardedOpts.maxHeight, 720);
	const traceContent = await readFile(probeTrace, 'utf8');
	assert.ok(traceContent.includes('.incoming-'), 'stash must invoke custom options.ffprobePath');
});

test('library content stashes .vtt and .srt subtitle attachments without ffprobe and renders subtitle links', async (t) => {
	const opts = await setup(t);
	const stageDir = path.join(path.dirname(opts.root), 'subs-stage');
	await import('node:fs/promises').then(({mkdir}) => mkdir(stageDir, {recursive: true}));

	const vttFile = path.join(stageDir, 'video.zh-Hans.vtt');
	const srtFile = path.join(stageDir, 'video.en.srt');
	const badVtt = path.join(stageDir, 'fake.vtt');
	await writeFile(vttFile, '\uFEFFWEBVTT\n\n00:00:00.000 --> 00:00:02.000\n你好世界\n', 'utf8');
	await writeFile(srtFile, '1\n00:00:00,000 --> 00:00:02,000\nHello world\n', 'utf8');
	await writeFile(badVtt, Buffer.from([0x00, 0x01, 0x02, 0x03, 0x04, 0x05, 0x06, 0x07]));

	// Pass an intentionally missing ffprobePath to confirm subtitles skip ffprobe
	const stashedVtt = await stashFile(opts.root, vttFile, 'subtitle', 'text/vtt', {
		ffprobePath: '/nonexistent/ffprobe',
	});
	const stashedSrt = await stashFile(opts.root, srtFile, 'subtitle', 'application/x-subrip', {
		ffprobePath: '/nonexistent/ffprobe',
	});
	assert.ok(stashedVtt.endsWith('.vtt'));
	assert.ok(stashedSrt.endsWith('.srt'));

	await assert.rejects(stashFile(opts.root, badVtt, 'subtitle', 'text/vtt'), {
		code: 'invalid_attachment',
	});
	await assert.rejects(stashFile(opts.root, vttFile, 'image', 'text/vtt'), {
		code: 'invalid_attachment',
	});

	// Archive a video work with both video and subtitle attachments
	const videoBytes = await shortVideo(opts);
	const videoFile = path.join(stageDir, 'clip.mp4');
	await writeFile(videoFile, videoBytes);
	const imported = await importLibrary(
		manifest([
			{
				platform: 'youtube',
				id: 'subTest0001',
				sourceUrl: 'https://www.youtube.com/watch?v=subTest0001',
				title: 'Subtitle Archive Test',
				kind: 'video',
				body: '',
				bodyComplete: true,
				attachments: [
					{kind: 'video', mimeType: 'video/mp4', name: 'clip.mp4', path: 'clip.mp4'},
					{
						kind: 'subtitle',
						mimeType: 'text/vtt',
						name: 'video.zh-Hans.vtt',
						path: 'video.zh-Hans.vtt',
					},
					{
						kind: 'subtitle',
						mimeType: 'application/x-subrip',
						name: 'video.en.srt',
						path: 'video.en.srt',
					},
				],
			},
		]),
		{...opts, sourceDir: stageDir},
	);
	assert.equal(imported.status, 'completed');
	assert.equal(imported.counts.added, 1);

	const [work] = await searchLibrary({key: 'youtube:subTest0001'}, opts);
	assert.equal(work.attachments.length, 3);
	assert.equal(work.attachments[0].kind, 'video');
	assert.equal(work.attachments[1].kind, 'subtitle');
	assert.ok(work.attachments[1].path.endsWith('.vtt'));
	assert.equal(work.attachments[2].kind, 'subtitle');
	assert.ok(work.attachments[2].path.endsWith('.srt'));

	const html = await readFile(work.filepath, 'utf8');
	assert.match(html, /<video /);
	assert.match(html, /Subtitle: video\.zh-Hans\.vtt/);
	assert.match(html, /Subtitle: video\.en\.srt/);
	assert.doesNotMatch(html, /<img[^>]*\.vtt/);

	// Relaxed SRT validation: trailing space after cue index, 1-2 ms digits, and >64 leading whitespace bytes
	const spacedSrt = path.join(stageDir, 'spaced.srt');
	const shortMsSrt = path.join(stageDir, 'short-ms.srt');
	const paddedSrt = path.join(stageDir, 'padded.srt');
	await writeFile(spacedSrt, '1 \r\n00:00:00,000 --> 00:00:01,500\r\nHi\r\n', 'utf8');
	await writeFile(shortMsSrt, '1\n00:00:00,5 --> 00:00:01,25\nShort ms\n', 'utf8');
	await writeFile(
		paddedSrt,
		'\n'.repeat(80) + '1\n00:00:00,000 --> 00:00:01,000\nAfter blank lines\n',
		'utf8',
	);
	for (const f of [spacedSrt, shortMsSrt, paddedSrt]) {
		const stashed = await stashFile(opts.root, f, 'subtitle', 'application/x-subrip', {
			ffprobePath: '/nonexistent/ffprobe',
		});
		assert.ok(stashed.endsWith('.srt'), `accepted valid SRT: ${path.basename(f)}`);
	}
});

test('publishLibraryMedia keeps single media + subtitle sidecars flat with language suffix and saveItem tolerates malformed sidecar subtitles', async (t) => {
	const opts = await setup(t);
	const stageDir = path.join(path.dirname(opts.root), 'flat-sub-stage');
	const outDir = path.join(path.dirname(opts.root), 'downloads-out');
	await import('node:fs/promises').then(({mkdir}) => mkdir(stageDir, {recursive: true}));

	const videoBytes = await shortVideo(opts);
	await writeFile(path.join(stageDir, 'demo.mp4'), videoBytes);
	await writeFile(
		path.join(stageDir, 'Demo Video.en.vtt'),
		'WEBVTT\n\n00:00:00.000 --> 00:00:01.000\nHello\n',
		'utf8',
	);

	// Even when subtitle is listed before video, single-media + subtitle publishes flat (savedDir: null)
	const imported = await importLibrary(
		manifest([
			{
				platform: 'youtube',
				id: 'flatSub0001',
				sourceUrl: 'https://www.youtube.com/watch?v=flatSub0001',
				title: 'Demo Video',
				kind: 'video',
				body: '',
				bodyComplete: true,
				attachments: [
					{
						kind: 'subtitle',
						mimeType: 'text/vtt',
						name: 'Demo Video.en.vtt',
						path: 'Demo Video.en.vtt',
					},
					{kind: 'video', mimeType: 'video/mp4', name: 'demo.mp4', path: 'demo.mp4'},
				],
			},
		]),
		{...opts, sourceDir: stageDir, outputDir: outDir},
	);
	assert.equal(imported.status, 'completed');
	const [work] = await searchLibrary({key: 'youtube:flatSub0001'}, opts);
	assert.equal(work.savedDir, undefined);
	assert.deepEqual(
		work.savedFiles.map((f) => path.basename(f)),
		['Demo Video.mp4', 'Demo Video.en.vtt'],
	);
	assert.deepEqual((await readdir(outDir)).sort(), ['Demo Video.en.vtt', 'Demo Video.mp4']);

	// Malformed sidecar subtitle returned by downloadVideo must NOT abort a verified video save
	const res = await importLibrary(
		manifest([
			{
				platform: 'youtube',
				id: 'badSidecar1',
				sourceUrl: 'https://www.youtube.com/watch?v=badSidecar1',
				title: 'Resilient Video',
				kind: 'video',
				body: '',
				bodyComplete: false,
			},
		]),
		{
			...opts,
			subtitles: true,
			downloadVideo: async (_url, dlOpts) => {
				const mp4Path = path.join(dlOpts.outputDir, 'Resilient Video.mp4');
				const badSub = path.join(dlOpts.outputDir, 'Resilient Video.en.srt');
				const goodSub = path.join(dlOpts.outputDir, 'Resilient Video.zh-Hans.vtt');
				await writeFile(mp4Path, videoBytes);
				await writeFile(badSub, 'not a real subtitle file at all', 'utf8');
				await writeFile(goodSub, 'WEBVTT\n\n00:00:00.000 --> 00:00:01.000\n正常字幕\n', 'utf8');
				return {
					platform: 'youtube',
					id: 'badSidecar1',
					title: 'Resilient Video',
					filepath: mp4Path,
					subtitles: [badSub, goodSub],
				};
			},
		},
	);
	assert.equal(res.status, 'completed');
	assert.equal(res.counts.added, 1);
	const [resilient] = await searchLibrary({key: 'youtube:badSidecar1'}, opts);
	assert.equal(resilient.status, 'complete');
	assert.equal(resilient.attachments.filter((a) => a.kind === 'video' && a.path).length, 1);
	const subs = resilient.attachments.filter((a) => a.kind === 'subtitle' && a.path);
	assert.equal(subs.length, 1);
	assert.equal(subs[0].name, 'Resilient Video.zh-Hans.vtt');
});
