import test from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {EventEmitter} from 'node:events';
import {chmod, copyFile, mkdir, mkdtemp, readFile, realpath, rm, writeFile} from 'node:fs/promises';
import path from 'node:path';
import {tmpdir} from 'node:os';
import {fileURLToPath} from 'node:url';
import {startServer} from '../native/server.mjs';
import {GET_HELP, extractCliUrl, getOne} from '../bin/get.mjs';
import {
	createProgress,
	errorHint,
	formatAccountsReport,
	formatGetResult,
	formatImportResult,
	formatInfoResult,
	formatLibraryList,
	printError,
} from '../bin/format.mjs';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CLI = path.join(REPO_ROOT, 'bin/fetchy.mjs');

async function cliEnv(t) {
	const dir = await mkdtemp(path.join(tmpdir(), 'fy-cli-'));
	t.after(() => rm(dir, {recursive: true, force: true}));
	return {
		dir,
		env: {
			...process.env,
			FETCHY_DATA_DIR: path.join(dir, 'data'),
			FETCHY_LIBRARY_DIR: path.join(dir, 'library'),
			FETCHY_DESKTOP_APP: path.join(dir, 'missing.app'),
		},
	};
}

function runCli(args, {env = process.env, cwd = REPO_ROOT, script = CLI} = {}) {
	return new Promise((resolve, reject) => {
		const child = spawn(process.execPath, [script, ...args], {
			cwd,
			env: {NODE_NO_WARNINGS: '1', ...env},
			stdio: ['ignore', 'pipe', 'pipe'],
		});
		const stdout = [];
		const stderr = [];
		const timer = setTimeout(() => {
			child.kill('SIGKILL');
			reject(new Error('CLI timed out'));
		}, 15_000);
		child.stdout.on('data', (chunk) => stdout.push(chunk));
		child.stderr.on('data', (chunk) => stderr.push(chunk));
		child.on('error', (err) => {
			clearTimeout(timer);
			reject(err);
		});
		child.on('close', (code) => {
			clearTimeout(timer);
			resolve({
				code,
				stdout: Buffer.concat(stdout).toString('utf8'),
				stderr: Buffer.concat(stderr).toString('utf8'),
			});
		});
	});
}

test('CLI --version reports package version and doctor --json returns structured checks', async (t) => {
	const {env} = await cliEnv(t);
	const pkg = JSON.parse(await readFile(path.join(REPO_ROOT, 'package.json'), 'utf8'));
	const ver = await runCli(['--version'], {env});
	assert.equal(ver.code, 0);
	assert.equal(ver.stdout.trim(), `fetchy ${pkg.version}`);

	const doc = await runCli(['doctor', '--json'], {env});
	const parsed = JSON.parse(doc.stdout);
	assert.equal(typeof parsed.ok, 'boolean');
	assert.ok(Array.isArray(parsed.checks));
	assert.ok(parsed.checks.some((c) => c.name === 'yt-dlp'));
	assert.ok(parsed.checks.some((c) => c.name === 'Browsers'));
});

test('CLI auth use / status and accounts preserve JSON contracts', async (t) => {
	const {env} = await cliEnv(t);
	const setRes = await runCli(['auth', 'use', 'ego:Profile 2'], {env});
	assert.equal(setRes.code, 0);
	const setBody = JSON.parse(setRes.stdout);
	assert.equal(setBody.mode, 'browser');
	assert.equal(setBody.browser, 'ego:Profile 2');

	const statusRes = await runCli(['auth', 'status'], {env});
	assert.equal(statusRes.code, 0);
	const statusBody = JSON.parse(statusRes.stdout);
	assert.equal(statusBody.cookieSource.browser, 'ego:Profile 2');
	assert.ok(Array.isArray(statusBody.accounts));

	// Desktop app expects `fetchy accounts` to output a bare JSON array when piped
	const accountsRes = await runCli(['accounts'], {env});
	assert.equal(accountsRes.code, 0);
	const accountsBody = JSON.parse(accountsRes.stdout);
	assert.ok(Array.isArray(accountsBody));
	assert.ok(accountsBody.some((row) => row.site === 'bilibili'));

	const resetRes = await runCli(['auth', 'use', 'desktop'], {env});
	assert.equal(resetRes.code, 0);
	assert.equal(JSON.parse(resetRes.stdout).mode, 'desktop');
});

