import test from 'node:test';
import assert from 'node:assert/strict';
import {access, chmod, mkdir, mkdtemp, readFile, rm, writeFile} from 'node:fs/promises';
import path from 'node:path';
import {tmpdir} from 'node:os';

const dir = await mkdtemp(path.join(tmpdir(), 'fy-accounts-'));
process.env.FETCHY_DATA_DIR = dir;
const accounts = await import('../bin/accounts.mjs');
test.after(() => rm(dir, {recursive: true, force: true}));

const later = Date.now() / 1000 + 3600;
const session = (value) => [
	{name: 'SESSDATA', value, domain: '.bilibili.com', path: '/', secure: true, expires: later},
	{name: 'buvid3', value: 'device', domain: '.bilibili.com', path: '/', secure: false},
];

test('a site is signed in only while its session cookie is present and accepted', async () => {
	const bilibili = await accounts.findAccount('bilibili');
	let jar = [];
	const readCookies = async () => jar;
	assert.equal((await accounts.accountStatus(bilibili, {readCookies})).status, 'logged_out');
	jar = [session('one')[1]];
	assert.equal((await accounts.accountStatus(bilibili, {readCookies})).status, 'logged_out');
	jar = session('one');
	assert.equal((await accounts.accountStatus(bilibili, {readCookies})).status, 'logged_in');
	await accounts.markExpired(bilibili, {readCookies});
	assert.equal((await accounts.accountStatus(bilibili, {readCookies})).status, 'expired');
	jar = session('two');
	assert.equal((await accounts.accountStatus(bilibili, {readCookies})).status, 'logged_in');
	jar = [];
	assert.equal((await accounts.accountStatus(bilibili, {readCookies})).status, 'expired');
	await accounts.forgetAccount(bilibili);
	assert.equal((await accounts.accountStatus(bilibili, {readCookies})).status, 'logged_out');
});

test('a site is found by name, label or any of its links', async () => {
	const byName = await accounts.findAccount('bilibili');
	assert.equal((await accounts.findAccount('B站')).profile, byName.profile);
	assert.equal(
		(await accounts.findAccount('https://m.bilibili.com/video/BV1xx411c7mD')).profile,
		byName.profile,
	);
	assert.notEqual((await accounts.findAccount('youtube')).profile, byName.profile);
	await assert.rejects(accounts.findAccount('not a site'), {code: 'invalid_url'});
});

test('regional Xiaohongshu logins share a store and keep their own credentials and expiry', async () => {
	const home = await accounts.findAccount('小红书');
	const regionalUrl = 'https://www.rednote.com/explore/example';
	const regional = await accounts.findAccount(regionalUrl);
	assert.equal(regional.profile, home.profile);
	assert.equal(regional.site, home.site);
	assert.equal(regional.url, 'https://www.rednote.com/');
	const domestic = {name: 'web_session', value: 'domestic', domain: '.xiaohongshu.com', path: '/'};
	const international = {...domestic, domain: '.rednote.com', value: 'international'};
	const device = {...international, name: 'device'};
	let jar = [domestic, device];
	const readCookies = async () => jar;
	const header = () => accounts.siteCookieHeader(regionalUrl, {readCookies});
	assert.equal(await header(), '');
	assert.equal(
		await accounts.withSiteCookies(regionalUrl, (file) => file, {readCookies}),
		undefined,
	);

	jar = [domestic, international, {...device, domain: 'rednote.com'}];
	assert.equal(await header(), 'web_session=international');
	assert.equal(await accounts.siteCookieHeader(home.url, {readCookies}), 'web_session=domestic');
	await assert.rejects(
		accounts.withSiteCookies(
			regionalUrl,
			async (file) => {
				const lines = (await readFile(file, 'utf8')).trim().split('\n');
				assert.equal(lines.length, 2);
				assert.match(lines[1], /^\.rednote\.com\tTRUE\t.*\tweb_session\tinternational$/);
				throw Object.assign(new Error(), {code: 'auth_required'});
			},
			{readCookies},
		),
		{code: 'login_expired'},
	);
	assert.equal((await accounts.accountStatus(home, {readCookies})).status, 'logged_in');
	jar = [international];
	assert.equal((await accounts.accountStatus(home, {readCookies})).status, 'expired');
	jar = [{...international, value: 'fresh'}];
	assert.equal((await accounts.accountStatus(home, {readCookies})).status, 'logged_in');
	await accounts.forgetAccount(home);
	jar = [device];
	assert.equal((await accounts.accountStatus(home, {readCookies})).status, 'logged_out');
});

