import test from 'node:test';
import assert from 'node:assert/strict';
import {
	chmod,
	mkdir,
	mkdtemp,
	readFile,
	readdir,
	realpath,
	rm,
	stat,
	symlink,
	writeFile,
} from 'node:fs/promises';
import net from 'node:net';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {LibraryBridge} from '../native/library-bridge.mjs';
import {NativeController} from '../native/controller.mjs';
import {shouldStopIdle} from '../native/lifecycle.mjs';
import {startServer} from '../native/server.mjs';
import {MessageDecoder} from '../native/protocol.mjs';
import {importLibrary} from '../src/library/index.mjs';
import {findPythonForCookies, readSiteCookies, withSiteCookies} from '../bin/accounts.mjs';

const gif = 'R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw==';
const inlineImage = {kind: 'image', mimeType: 'image/gif', data: gif};

async function sandbox(t, prefix = 'fy-pag-') {
	const dir = await realpath(await mkdtemp(path.join(tmpdir(), prefix)));
	t.after(() => rm(dir, {recursive: true, force: true}));
	return dir;
}

function makePost(id, overrides = {}) {
	const platform = overrides.platform ?? 'x';
	return {
		platform,
		id: String(id),
		sourceUrl: `https://${platform === 'zhihu' ? 'zhuanlan.zhihu.com/p/' : 'x.com/u/status/'}${id}`,
		title: overrides.title ?? `Item ${String(id).padStart(3, '0')}`,
		body: overrides.body ?? `Body for ${id}`,
		bodyComplete: true,
		attachments: overrides.attachments ?? [inlineImage],
		...overrides,
	};
}

test('librarySearch paginates >50 items with offset, limit up to 200, total and hasMore', async (t) => {
	const dir = await sandbox(t);
	const bridge = new LibraryBridge(dir);
	const items = Array.from({length: 65}, (_, i) => makePost(i + 1));
	await importLibrary({version: 1, items}, {...bridge.options, concurrency: 1});

	const page1 = await bridge.request('librarySearch', {offset: 0, limit: 50});
	assert.equal(page1.items.length, 50);
	assert.equal(page1.total, 65);
	assert.equal(page1.hasMore, true);

	const page2 = await bridge.request('librarySearch', {offset: 50, limit: 50});
	assert.equal(page2.items.length, 15);
	assert.equal(page2.total, 65);
	assert.equal(page2.hasMore, false);

	// All 65 keys are distinct across the two pages.
	const keys = new Set([...page1.items, ...page2.items].map((item) => item.key));
	assert.equal(keys.size, 65);

	// limit up to 200 is honored without silently capping at 50 or 100.
	const all = await bridge.request('librarySearch', {offset: 0, limit: 200});
	assert.equal(all.items.length, 65);
	assert.equal(all.total, 65);
	assert.equal(all.hasMore, false);
});

test('librarySearch filters kind=post to include both post and article BEFORE slicing offset/limit', async (t) => {
	const dir = await sandbox(t);
	const bridge = new LibraryBridge(dir);
	// Insert posts and articles first, then 60 video entries after them so newest rows are videos.
	const initial = [
		makePost('p1', {title: 'Photo Post', attachments: [inlineImage]}),
		makePost('a1', {title: 'Markdown Article', bodyFormat: 'markdown', attachments: []}),
		makePost('z1', {platform: 'zhihu', title: 'Zhihu Long Essay', attachments: []}),
	];
	await importLibrary({version: 1, items: initial}, {...bridge.options, concurrency: 1});

	// Insert 55 video records (fake local video via kind=audio which uses inline/text without yt-dlp)
	const audioItems = Array.from({length: 55}, (_, i) =>
		makePost(`aud-${i + 1}`, {
			kind: 'audio',
			title: `Audio ${i + 1}`,
			attachments: [],
		}),
	);
	await importLibrary({version: 1, items: audioItems}, {...bridge.options, concurrency: 1});

	// Filtering kind=post must run BEFORE slicing, and include both post and article!
	const postsPage = await bridge.request('librarySearch', {
		filters: {kind: 'post'},
		offset: 0,
		limit: 10,
	});
	assert.equal(postsPage.total, 3);
	assert.equal(postsPage.hasMore, false);
	assert.deepEqual(postsPage.items.map((item) => item.key).sort(), ['x:a1', 'x:p1', 'zhihu:z1']);
	assert.ok(postsPage.items.some((item) => item.kind === 'post'));
	assert.ok(postsPage.items.some((item) => item.kind === 'article'));

	// kind=video still matches audio works as well.
	const videosPage = await bridge.request('librarySearch', {
		filters: {kind: 'video'},
		paginated: true,
		offset: 0,
		limit: 20,
	});
	assert.equal(videosPage.total, 55);
	assert.equal(videosPage.items.length, 20);
	assert.equal(videosPage.hasMore, true);
});