test('CLI routes flags before URL to get command instead of legacy resolve/download', async (t) => {
	const {env} = await cliEnv(t);
	const res = await runCli(['-o', '/tmp/ignored', '--no-cookies', 'http://user:pw@example.com/v'], {
		env,
	});
	assert.equal(res.code, 1);
	const err = JSON.parse(res.stderr);
	assert.equal(err.error.code, 'invalid_url');

	const conflict = await runCli(
		['-b', 'ego', '--no-cookies', 'https://www.youtube.com/watch?v=jNQXAC9IVRw'],
		{env},
	);
	assert.equal(conflict.code, 1);
	assert.equal(JSON.parse(conflict.stderr).error.code, 'invalid_arguments');
});

test('extractCliUrl extracts share prose and upgrades mobile HTTP short links only', () => {
	assert.equal(
		extractCliUrl('7.12 复制打开抖音，看看【测试作品】 https://v.douyin.com/abcDEF123/ 很好看！'),
		'https://v.douyin.com/abcDEF123/',
	);
	assert.equal(
		extractCliUrl('小红书分享 http://xhslink.com/o/test123，快来看'),
		'https://xhslink.com/o/test123',
	);
	assert.equal(extractCliUrl('http://b23.tv/BV1xx411c7mD'), 'https://b23.tv/BV1xx411c7mD');
	// Non-short-link HTTP URLs are preserved untouched so core validation rules still apply
	assert.equal(extractCliUrl('http://youtu.be/jNQXAC9IVRw'), 'http://youtu.be/jNQXAC9IVRw');
});

test('getOne retries anonymously when implicit cookies cause no_formats on a public video', async (t) => {
	const {dir} = await cliEnv(t);
	const fakeYtDlp = path.join(dir, 'yt-dlp');
	const fakeCookieFile = path.join(dir, 'cookies.txt');
	await writeFile(fakeCookieFile, '# Netscape HTTP Cookie File\n');
	// Fails with "Requested format is not available" when --cookies is passed; succeeds anonymously
	const script = `#!/bin/sh
for arg in "$@"; do
  if [ "$arg" = "--cookies" ]; then
    echo "ERROR: [youtube] jNQXAC9IVRw: Requested format is not available." >&2
    exit 1
  fi
done
cat <<'JSON'
{"id":"jNQXAC9IVRw","extractor_key":"Youtube","title":"Me at the zoo","duration":19,"formats":[{"format_id":"18","ext":"mp4","height":360,"width":480,"vcodec":"avc1.42001E","acodec":"mp4a.40.2"}]}
JSON
`;
	await writeFile(fakeYtDlp, script, {mode: 0o755});

	const info = await getOne('info', 'https://www.youtube.com/watch?v=jNQXAC9IVRw', {
		ytDlpPath: fakeYtDlp,
		_withSiteCookies: async (_input, run) => run(fakeCookieFile),
		_hasSession: async () => false,
	});
	assert.equal(info.id, 'jNQXAC9IVRw');
	assert.equal(info.cookieFallback, 'anonymous');
	assert.equal(info.formats.length, 1);

	// Explicit --from-browser should NOT silently drop cookies
	await assert.rejects(
		getOne('info', 'https://www.youtube.com/watch?v=jNQXAC9IVRw', {
			ytDlpPath: fakeYtDlp,
			fromBrowser: 'ego',
			_withSiteCookies: async (_input, run) => run(fakeCookieFile),
			_hasSession: async () => false,
		}),
		{code: 'no_formats'},
	);
});

test('getOne falls back to desktop extract-media when Douyin hits session_required', async (t) => {
	const {dir} = await cliEnv(t);
	const fakeYtDlp = path.join(dir, 'yt-dlp');
	await writeFile(
		fakeYtDlp,
		'#!/bin/sh\necho "ERROR: [Douyin] 7123456789012345678: Fresh cookies (not necessarily logged in) are needed" >&2\nexit 1\n',
		{mode: 0o755},
	);

	let extractedTarget = null;
	const info = await getOne('info', 'https://www.douyin.com/video/7123456789012345678', {
		ytDlpPath: fakeYtDlp,
		_withSiteCookies: async (_input, run) => run(undefined),
		_hasSession: async () => true,
		_extractMedia: async (target) => {
			extractedTarget = target;
			return {
				userAgent: 'Mozilla/5.0',
				media: {
					platform: 'douyin',
					id: '7123456789012345678',
					title: '抖音测试视频',
					durationSeconds: 12,
					formats: [
						{
							id: 'hd',
							ext: 'mp4',
							width: 720,
							height: 1280,
							hasVideo: true,
							hasAudio: true,
							urls: ['https://v26-web.douyinvod.com/test/video.mp4'],
						},
					],
				},
			};
		},
	});
	assert.equal(extractedTarget.id, '7123456789012345678');
	assert.equal(info.engine, 'browser');
	assert.equal(info.platform, 'douyin');
	assert.equal(info.id, '7123456789012345678');
	assert.equal(info.title, '抖音测试视频');
	assert.equal(info.formats.length, 1);
});