test(
	'the downloader does not borrow a guest cookie from an older macOS helper',
	{skip: process.platform !== 'darwin'},
	async (t) => {
		const previous = process.env.FETCHY_DESKTOP_APP;
		const bundle = path.join(dir, 'old-helper.app');
		const executable = path.join(bundle, 'Contents/MacOS/Fetchy');
		await mkdir(path.dirname(executable), {recursive: true});
		const payload = {
			ok: true,
			cookies: [{name: 'web_session', value: 'guest-fixture', domain: '.rednote.com', path: '/'}],
		};
		await writeFile(
			executable,
			['#!/bin/sh', "cat <<'JSON'", JSON.stringify(payload), 'JSON', ''].join('\n'),
		);
		await chmod(executable, 0o700);
		process.env.FETCHY_DESKTOP_APP = bundle;
		t.after(() => {
			if (previous === undefined) delete process.env.FETCHY_DESKTOP_APP;
			else process.env.FETCHY_DESKTOP_APP = previous;
		});
		const url = 'https://www.rednote.com/explore/example';
		assert.equal(await accounts.siteCookieHeader(url), '');
		await accounts.withSiteCookies(url, (file) => assert.equal(file, undefined));
	},
);

test('a custom Rednote row from an earlier install resolves to the built-in account', async () => {
	const file = path.join(dir, 'accounts.json');

	const old = {
		site: 'www.rednote.com',
		label: 'www.rednote.com',
		url: 'https://www.rednote.com/',
		session: [],
	};
	const home = await accounts.findAccount('xiaohongshu');
	await writeFile(
		file,
		JSON.stringify({custom: [old], seen: {[home.profile]: {loggedIn: 'legacy-guest'}}}),
	);
	const byName = await accounts.findAccount(old.label);
	assert.equal(byName.site, 'xiaohongshu');
	assert.deepEqual(byName.session, ['web_session']);
	const rows = await accounts.listAccounts({readCookies: async () => []});
	assert.equal(rows.filter((row) => row.site === 'xiaohongshu').length, 1);
	assert.equal(rows.find((row) => row.site === 'xiaohongshu').status, 'logged_out');
	assert.equal(
		rows.some((row) => row.site === old.site),
		false,
	);
});

test('custom sites are listed after the built-in ones', async () => {
	await accounts.addAccount('https://forum.example.org/thread/1');
	const list = await accounts.listAccounts({readCookies: async () => []});
	assert.equal(list.at(-1).site, 'forum.example.org');
	assert.equal(list.at(-1).verified, false);
	assert.ok(list.some((row) => row.site === 'xiaohongshu' && row.verified));
});

test('a request carries only cookies for its own host and path', () => {
	const header = accounts.cookieHeader(
		[
			{name: 'a', value: '1', domain: '.bilibili.com', path: '/'},
			{name: 'b', value: '2', domain: 'api.bilibili.com', path: '/'},
			{name: 'c', value: '3', domain: '.bilibili.com', path: '/private'},
			{name: 'd', value: '4', domain: '.evil-bilibili.com', path: '/'},
		],
		'https://www.bilibili.com/video/x',
	);
	assert.equal(header, 'a=1');
});

test('the downloader gets a cookies file only while it runs and only when signed in', async () => {
	let seen;
	await accounts.withSiteCookies(
		'https://www.bilibili.com/video/BV1',
		async (file) => {
			seen = file;
		},
		{readCookies: async () => []},
	);
	assert.equal(seen, undefined);
	await accounts.withSiteCookies(
		'https://www.bilibili.com/video/BV1',
		async (file) => {
			seen = file;
			const text = await readFile(file, 'utf8');
			assert.match(
				text,
				/^# Netscape HTTP Cookie File\n\.bilibili\.com\tTRUE\t\/\tTRUE\t\d+\tSESSDATA\tthree\n/,
			);
		},
		{readCookies: async () => session('three')},
	);
	await assert.rejects(access(seen));
	await assert.rejects(
		accounts.withSiteCookies(
			'https://www.bilibili.com/video/BV1',
			async () => {
				throw Object.assign(new Error(), {code: 'auth_required'});
			},
			{readCookies: async () => session('three')},
		),
		{code: 'login_expired'},
	);
	const bilibili = await accounts.findAccount('bilibili');
	const status = await accounts.accountStatus(bilibili, {
		readCookies: async () => session('three'),
	});
	assert.equal(status.status, 'expired');
});