test('librarySearch supports newest, oldest, title and platform sorting', async (t) => {
	const dir = await sandbox(t);
	const bridge = new LibraryBridge(dir);
	const entries = [
		makePost('1', {platform: 'zhihu', title: 'Charlie', attachments: []}),
		makePost('2', {platform: 'bilibili', title: 'Alpha', attachments: [inlineImage]}),
		makePost('3', {platform: 'x', title: 'Bravo', attachments: [inlineImage]}),
	];
	for (const entry of entries) {
		await importLibrary({version: 1, items: [entry]}, {...bridge.options, concurrency: 1});
	}

	const newest = await bridge.request('librarySearch', {sort: 'newest'});
	assert.deepEqual(
		newest.items.map((i) => i.title),
		['Bravo', 'Alpha', 'Charlie'],
	);

	const oldest = await bridge.request('librarySearch', {sort: 'oldest'});
	assert.deepEqual(
		oldest.items.map((i) => i.title),
		['Charlie', 'Alpha', 'Bravo'],
	);

	const byTitle = await bridge.request('librarySearch', {sort: 'title'});
	assert.deepEqual(
		byTitle.items.map((i) => i.title),
		['Alpha', 'Bravo', 'Charlie'],
	);

	const byPlatform = await bridge.request('librarySearch', {sort: 'platform'});
	assert.deepEqual(
		byPlatform.items.map((i) => i.platform),
		['bilibili', 'x', 'zhihu'],
	);
});

test('libraryDownloads does not create missing outputDir or .fetchy-write-check files on read-only polls', async (t) => {
	const dir = await sandbox(t);
	const missingDefaultDir = path.join(dir, 'Downloads', 'Fetchy');
	const controller = await new NativeController({
		directory: dir,
		defaultDirectory: missingDefaultDir,
		engineOptions: {ytDlpPath: '/custom/yt-dlp', ffmpegLocation: '/custom/ffmpeg'},
	}).initialize();
	t.after(() => controller.close());

	// Poll multiple times on cold start: missingDefaultDir must NOT be created!
	const first = await controller.request('libraryDownloads', {});
	const second = await controller.request('libraryDownloads', {});
	assert.equal(first.downloadsDir, missingDefaultDir);
	assert.equal(second.downloadsDir, missingDefaultDir);
	assert.equal(first.stats.total, 0);
	await assert.rejects(stat(missingDefaultDir), {code: 'ENOENT'});

	// Verify engineOptions were passed into LibraryBridge!
	assert.equal(controller.library.engineOptions.ytDlpPath, '/custom/yt-dlp');
	assert.equal(controller.library.options.ffmpegLocation, '/custom/ffmpeg');

	// Even if the outputDir exists, read-only polls must NOT create .fetchy-write-check-* files.
	await mkdir(missingDefaultDir, {recursive: true});
	await controller.request('libraryDownloads', {});
	const entries = await readdir(missingDefaultDir);
	assert.deepEqual(entries, []);
});

test('library emits throttled live libraryState events over Unix socket on activity', async (t) => {
	const dir = await sandbox(t);
	const controller = await new NativeController({
		directory: dir,
		defaultDirectory: path.join(dir, 'out'),
	}).initialize();
	t.after(() => controller.close());

	const socketPath = path.join(dir, 'bridge.sock');
	const server = await startServer(controller, socketPath);
	t.after(() => server.close());

	const received = [];
	const client = net.createConnection(socketPath);
	const decoder = new MessageDecoder();
	client.pipe(decoder);
	decoder.on('data', (msg) => {
		if (msg.event === 'state' && msg.state?.libraryState) {
			received.push(msg.state.libraryState);
		}
	});
	t.after(() => client.destroy());
	await new Promise((resolve) => client.once('connect', resolve));

	// Trigger a library batch start and wait for completion.
	await controller.request('libraryStart', {
		manifest: {version: 1, items: [makePost('push-1')]},
	});
	await controller.library.tail;
	await new Promise((resolve) => setTimeout(resolve, 60));

	assert.ok(received.length >= 1, 'expected at least one libraryState push event');
	assert.equal(received.at(-1).stats.total, 1);
});