test('formatters produce concise human-readable summaries and actionable hints', () => {
	const got = formatGetResult({
		platform: 'youtube',
		id: 'jNQXAC9IVRw',
		title: 'Me at the zoo',
		filepath: '/tmp/zoo.mp4',
		bytes: 1_500_000,
		cookieFallback: 'anonymous',
		validation: {
			width: 480,
			height: 360,
			durationSeconds: 19,
			videoCodec: 'h264',
			audioCodec: 'aac',
		},
	});
	assert.match(got, /YouTube/);
	assert.match(got, /480×360/);
	assert.match(got, /匿名方式/);

	const info = formatInfoResult({
		platform: 'bilibili',
		id: 'BV1xx',
		title: 'Test Bili',
		durationSeconds: 125,
		engine: 'yt-dlp',
		formats: [
			{height: 1080, hasVideo: true, hasAudio: true},
			{height: 720, hasVideo: true, hasAudio: true},
		],
	});
	assert.match(info, /1080p, 720p/);
	assert.match(info, /2:05/);

	const accountsText = formatAccountsReport({
		rows: [{site: 'bilibili', label: 'B站', url: 'https://www.bilibili.com/', status: 'logged_in'}],
		cookieSource: {mode: 'browser', browser: 'ego', label: 'Ego Lite', fromEnv: false},
		detectedBrowsers: [{id: 'ego', label: 'Ego Lite', defaultProfile: 'Profile 2'}],
	});
	assert.match(accountsText, /Ego Lite/);
	assert.match(accountsText, /fetchy auth import all --from ego/);

	const importText = formatImportResult({
		browser: 'ego',
		browserLabel: 'Ego Lite',
		results: [
			{site: 'bilibili', label: 'B站', imported: true, count: 8},
			{site: 'x', label: 'X', imported: false},
		],
	});
	assert.match(importText, /导入 1 个站点/);

	assert.match(formatLibraryList([]), /还没有/);
	assert.match(errorHint('auth_required', {defaultBrowser: 'ego'}), /fetchy auth import/);
	assert.match(errorHint('keychain_interaction_required'), /始终允许/);
});

test('extractCliUrl preserves valid direct URLs containing CJK paths and query values', () => {
	assert.equal(
		extractCliUrl('https://example.com/视频.mp4?key=abc'),
		'https://example.com/%E8%A7%86%E9%A2%91.mp4?key=abc',
	);
	assert.equal(
		extractCliUrl('https://example.com/video.mp4?title=中文&sig=abc'),
		'https://example.com/video.mp4?title=%E4%B8%AD%E6%96%87&sig=abc',
	);
	assert.equal(
		extractCliUrl('https://v.douyin.com/abcDEF123/复制此链接'),
		'https://v.douyin.com/abcDEF123/',
	);
	assert.equal(
		extractCliUrl('https://v.douyin.com/abcDEF123/?title=中文&sig=abc'),
		'https://v.douyin.com/abcDEF123/?title=%E4%B8%AD%E6%96%87&sig=abc',
	);
	assert.equal(
		extractCliUrl('分享 https://v.douyin.com/abcDEF123/复制此链接 打开抖音'),
		'https://v.douyin.com/abcDEF123/',
	);
});

test('getOne propagates identity_mismatch from extract-media without falling back to capture', async (t) => {
	const {dir} = await cliEnv(t);
	const fakeYtDlp = path.join(dir, 'yt-dlp');
	await writeFile(
		fakeYtDlp,
		'#!/bin/sh\necho "ERROR: [Douyin] 7123456789012345678: Requested format is not available." >&2\nexit 1\n',
		{mode: 0o755},
	);
	await assert.rejects(
		getOne('get', 'https://www.douyin.com/video/7123456789012345678', {
			root: path.join(dir, 'lib'),
			ytDlpPath: fakeYtDlp,
			_withSiteCookies: async (_input, run) => run(undefined),
			_hasSession: async () => true,
			_extractMedia: async () => {
				throw Object.assign(new Error('页面与目标作品不一致'), {code: 'identity_mismatch'});
			},
		}),
		{code: 'identity_mismatch'},
	);
});