test('every Zhihu host shares the one Zhihu sign-in', async () => {
	const zhihu = await accounts.findAccount('zhihu');
	for (const link of ['https://zhuanlan.zhihu.com/p/1', 'https://zhihu.com/question/1/answer/2'])
		assert.equal((await accounts.findAccount(link)).profile, zhihu.profile);
	assert.deepEqual(zhihu.hosts.sort(), ['www.zhihu.com', 'zhihu.com', 'zhuanlan.zhihu.com'].sort());
});

test('paid content and a missing browser session do not mark a sign-in expired', async () => {
	const bilibili = await accounts.findAccount('bilibili');
	await accounts.forgetAccount(bilibili);
	const readCookies = async () => session('four');
	for (const code of ['premium_required', 'session_required'])
		await assert.rejects(
			accounts.withSiteCookies(
				'https://www.bilibili.com/video/BV1',
				async () => {
					throw Object.assign(new Error(), {code});
				},
				{readCookies},
			),
			{code},
		);
	assert.equal((await accounts.accountStatus(bilibili, {readCookies})).status, 'logged_in');
});

test('listing every site records each sign-in once, without losing concurrent updates', async () => {
	const list = await accounts.listAccounts({
		readCookies: async (account) => [
			{name: account.session[0] ?? 'any', value: account.site, domain: account.hosts[0], path: '/'},
		],
	});
	assert.ok(list.filter((row) => row.verified).every((row) => row.status === 'logged_in'));
	const after = await accounts.listAccounts({readCookies: async () => []});
	assert.ok(after.filter((row) => row.verified).every((row) => row.status === 'expired'));
});

test('importBrowserCookies validates browser, filters to site hosts, clears expired state, and syncs status', async () => {
	await assert.rejects(() => accounts.importBrowserCookies('x', 'netscape'), {
		code: 'invalid_options',
	});

	await assert.rejects(
		() =>
			accounts.importBrowserCookies('x', 'chrome', {
				extractCookies: async () => [],
				writeCookies: async () => {},
			}),
		{code: 'auth_required'},
	);

	// Guest-only cookies without session cookie are rejected for verified sites
	await assert.rejects(
		() =>
			accounts.importBrowserCookies('x', 'chrome', {
				extractCookies: async () => [
					{name: 'guest_id', value: 'v1', domain: '.x.com', path: '/', secure: true},
				],
				writeCookies: async () => {},
			}),
		{code: 'auth_required'},
	);

	// Mark X expired first, then import valid Chrome cookies (with an unrelated domain mixed in)
	const xAccount = await accounts.findAccount('x');
	await accounts.markExpired(xAccount, {
		readCookies: async () => [{name: 'auth_token', value: 'old', domain: '.x.com', path: '/'}],
	});
	const written = [];
	const imported = await accounts.importBrowserCookies('x', 'chrome', {
		extractCookies: async (_browser, hosts) => {
			assert.ok(hosts.includes('x.com'));
			return [
				{name: 'auth_token', value: 'fresh-token', domain: '.x.com', path: '/', secure: true},
				{name: 'SID', value: 'should-not-leak', domain: '.google.com', path: '/', secure: true},
			];
		},
		writeCookies: async (_account, cookies) => {
			written.push(...cookies);
		},
		readCookies: async () => written,
	});
	assert.equal(imported.imported, true);
	assert.equal(imported.site, 'x');
	assert.equal(imported.count, 1);
	assert.equal(imported.status, 'logged_in');
	assert.deepEqual(
		written.map((c) => c.name),
		['auth_token'],
	);
});

