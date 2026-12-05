import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp, readFile, rm, writeFile} from 'node:fs/promises';
import path from 'node:path';
import {tmpdir} from 'node:os';
import {fileURLToPath} from 'node:url';
import {runProcess} from '../src/process.mjs';
import {extractCliUrl, getOne} from '../bin/get.mjs';
import {
	errorHint,
	formatAccountsReport,
	formatGetResult,
	formatImportResult,
	formatInfoResult,
	formatLibraryList,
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

test('CLI --version reports package version and doctor --json returns structured checks', async (t) => {
	const {env} = await cliEnv(t);
	const pkg = JSON.parse(await readFile(path.join(REPO_ROOT, 'package.json'), 'utf8'));
	const ver = await runProcess(process.execPath, [CLI, '--version'], {env});
	assert.equal(ver.code, 0);
	assert.equal(ver.stdout.trim(), `fetchy ${pkg.version}`);

	const doc = await runProcess(process.execPath, [CLI, 'doctor', '--json'], {env});
	const parsed = JSON.parse(doc.stdout);
	assert.equal(typeof parsed.ok, 'boolean');
	assert.ok(Array.isArray(parsed.checks));
	assert.ok(parsed.checks.some((c) => c.name === 'yt-dlp'));
	assert.ok(parsed.checks.some((c) => c.name === 'Browsers'));
});

test('CLI auth use / status and accounts preserve JSON contracts', async (t) => {
	const {env} = await cliEnv(t);
	const setRes = await runProcess(process.execPath, [CLI, 'auth', 'use', 'ego:Profile 2'], {env});
	assert.equal(setRes.code, 0);
	const setBody = JSON.parse(setRes.stdout);
	assert.equal(setBody.mode, 'browser');
	assert.equal(setBody.browser, 'ego:Profile 2');

	const statusRes = await runProcess(process.execPath, [CLI, 'auth', 'status'], {env});
	assert.equal(statusRes.code, 0);
	const statusBody = JSON.parse(statusRes.stdout);
	assert.equal(statusBody.cookieSource.browser, 'ego:Profile 2');
	assert.ok(Array.isArray(statusBody.accounts));

	// Desktop app expects `fetchy accounts` to output a bare JSON array when piped
	const accountsRes = await runProcess(process.execPath, [CLI, 'accounts'], {env});
	assert.equal(accountsRes.code, 0);
	const accountsBody = JSON.parse(accountsRes.stdout);
	assert.ok(Array.isArray(accountsBody));
	assert.ok(accountsBody.some((row) => row.site === 'bilibili'));

	const resetRes = await runProcess(process.execPath, [CLI, 'auth', 'use', 'desktop'], {env});
	assert.equal(resetRes.code, 0);
	assert.equal(JSON.parse(resetRes.stdout).mode, 'desktop');
});

test('CLI routes flags before URL to get command instead of legacy resolve/download', async (t) => {
	const {env} = await cliEnv(t);
	const res = await runProcess(
		process.execPath,
		[CLI, '-o', '/tmp/ignored', '--no-cookies', 'http://user:pw@example.com/v'],
		{env},
	);
	assert.equal(res.code, 1);
	const err = JSON.parse(res.stderr);
	assert.equal(err.error.code, 'invalid_url');

	const conflict = await runProcess(
		process.execPath,
		[CLI, '-b', 'ego', '--no-cookies', 'https://www.youtube.com/watch?v=jNQXAC9IVRw'],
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
	const res = await runProcess(
		process.execPath,
		[
			CLI,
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