test('legacy resolve/download reject conflicting --no-cookies and --cookies-file flags', async (t) => {
	const {env} = await cliEnv(t);
	const res = await runCli(
		[
			'resolve',
			'--no-cookies',
			'--cookies-file',
			'/tmp/nonexistent.txt',
			'https://www.youtube.com/watch?v=jNQXAC9IVRw',
		],
		{env},
	);
	assert.equal(res.code, 1);
	assert.equal(JSON.parse(res.stderr).error.code, 'invalid_arguments');
});

test('extractCliUrl unescapes zsh query delimiters and normalizes scheme-less links', () => {
	assert.equal(
		extractCliUrl('https://www.bilibili.com/video/BV1xx411c7mD/?p=2\\&t=10'),
		'https://www.bilibili.com/video/BV1xx411c7mD/?p=2&t=10',
	);
	assert.equal(
		extractCliUrl(
			'https://www.xiaohongshu.com/explore/66112233445566778899aabb\\?xsec_token=tok_1\\&xsec_source=pc_feed',
		),
		'https://www.xiaohongshu.com/explore/66112233445566778899aabb?xsec_token=tok_1&xsec_source=pc_feed',
	);
	assert.equal(
		extractCliUrl('bilibili.com/video/BV1xx411c7mD'),
		'https://bilibili.com/video/BV1xx411c7mD',
	);
	assert.equal(extractCliUrl('b23.tv/BV1xx411c7mD'), 'https://b23.tv/BV1xx411c7mD');
	assert.equal(extractCliUrl('b23.tv/abcDEF123复制此链接'), 'https://b23.tv/abcDEF123');
	assert.equal(
		extractCliUrl('http://www.xhslink.com/o/test123'),
		'https://www.xhslink.com/o/test123',
	);
	assert.equal(extractCliUrl('http://bili2233.cn/abc123'), 'https://bili2233.cn/abc123');
});

test('getOne does not mask MSE platform errors or --max-height no_formats with desktop session/post fallbacks', async (t) => {
	const {dir} = await cliEnv(t);
	const fakeYtDlp = path.join(dir, 'yt-dlp');

	// 1. Signed-in Bilibili livestream/unavailable error must NOT invoke downloadWithSession or captureWithSession
	await writeFile(
		fakeYtDlp,
		'#!/bin/sh\necho "ERROR: [BiliBili] BV1xx411c7mD: 当前版本不下载直播" >&2\nexit 1\n',
		{mode: 0o755},
	);
	await assert.rejects(
		getOne('get', 'https://www.bilibili.com/video/BV1xx411c7mD', {
			root: path.join(dir, 'lib1'),
			engine: 'yt-dlp',
			ytDlpPath: fakeYtDlp,
			_withSiteCookies: async (_input, run) => run(undefined),
			_hasSession: async () => true,
		}),
		(err) =>
			err.code === 'unavailable' &&
			!err.message.includes('同源 MP4') &&
			!err.message.includes('未找到可归档的正文'),
	);

	// 2. --max-height no_formats on a post-capable site (X) must rethrow no_formats instead of archiving tweet text
	await writeFile(
		fakeYtDlp,
		'#!/bin/sh\necho "ERROR: [twitter] 1234567890: Requested format is not available." >&2\nexit 1\n',
		{mode: 0o755},
	);
	await assert.rejects(
		getOne('get', 'https://x.com/example/status/1234567890', {
			root: path.join(dir, 'lib2'),
			ytDlpPath: fakeYtDlp,
			maxHeight: 144,
			_withSiteCookies: async (_input, run) => run(undefined),
			_hasSession: async () => true,
		}),
		{code: 'no_formats', message: '没有符合要求的视频格式。'},
	);
});