test('normalizeBrowserSpec supports ego/arc/chrome profiles and rejects unsafe values', () => {
	assert.deepEqual(accounts.normalizeBrowserSpec('ego'), {
		spec: 'ego',
		browser: 'ego',
		profile: null,
		label: 'Ego Lite',
	});
	assert.deepEqual(accounts.normalizeBrowserSpec('ego-lite:Profile 2'), {
		spec: 'ego:Profile 2',
		browser: 'ego',
		profile: 'Profile 2',
		label: 'Ego Lite (Profile 2)',
	});
	assert.deepEqual(accounts.normalizeBrowserSpec('arc'), {
		spec: 'arc',
		browser: 'arc',
		profile: null,
		label: 'Arc',
	});
	assert.throws(() => accounts.normalizeBrowserSpec('unknownbrowser'), {code: 'invalid_options'});
	assert.throws(() => accounts.normalizeBrowserSpec('chrome:../evil'), {code: 'invalid_options'});
});

test('cookieSource persists default browser preference and respects env override', async () => {
	const initial = await accounts.getCookieSource();
	assert.equal(initial.mode, 'desktop');
	assert.equal(initial.browser, null);

	const setEgo = await accounts.setCookieSource('ego:Profile 2');
	assert.equal(setEgo.mode, 'browser');
	assert.equal(setEgo.browser, 'ego:Profile 2');
	assert.equal((await accounts.getCookieSource()).browser, 'ego:Profile 2');

	process.env.FETCHY_COOKIES_FROM_BROWSER = 'chrome:Default';
	try {
		const fromEnv = await accounts.getCookieSource();
		assert.equal(fromEnv.mode, 'browser');
		assert.equal(fromEnv.browser, 'chrome:Default');
		assert.equal(fromEnv.fromEnv, true);
	} finally {
		delete process.env.FETCHY_COOKIES_FROM_BROWSER;
	}

	const reset = await accounts.setCookieSource('desktop');
	assert.equal(reset.mode, 'desktop');
	assert.equal(reset.browser, null);
});

test('withSiteCookies supports explicit fromBrowser without marking desktop account expired', async () => {
	const bilibili = await accounts.findAccount('bilibili');
	const desktopCookies = [
		{name: 'SESSDATA', value: 'desktop-ok', domain: '.bilibili.com', path: '/'},
	];
	// Establish logged_in desktop state first
	assert.equal(
		(await accounts.accountStatus(bilibili, {readCookies: async () => desktopCookies})).status,
		'logged_in',
	);

	let seenAuth = null;
	const res = await accounts.withSiteCookies(
		'https://www.bilibili.com/video/BV1xx411c7mD',
		async (file) => {
			assert.ok(file);
			const text = await readFile(file, 'utf8');
			assert.match(text, /SESSDATA\tfrom-ego/);
			return 'ok';
		},
		{
			fromBrowser: 'ego',
			extractCookies: async (browser, hosts) => {
				assert.equal(browser, 'ego');
				assert.ok(hosts.includes('bilibili.com'));
				return [{name: 'SESSDATA', value: 'from-ego', domain: '.bilibili.com', path: '/'}];
			},
			onAuthSource: (info) => {
				seenAuth = info;
			},
		},
	);
	assert.equal(res, 'ok');
	assert.equal(seenAuth.source, 'browser');
	assert.equal(seenAuth.sourceLabel, 'Ego Lite');

	// Rejected external browser session returns login_expired but does not expire desktop state
	await assert.rejects(
		accounts.withSiteCookies(
			'https://www.bilibili.com/video/BV1xx411c7mD',
			async () => {
				throw Object.assign(new Error('expired'), {code: 'auth_required'});
			},
			{
				fromBrowser: 'ego',
				extractCookies: async () => [
					{name: 'SESSDATA', value: 'stale-ego', domain: '.bilibili.com', path: '/'},
				],
			},
		),
		{code: 'login_expired'},
	);
	assert.equal(
		(await accounts.accountStatus(bilibili, {readCookies: async () => desktopCookies})).status,
		'logged_in',
	);
});