test('shouldStopIdle returns false while urlDownloads has active downloads', () => {
	const controller = {
		task: null,
		choosingDirectory: false,
		webSaves: 0,
		resolvers: new Map(),
		library: {
			active: new Map(),
			preparing: 0,
			urlDownloads: new Map([['url::1', {id: 'url::1'}]]),
		},
	};
	const bridge = {clientCount: 0, lastActivity: 0};
	// Even well past the 5-minute idle threshold, active urlDownloads keeps daemon alive.
	assert.equal(shouldStopIdle(controller, bridge, 10 * 60_000), false);
	controller.library.urlDownloads.clear();
	assert.equal(shouldStopIdle(controller, bridge, 10 * 60_000), true);
});

test('dependencies RPC reports node path/version/required alongside ytdlp, ffmpeg and ffprobe', async (t) => {
	const dir = await sandbox(t);
	const controller = await new NativeController({
		directory: dir,
		runProcess: async (cmd) => ({code: 0, stdout: `${path.basename(cmd)} 1.2.3\n`}),
	}).initialize();
	t.after(() => controller.close());

	const deps = await controller.request('dependencies');
	assert.equal(deps.node.ok, true);
	assert.equal(deps.node.available, true);
	assert.equal(deps.node.path, process.execPath);
	assert.equal(deps.node.version, process.version);
	assert.equal(deps.node.required, '>=22.13.0');
	assert.equal(deps.ytdlp.ok, true);
	assert.equal(deps.ytDlp.available, true);
	assert.equal(deps.ffmpeg.ok, true);
	assert.equal(deps.ffprobe.ok, true);
});

test('findPythonForCookies resolves symlinked yt-dlp shebang (Cellar and env forms)', async (t) => {
	const dir = await sandbox(t);
	// 1. Direct Cellar-style symlink -> real script with #!/.../libexec/bin/python
	const libexecBin = path.join(dir, 'Cellar', 'yt-dlp', '1.0', 'libexec', 'bin');
	const cellarBin = path.join(dir, 'Cellar', 'yt-dlp', '1.0', 'bin');
	const brewBin = path.join(dir, 'bin');
	await mkdir(libexecBin, {recursive: true});
	await mkdir(cellarBin, {recursive: true});
	await mkdir(brewBin, {recursive: true});

	const cellarPython = path.join(libexecBin, 'python');
	await writeFile(cellarPython, '#!/bin/sh\nexit 0\n');
	await chmod(cellarPython, 0o755);

	const realYtDlp = path.join(cellarBin, 'yt-dlp');
	await writeFile(realYtDlp, `#!${cellarPython}\nprint("ok")\n`);
	await chmod(realYtDlp, 0o755);

	const linkedYtDlp = path.join(brewBin, 'yt-dlp');
	await symlink(realYtDlp, linkedYtDlp);

	assert.equal(
		findPythonForCookies({ytDlpPath: linkedYtDlp, envPath: brewBin, platform: 'darwin'}),
		cellarPython,
	);

	// 2. #!/usr/bin/env python3 form resolves python3 from envPath
	const envBin = path.join(dir, 'env-bin');
	await mkdir(envBin, {recursive: true});
	const envPython = path.join(envBin, 'python3');
	await writeFile(envPython, '#!/bin/sh\nexit 0\n');
	await chmod(envPython, 0o755);

	const envYtDlp = path.join(envBin, 'yt-dlp');
	await writeFile(envYtDlp, '#!/usr/bin/env python3\nprint("ok")\n');
	await chmod(envYtDlp, 0o755);

	assert.equal(
		findPythonForCookies({ytDlpPath: envYtDlp, envPath: envBin, platform: 'darwin'}),
		envPython,
	);
});