test('CLI handles leading flags (--json list/auth, -o download), supports --help/-h on all subcommands, and prints concise unknown-command errors', async (t) => {
	const {env} = await cliEnv(t);

	const jsonList = await runCli(['--json', 'list'], {env});
	assert.equal(jsonList.code, 0, jsonList.stderr);
	assert.deepEqual(JSON.parse(jsonList.stdout), []);

	const jsonAuth = await runCli(['--json', 'auth'], {env});
	assert.equal(jsonAuth.code, 0, jsonAuth.stderr);
	assert.ok(Array.isArray(JSON.parse(jsonAuth.stdout).accounts));

	// `-o download` consumes `download` as output directory rather than routing to legacy()
	const outDownload = await runCli(
		['-o', 'download', '--no-cookies', 'http://user:pw@example.com/video'],
		{env},
	);
	assert.equal(outDownload.code, 1);
	assert.equal(JSON.parse(outDownload.stderr).error.code, 'invalid_url');

	// Concise unknown-subcommand error instead of 30-line HELP wall
	const unknown = await runCli(['unknownsubcmd'], {env});
	assert.equal(unknown.code, 1);
	const unknownErr = JSON.parse(unknown.stderr).error;
	assert.equal(unknownErr.code, 'invalid_arguments');
	assert.ok(!unknownErr.message.includes('\n'));
	assert.match(unknownErr.message, /unknownsubcmd/);

	// Every subcommand supports --help and -h cleanly
	const subcommands = [
		'get',
		'info',
		'batch',
		'auth',
		'accounts',
		'login',
		'logout',
		'browse',
		'doctor',
		'list',
		'search',
		'retry',
		'folders',
		'sync',
		'library',
	];
	for (const sub of subcommands) {
		for (const flag of ['--help', '-h']) {
			const helpRes = await runCli([sub, flag], {env});
			assert.equal(helpRes.code, 0, `${sub} ${flag} failed: ${helpRes.stderr}`);
			assert.match(helpRes.stdout, /用法:/);
		}
	}
});

test('library import --select filters cleanly and retry forwards -b/--from-browser', async (t) => {
	const {dir, env} = await cliEnv(t);
	const manifestPath = path.join(dir, 'manifest.json');
	await writeFile(
		manifestPath,
		JSON.stringify({
			version: 1,
			items: [
				{
					platform: 'x',
					id: '101',
					sourceUrl: 'https://x.com/u/status/101',
					title: 'First Post',
					body: 'Body 101',
					bodyComplete: true,
					attachments: [],
				},
				{
					platform: 'x',
					id: '202',
					sourceUrl: 'https://x.com/u/status/202',
					title: 'Second Post',
					body: 'Body 202',
					bodyComplete: true,
					attachments: [],
				},
			],
		}),
	);

	const imp = await runCli(['library', 'import', manifestPath, '--select', 'x:202', '--json'], {
		env,
	});
	assert.equal(imp.code, 0, imp.stderr);
	const task = JSON.parse(imp.stdout);
	assert.equal(task.status, 'completed');
	assert.equal(task.items.length, 1);
	assert.equal(task.items[0].key, 'x:202');

	// Verify `fetchy retry -b invalidbrowser` validates `-b`, and `fetchy retry -b ego --json` forwards cleanly
	const badRetry = await runCli(['retry', '-b', 'notabrowser'], {env});
	assert.equal(badRetry.code, 1);
	assert.equal(JSON.parse(badRetry.stderr).error.code, 'invalid_options');

	const noTaskRetry = await runCli(['retry', '-b', 'ego', '--json'], {env});
	assert.equal(noTaskRetry.code, 1);
	assert.equal(JSON.parse(noTaskRetry.stderr).error.code, 'not_found');
});