test('importAllBrowserCookies extracts once and imports only signed-in sites with host isolation', async () => {
	let extractCalls = 0;
	const writtenBySite = new Map();
	const report = await accounts.importBrowserCookies('all', 'ego', {
		extractCookies: async (browser, hosts) => {
			extractCalls++;
			assert.equal(browser, 'ego');
			assert.ok(hosts.includes('bilibili.com'));
			assert.ok(hosts.includes('youtube.com'));
			return [
				{name: 'SESSDATA', value: 'bili-token', domain: '.bilibili.com', path: '/'},
				{name: 'SAPISID', value: 'yt-token', domain: '.youtube.com', path: '/'},
				// Guest-only X cookie should be skipped
				{name: 'guest_id', value: 'guest', domain: '.x.com', path: '/'},
			];
		},
		writeCookies: async (account, cookies) => {
			writtenBySite.set(account.site, cookies);
		},
		readCookies: async (account) => writtenBySite.get(account.site) ?? [],
	});
	assert.equal(extractCalls, 1);
	assert.equal(report.browser, 'ego');
	assert.equal(report.importedCount, 2);
	assert.deepEqual([...writtenBySite.keys()].sort(), ['bilibili', 'youtube']);
	assert.deepEqual(
		writtenBySite.get('bilibili').map((c) => c.name),
		['SESSDATA'],
	);
	assert.deepEqual(
		writtenBySite.get('youtube').map((c) => c.name),
		['SAPISID'],
	);
});

test('configured cookieSource always runs nonInteractive and falls back to desktop on keychain prompt', async () => {
	const bilibili = await accounts.findAccount('bilibili');
	const desktopCookies = [
		{name: 'SESSDATA', value: 'desktop-ok', domain: '.bilibili.com', path: '/'},
	];
	let seenNonInteractive = null;
	const res = await accounts.withSiteCookies(
		'https://www.bilibili.com/video/BV1xx411c7mD',
		async (file) => {
			assert.ok(file);
			const text = await readFile(file, 'utf8');
			assert.match(text, /SESSDATA\tdesktop-ok/);
			return 'desktop-fallback';
		},
		{
			cookieSource: {mode: 'browser', browser: 'ego'},
			readCookies: async () => desktopCookies,
			extractCookies: async (_browser, _hosts, opts) => {
				seenNonInteractive = opts?.nonInteractive;
				throw Object.assign(new Error('keychain locked'), {code: 'keychain_interaction_required'});
			},
		},
	);
	assert.equal(seenNonInteractive, true);
	assert.equal(res, 'desktop-fallback');
	assert.equal(
		(await accounts.accountStatus(bilibili, {readCookies: async () => desktopCookies})).status,
		'logged_in',
	);
});

test('explicit fromBrowser lends fresh non-login cookies (e.g. Douyin guest session)', async () => {
	let seenAuth = null;
	const res = await accounts.withSiteCookies(
		'https://www.douyin.com/video/7123456789012345678',
		async (file) => {
			assert.ok(file);
			const text = await readFile(file, 'utf8');
			assert.match(text, /ttwid\tfresh-guest/);
			return 'guest-ok';
		},
		{
			fromBrowser: 'ego',
			extractCookies: async () => [
				{name: 'ttwid', value: 'fresh-guest', domain: '.douyin.com', path: '/'},
			],
			onAuthSource: (info) => {
				seenAuth = info;
			},
		},
	);
	assert.equal(res, 'guest-ok');
	assert.equal(seenAuth.source, 'browser');
	assert.equal(seenAuth.signedIn, false);

	// When guest cookies hit auth_required, keep auth_required instead of misreporting login_expired
	await assert.rejects(
		accounts.withSiteCookies(
			'https://www.douyin.com/video/7123456789012345678',
			async () => {
				throw Object.assign(new Error('login needed'), {code: 'auth_required'});
			},
			{
				fromBrowser: 'ego',
				extractCookies: async () => [
					{name: 'ttwid', value: 'fresh-guest', domain: '.douyin.com', path: '/'},
				],
			},
		),
		{code: 'auth_required'},
	);
});

test('importAllBrowserCookies requests allProfiles and passes union of site sessionNames', async () => {
	let seenOpts = null;
	await accounts.importBrowserCookies('all', 'chrome', {
		extractCookies: async (_browser, _hosts, opts) => {
			seenOpts = opts;
			return [];
		},
		writeCookies: async () => {},
		readCookies: async () => [],
	});
	assert.equal(seenOpts?.allProfiles, true);
	assert.ok(Array.isArray(seenOpts?.sessionNames));
	assert.ok(seenOpts.sessionNames.includes('SESSDATA'));
	assert.ok(seenOpts.sessionNames.includes('auth_token'));
});