test('readSiteCookies and withSiteCookies skip spawning Fetchy.app when no session or profile state exists', async (t) => {
	const dir = await sandbox(t, 'fy-nosub-');
	const markerFile = path.join(dir, 'spawned.txt');
	const fakeApp = path.join(dir, 'Fetchy.app');
	const fakeBin = path.join(fakeApp, 'Contents', 'MacOS', 'Fetchy');
	await mkdir(path.dirname(fakeBin), {recursive: true});
	await writeFile(
		fakeBin,
		`#!/bin/sh\necho spawned >> ${JSON.stringify(markerFile)}\necho '{"ok":true,"cookies":[]}'\n`,
	);
	await chmod(fakeBin, 0o755);

	const prevData = process.env.FETCHY_DATA_DIR;
	const prevApp = process.env.FETCHY_DESKTOP_APP;
	process.env.FETCHY_DATA_DIR = dir;
	process.env.FETCHY_DESKTOP_APP = fakeApp;
	t.after(() => {
		if (prevData === undefined) delete process.env.FETCHY_DATA_DIR;
		else process.env.FETCHY_DATA_DIR = prevData;
		if (prevApp === undefined) delete process.env.FETCHY_DESKTOP_APP;
		else process.env.FETCHY_DESKTOP_APP = prevApp;
	});

	const cookies = await readSiteCookies({
		site: 'bilibili',
		profile: '00000000-0000-0000-0000-000000000001',
		hosts: ['bilibili.com'],
		session: ['SESSDATA'],
	});
	assert.deepEqual(cookies, []);

	let receivedCookieFile = 'unset';
	await withSiteCookies('https://www.bilibili.com/video/BV1xx411c7mD', (file) => {
		receivedCookieFile = file;
	});
	assert.equal(receivedCookieFile, undefined);
	// The fake Fetchy.app binary must NEVER have been spawned!
	await assert.rejects(stat(markerFile), {code: 'ENOENT'});
});

test('daemon merges runtime.json path with existing PATH instead of clobbering it', async () => {
	const daemonSrc = await readFile(
		fileURLToPath(new URL('../native/daemon.mjs', import.meta.url)),
		'utf8',
	);
	assert.match(daemonSrc, /mergeEnvPath\(runtime\.path,\s*process\.env\.PATH\)/);
	assert.doesNotMatch(daemonSrc, /process\.env\.PATH\s*=\s*runtime\.path;/);
});

test('librarySearch returns legacy Array when paginated is omitted even with offset', async (t) => {
	const dir = await sandbox(t, 'fy-legacy-');
	const bridge = new LibraryBridge(dir);
	await importLibrary(
		{version: 1, items: [makePost('legacy-1')]},
		{
			...bridge.options,
			concurrency: 1,
		},
	);
	const result = await bridge.request('librarySearch', {
		filters: {kind: 'post'},
		offset: 0,
	});
	assert.equal(Array.isArray(result), true);
	assert.equal(result.length, 1);
	bridge.close();
});

test('findPythonForCookies ignores non-Python #!/bin/sh yt-dlp wrapper shebangs', async () => {
	const dir = await mkdtemp(path.join(tmpdir(), 'fetchy-sh-shebang-'));
	try {
		const binDir = path.join(dir, 'bin');
		await mkdir(binDir, {recursive: true});
		const wrapper = path.join(binDir, 'yt-dlp');
		const siblingPython = path.join(binDir, 'python3');
		await writeFile(wrapper, '#!/bin/sh\nexec python3 -m yt_dlp "$@"\n', {mode: 0o755});
		await writeFile(siblingPython, '#!/bin/sh\nexit 0\n', {mode: 0o755});
		const found = findPythonForCookies({
			ytDlpPath: wrapper,
			envPath: binDir,
			platform: 'linux',
		});
		assert.equal(await realpath(found), await realpath(siblingPython));
	} finally {
		await rm(dir, {recursive: true, force: true});
	}
});

test('native/host.mjs strips caller-supplied source before forwarding to daemon', async () => {
	const hostSrc = await readFile(
		path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../native/host.mjs'),
		'utf8',
	);
	assert.match(hostSrc, /delete params\.source/);
});