test('format.mjs renders byte/percent progress, auth/saving stages, portrait resolution, safe error codes, and -b Douyin/Xiaohongshu hints', async (t) => {
	const {env} = await cliEnv(t);
	const chunks = [];
	const mockStream = {
		isTTY: true,
		write(str) {
			chunks.push(str);
		},
	};
	const progress = createProgress({json: false, stream: mockStream});
	progress.update({stage: 'auth', label: 'B站', sourceLabel: 'Ego Lite'});
	progress.update({stage: 'downloading'});
	progress.update({downloadedBytes: 5 * 1024 * 1024, totalBytes: 20 * 1024 * 1024});
	progress.update({stage: 'saving'});
	progress.clear();
	const joined = chunks.join('\n');
	assert.match(joined, /Ego Lite.*B站/);
	assert.match(joined, /25% \(5\.0 MB \/ 20\.0 MB\)/);
	assert.match(joined, /正在写入资料库/);

	// Portrait 1080x1920 -> 1080p instead of 1920p, plus HLS audio detection
	const portraitInfo = formatInfoResult({
		platform: 'douyin',
		id: '7123',
		title: '竖屏作品',
		durationSeconds: 30,
		formats: [
			{width: 1080, height: 1920, hasVideo: true, protocol: 'm3u8_native'},
			{width: 720, height: 1280, hasVideo: true, hasAudio: true},
		],
	});
	assert.match(portraitInfo, /1080p, 720p/);
	assert.doesNotMatch(portraitInfo, /1920p/);
	assert.match(portraitInfo, /竖屏/);
	assert.match(portraitInfo, /含音轨/);

	// Accurate non-circular errorHint when -b is used on Douyin / Xiaohongshu
	const dyHint = errorHint('session_required', {fromBrowser: 'ego', platform: 'douyin'});
	assert.match(dyHint, /fetchy auth import douyin --from ego/);
	assert.doesNotMatch(dyHint, /或单次加 -b/);
	const xhsHint = errorHint('auth_required', {
		fromBrowser: 'chrome',
		input: 'https://www.xiaohongshu.com/explore/66112233445566778899aabb',
	});
	assert.match(xhsHint, /fetchy auth import xiaohongshu --from chrome/);

	// ENOENT must not leak raw filesystem paths, and internal TypeError must not masquerade as invalid_arguments
	const missingInput = await runCli(['get', '-i', '/nonexistent/secret-folder/urls.txt'], {env});
	assert.equal(missingInput.code, 1);
	const fileErr = JSON.parse(missingInput.stderr).error;
	assert.equal(fileErr.code, 'file_not_found');
	assert.doesNotMatch(fileErr.message, /secret-folder|ENOENT/);

	const capturedErrors = [];
	const origConsoleError = console.error;
	console.error = (msg) => capturedErrors.push(msg);
	try {
		printError(new TypeError('cannot read properties of undefined'), {json: true});
	} finally {
		console.error = origConsoleError;
	}
	const internalParsed = JSON.parse(capturedErrors[0]).error;
	assert.equal(internalParsed.code, 'internal_error');
	assert.doesNotMatch(internalParsed.message, /--help/);
});