test('xiaohongshu keeps url for profile stability while exposing loginUrl for desktop.login', async (t) => {
	const xhs = await accounts.findAccount('xiaohongshu');
	assert.equal(xhs.url, 'https://www.xiaohongshu.com/');
	assert.equal(xhs.loginUrl, 'https://www.xiaohongshu.com/login');

	const rednote = await accounts.findAccount(
		'https://www.rednote.com/explore/66112233445566778899aabb',
	);
	assert.equal(rednote.profile, xhs.profile);
	assert.equal(rednote.url, 'https://www.rednote.com/');
	assert.equal(rednote.loginUrl, undefined);

	if (process.platform === 'darwin') {
		const prevApp = process.env.FETCHY_DESKTOP_APP;
		const bundle = path.join(dir, 'login-url-test.app');
		const executable = path.join(bundle, 'Contents/MacOS/Fetchy');
		const argsLog = path.join(dir, 'login-args.txt');
		await mkdir(path.dirname(executable), {recursive: true});
		await writeFile(
			executable,
			`#!/bin/sh\nprintf '%s\\n' "$@" > ${JSON.stringify(argsLog)}\necho '{"delivered":true}'\n`,
			{mode: 0o755},
		);
		process.env.FETCHY_DESKTOP_APP = bundle;
		t.after(() => {
			if (prevApp === undefined) delete process.env.FETCHY_DESKTOP_APP;
			else process.env.FETCHY_DESKTOP_APP = prevApp;
		});
		const desktop = await import('../bin/desktop.mjs');
		const res = await desktop.login('xiaohongshu');
		assert.equal(res.opened, true);
		assert.equal(res.site, 'xiaohongshu');
		assert.equal(res.url, 'https://www.xiaohongshu.com/login');
		const loggedArgs = (await readFile(argsLog, 'utf8')).trim().split('\n');
		assert.deepEqual(loggedArgs, ['notify', 'login', 'https://www.xiaohongshu.com/login']);
	}
});

test('resolveScope maps xhslink.com to domestic Xiaohongshu cookies and apex rednote.com to regional hosts', async () => {
	const xhsShort = await accounts.resolveScope('https://xhslink.com/o/test123');
	assert.equal(xhsShort.account.site, 'xiaohongshu');
	assert.match(xhsShort.account.stateKey, /:verified:xiaohongshu\.com$/);
	assert.ok(xhsShort.hosts.includes('www.xiaohongshu.com'));
	assert.ok(!xhsShort.hosts.includes('www.rednote.com'));

	let lentFileText = '';
	await accounts.withSiteCookies(
		'https://xhslink.com/o/test123',
		async (file) => {
			assert.ok(file);
			lentFileText = await readFile(file, 'utf8');
		},
		{
			readCookies: async () => [
				{name: 'web_session', value: 'dom-sess', domain: '.xiaohongshu.com', path: '/'},
				{name: 'web_session', value: 'intl-sess', domain: '.rednote.com', path: '/'},
			],
		},
	);
	assert.match(lentFileText, /dom-sess/);
	assert.doesNotMatch(lentFileText, /intl-sess/);

	const apexRednote = await accounts.resolveScope(
		'https://rednote.com/explore/66112233445566778899aabb',
	);
	assert.match(apexRednote.account.stateKey, /:verified:rednote\.com$/);
	assert.ok(apexRednote.hosts.includes('rednote.com'));
	assert.ok(apexRednote.hosts.includes('www.rednote.com'));

	let rednoteText = '';
	await accounts.withSiteCookies(
		'https://rednote.com/explore/66112233445566778899aabb',
		async (file) => {
			assert.ok(file);
			rednoteText = await readFile(file, 'utf8');
		},
		{
			readCookies: async () => [
				{name: 'web_session', value: 'www-only-rednote', domain: 'www.rednote.com', path: '/'},
			],
		},
	);
	assert.match(rednoteText, /www-only-rednote/);
});