test('doctor checks bundled/app-managed runtime bins, detects stale runtime.json nodePath and stale running daemon, and omits npm hints outside checkout', async (t) => {
	const baseDir = await realpath(await mkdtemp(path.join(tmpdir(), 'fy-doc-')));
	t.after(() => rm(baseDir, {recursive: true, force: true}));

	// Isolated installed copy without `.venv` so yt-dlp is genuinely missing on `/usr/bin:/bin`
	const installedRoot = path.join(baseDir, 'installed');
	for (const rel of [
		'scripts/doctor.mjs',
		'src/dependencies.mjs',
		'src/process.mjs',
		'native/install-paths.mjs',
	]) {
		const dst = path.join(installedRoot, rel);
		await mkdir(path.dirname(dst), {recursive: true});
		await copyFile(path.join(REPO_ROOT, rel), dst);
	}
	await writeFile(
		path.join(installedRoot, 'package.json'),
		JSON.stringify({type: 'module', version: '0.4.0'}),
	);

	const dataDir = path.join(baseDir, 'data');
	const outsideCwd = path.join(baseDir, 'outside');
	const fakeApp = path.join(baseDir, 'Fetchy.app');
	const appMacOS = path.join(fakeApp, 'Contents', 'MacOS');
	const bundledBin = path.join(fakeApp, 'Contents', 'Resources', 'bin');
	const managedBin = path.join(dataDir, 'runtime', 'bin');
	await mkdir(outsideCwd, {recursive: true});
	await mkdir(appMacOS, {recursive: true});
	await mkdir(bundledBin, {recursive: true});
	await mkdir(managedBin, {recursive: true});

	await writeFile(path.join(appMacOS, 'Fetchy'), '#!/bin/sh\nexit 0\n', {mode: 0o755});
	// Put ffmpeg in bundled runtime and ffprobe in app-managed runtime, while leaving yt-dlp missing!
	await writeFile(
		path.join(bundledBin, 'ffmpeg'),
		'#!/bin/sh\necho "ffmpeg version 7.1-bundled"\n',
		{mode: 0o755},
	);
	await writeFile(
		path.join(managedBin, 'ffprobe'),
		'#!/bin/sh\necho "ffprobe version 7.1-managed"\n',
		{mode: 0o755},
	);

	// Write a stale runtime.json pointing to a missing nodePath
	await writeFile(
		path.join(dataDir, 'runtime.json'),
		JSON.stringify({nodePath: path.join(baseDir, 'deleted-cellar', 'bin', 'node')}),
	);

	// Start a mock daemon socket reporting an outdated version v0.0.1
	const controller = Object.assign(new EventEmitter(), {
		snapshot: () => ({}),
		request: async (method) => {
			if (method === 'status') {
				return {version: '0.0.1', pid: process.pid, activeTasks: 0};
			}
			throw new Error('unexpected');
		},
	});
	const server = await startServer(controller, path.join(dataDir, 'bridge.sock'));
	t.after(() => server.close());

	const emptyBin = path.join(baseDir, 'empty-bin');
	await mkdir(emptyBin, {recursive: true});
	const isolatedEnv = {
		...process.env,
		PATH: emptyBin,
		FETCHY_DATA_DIR: dataDir,
		FETCHY_DESKTOP_APP: fakeApp,
	};

	const res = await runCli(['--json'], {
		script: path.join(installedRoot, 'scripts', 'doctor.mjs'),
		cwd: outsideCwd,
		env: isolatedEnv,
	});
	// Required yt-dlp is missing so exit code is 1
	assert.equal(res.code, 1);
	const report = JSON.parse(res.stdout);
	const byName = new Map(report.checks.map((c) => [c.name, c]));

	// Bundled ffmpeg and app-managed ffprobe were discovered even with minimal PATH!
	if (process.platform === 'darwin') {
		assert.equal(byName.get('FFmpeg')?.ok, true);
		assert.match(byName.get('FFmpeg')?.detail ?? '', /bundled/);
	}
	assert.equal(byName.get('ffprobe')?.ok, true);
	assert.match(byName.get('ffprobe')?.detail ?? '', /app runtime/);

	// Outside checkout, missing yt-dlp hint must NOT tell user to run `npm run deps:install`
	assert.equal(byName.get('yt-dlp')?.ok, false);
	assert.doesNotMatch(byName.get('yt-dlp')?.hint ?? '', /npm run deps:install/);

	// Stale runtime.json nodePath and stale running daemon version are both detected
	const runtimeCheck = byName.get('Runtime');
	assert.equal(runtimeCheck?.ok, false);
	assert.match(runtimeCheck?.error ?? '', /stale runtime\.json nodePath/);
	assert.match(runtimeCheck?.error ?? '', /stale running daemon v0\.0\.1/);
	await chmod(path.join(appMacOS, 'Fetchy'), 0o755);
});

test('CLI get --subtitles / --subtitle-langs parsing, help text, and archive + outputDir pipeline', async (t) => {
	assert.match(GET_HELP.get, /--subtitles/);
	assert.match(GET_HELP.get, /--subtitle-langs/);
	assert.match(GET_HELP.batch, /--subtitles/);

	const {dir, env} = await cliEnv(t);

	// Leading --subtitles --subtitle-langs <value> routes cleanly to get command instead of treating lang as subcommand
	const badUrlRes = await runCli(
		['--subtitles', '--subtitle-langs', 'en', '--no-cookies', 'http://user:pw@example.com/v'],
		{env},
	);
	assert.equal(badUrlRes.code, 1);
	assert.equal(JSON.parse(badUrlRes.stderr).error.code, 'invalid_url');

	const emptyLangsRes = await runCli(
		['get', '--subtitles', '--subtitle-langs', '  ', 'https://www.youtube.com/watch?v=jNQXAC9IVRw'],
		{env},
	);
	assert.equal(emptyLangsRes.code, 1);
	assert.equal(JSON.parse(emptyLangsRes.stderr).error.code, 'invalid_arguments');

	// Verify collections sync youtube --playlist routes via bin/fetchy.mjs without misparsing --playlist value
	const missingPlaylist = await runCli(['collections', 'sync', 'youtube', '--json'], {env});
	assert.equal(missingPlaylist.code, 1);
	assert.equal(JSON.parse(missingPlaylist.stderr).error.code, 'invalid_arguments');

	const invalidPlaylist = await runCli(
		[
			'collections',
			'sync',
			'youtube',
			'--playlist',
			'https://www.youtube.com/watch?v=jNQXAC9IVRw',
			'--json',
		],
		{env},
	);
	assert.equal(invalidPlaylist.code, 1);
	assert.equal(JSON.parse(invalidPlaylist.stderr).error.code, 'invalid_url');

	// End-to-end getOne with mocked yt-dlp + ffprobe producing MP4 + .vtt + .srt
	const fakeMp4 = path.join(dir, 'sample.mp4');
	// Minimal ftyp header so content.mjs header check passes
	await writeFile(
		fakeMp4,
		Buffer.from([
			0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d, 0x00, 0x00, 0x02,
			0x00,
		]),
	);
	const fakeYtDlp = path.join(dir, 'yt-dlp.mjs');
	const fakeFfprobe = path.join(dir, 'ffprobe.mjs');
	const traceFile = path.join(dir, 'trace.jsonl');
	const videoInfo = {
		id: 'jNQXAC9IVRw',
		extractor_key: 'Youtube',
		title: 'Me at the zoo',
		duration: 19,
		vcodec: 'h264',
		acodec: 'aac',
		formats: [
			{
				format_id: '18',
				ext: 'mp4',
				vcodec: 'h264',
				acodec: 'aac',
				width: 480,
				height: 360,
				url: 'https://cdn.test/zoo.mp4',
			},
		],
		requested_formats: [{vcodec: 'h264', acodec: 'aac'}],
	};
	await writeFile(
		fakeYtDlp,
		[
			'#!/usr/bin/env node',
			"import {appendFile, copyFile, writeFile} from 'node:fs/promises';",
			'const args = process.argv.slice(2);',
			`await appendFile(${JSON.stringify(traceFile)}, JSON.stringify(args) + '\\n');`,
			`if (args.includes('--dump-single-json')) { console.log(${JSON.stringify(JSON.stringify(videoInfo))}); process.exit(0); }`,
			'const outTpl = args[args.indexOf("--output") + 1].replaceAll("%%", "%");',
			'const mediaPath = outTpl.replace("%(ext)s", "mp4");',
			`await copyFile(${JSON.stringify(fakeMp4)}, mediaPath);`,
			'if (args.includes("--write-subs")) {',
			'  await writeFile(outTpl.replace("%(ext)s", "en.vtt"), "WEBVTT\\n\\n00:00:00.000 --> 00:00:02.000\\nAll right, here we are\\n");',
			'  await writeFile(outTpl.replace("%(ext)s", "zh-Hans.srt"), "1\\n00:00:00,000 --> 00:00:02,000\\n好吧，我们到了\\n");',
			'}',
			'const receipt = args[args.indexOf("--print-to-file") + 2].replaceAll("%%", "%");',
			'await writeFile(receipt, JSON.stringify({filepath: mediaPath, id: "jNQXAC9IVRw", extractor_key: "Youtube"}) + "\\n");',
		].join('\n'),
		{mode: 0o755},
	);
	await writeFile(
		fakeFfprobe,
		`#!/usr/bin/env node\nconsole.log(${JSON.stringify(
			JSON.stringify({
				streams: [
					{
						codec_type: 'video',
						codec_name: 'h264',
						pix_fmt: 'yuv420p',
						width: 480,
						height: 360,
						disposition: {attached_pic: 0},
					},
					{codec_type: 'audio', codec_name: 'aac', channels: 2},
				],
				format: {duration: '19.000', format_name: 'mov,mp4,m4a,3gp,3g2,mj2'},
			}),
		)});\n`,
		{mode: 0o755},
	);

	const outDir = path.join(dir, 'saved');
	const saved = await getOne('get', 'https://www.youtube.com/watch?v=jNQXAC9IVRw', {
		root: path.join(dir, 'library'),
		outputDir: outDir,
		subtitles: true,
		subtitleLangs: 'zh-Hans,en',
		ytDlpPath: fakeYtDlp,
		ffprobePath: fakeFfprobe,
		_withSiteCookies: async (_input, run) => run(undefined),
		_hasSession: async () => false,
	});
	assert.equal(path.basename(saved.filepath), 'Me at the zoo.mp4');
	assert.deepEqual(
		saved.subtitles.map((p) => path.basename(p)),
		['Me at the zoo.en.vtt', 'Me at the zoo.zh-Hans.srt'],
	);
	assert.match(await readFile(saved.subtitles[0], 'utf8'), /here we are/);
	assert.match(await readFile(saved.subtitles[1], 'utf8'), /我们到了/);
	const humanText = formatGetResult(saved, {usedOutputDir: true});
	assert.match(humanText, /字幕:/);
});