test('cookieHeader filters expired cookies and enforces RFC 6265 path boundary; netscapeCookies drops negative expires', () => {
	const past = Math.floor(Date.now() / 1000) - 60;
	const future = Math.floor(Date.now() / 1000) + 3600;
	const cookies = [
		{name: 'valid_app', value: '1', domain: '.example.com', path: '/app', expires: future},
		{name: 'slash_app', value: '2', domain: '.example.com', path: '/app/', expires: future},
		{name: 'expired_pos', value: '3', domain: '.example.com', path: '/', expires: past},
		{name: 'expired_neg', value: '4', domain: '.example.com', path: '/', expires: -100},
		{name: 'session_root', value: '5', domain: '.example.com', path: '/', expires: 0},
	];
	// `/app` must NOT match `/apple`
	assert.equal(accounts.cookieHeader(cookies, 'https://www.example.com/apple'), 'session_root=5');
	// `/app` matches `/app`, while `/app/` requires trailing slash
	assert.equal(
		accounts.cookieHeader(cookies, 'https://www.example.com/app'),
		'valid_app=1; session_root=5',
	);
	// Both `/app` and `/app/` match `/app/settings`
	assert.equal(
		accounts.cookieHeader(cookies, 'https://www.example.com/app/settings'),
		'valid_app=1; slash_app=2; session_root=5',
	);

	const netscape = accounts.netscapeCookies(cookies);
	assert.match(netscape, /valid_app\t1/);
	assert.match(netscape, /\t0\tsession_root\t5/);
	assert.doesNotMatch(netscape, /expired_pos/);
	assert.doesNotMatch(netscape, /expired_neg/);
});

test('single-site importBrowserCookies requests allProfiles consistently with import all', async () => {
	let seenOpts = null;
	await accounts.importBrowserCookies('bilibili', 'chrome', {
		extractCookies: async (_browser, _hosts, opts) => {
			seenOpts = opts;
			return [{name: 'SESSDATA', value: 'profile2-sess', domain: '.bilibili.com', path: '/'}];
		},
		writeCookies: async () => {},
		readCookies: async () => [
			{name: 'SESSDATA', value: 'profile2-sess', domain: '.bilibili.com', path: '/'},
		],
	});
	assert.equal(seenOpts?.allProfiles, true);
	assert.deepEqual(seenOpts?.sessionNames, ['SESSDATA']);
});

test('withSiteCookies preserves healthy desktop login on single private/restricted video unless session verification fails', async () => {
	const bilibili = await accounts.findAccount('bilibili');
	await accounts.forgetAccount(bilibili);
	const validJar = session('healthy-sess');
	const readCookies = async () => validJar;

	assert.equal((await accounts.accountStatus(bilibili, {readCookies})).status, 'logged_in');

	// 1. Session verification confirms user is still logged in -> keep auth_required, do NOT mark expired
	await assert.rejects(
		accounts.withSiteCookies(
			'https://www.bilibili.com/video/BV1private',
			async () => {
				throw Object.assign(new Error('该内容需要有效的登录或访问权限。'), {
					code: 'auth_required',
				});
			},
			{
				readCookies,
				fetchImpl: async () =>
					new Response(JSON.stringify({code: 0, data: {isLogin: true, mid: 42}}), {
						status: 200,
						headers: {'content-type': 'application/json'},
					}),
			},
		),
		{code: 'auth_required'},
	);
	assert.equal((await accounts.accountStatus(bilibili, {readCookies})).status, 'logged_in');

	// 2. Session verification confirms session itself expired -> mark expired and throw login_expired
	await assert.rejects(
		accounts.withSiteCookies(
			'https://www.bilibili.com/video/BV1expired',
			async () => {
				throw Object.assign(new Error('该内容需要有效的登录或访问权限。'), {
					code: 'auth_required',
				});
			},
			{
				readCookies,
				fetchImpl: async () =>
					new Response(JSON.stringify({code: -101, data: {isLogin: false}}), {
						status: 200,
						headers: {'content-type': 'application/json'},
					}),
			},
		),
		{code: 'login_expired'},
	);
	assert.equal((await accounts.accountStatus(bilibili, {readCookies})).status, 'expired');
	await accounts.forgetAccount(bilibili);
});
