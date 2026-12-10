import {createHash} from 'node:crypto';
import {closeSync, existsSync, openSync, readSync, realpathSync} from 'node:fs';
import {mkdtemp, rm, writeFile} from 'node:fs/promises';
import {homedir, tmpdir} from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {dataDirectory, privateDirectory, readJson, writeJson} from '../native/settings.mjs';
import {findExecutable, ytDlpCommand} from '../src/dependencies.mjs';
import {EngineError, runProcess} from '../src/process.mjs';
import {appBundle, sessionTarget} from './desktop.mjs';
import xiaohongshu, {isRednoteHost} from '../src/sites/xiaohongshu.mjs';

// Sign-in lives in the desktop app's WebKit store for each site, or can be inherited
// directly from a local browser (Chrome, Ego Lite, Safari, etc.) for the target site only.
export const KNOWN_SITES = [
	{
		site: 'xiaohongshu',
		label: '小红书',
		url: 'https://www.xiaohongshu.com/',
		loginUrl: 'https://www.xiaohongshu.com/login',
		session: ['web_session'],
	},
	{
		site: 'douyin',
		label: '抖音',
		url: 'https://www.douyin.com/',
		session: ['sessionid', 'sessionid_ss'],
	},
	{site: 'bilibili', label: 'B站', url: 'https://www.bilibili.com/', session: ['SESSDATA']},
	{
		site: 'youtube',
		label: 'YouTube',
		url: 'https://www.youtube.com/',
		session: ['SAPISID', '__Secure-3PAPISID'],
	},
	{site: 'x', label: 'X', url: 'https://x.com/', session: ['auth_token']},
	{
		site: 'instagram',
		label: 'Instagram',
		url: 'https://www.instagram.com/',
		session: ['sessionid'],
	},
	{site: 'threads', label: 'Threads', url: 'https://www.threads.com/', session: ['sessionid']},
	{site: 'zhihu', label: '知乎', url: 'https://www.zhihu.com/', session: ['z_c0']},
	{site: 'tiktok', label: 'TikTok', url: 'https://www.tiktok.com/', session: ['sessionid']},
];
const accountsFile = () => path.join(dataDirectory(), 'accounts.json');
const digest = (value) => createHash('sha256').update(value).digest('hex');

async function readState() {
	const state = await readJson(accountsFile(), {});
	return {
		custom: Array.isArray(state.custom) ? state.custom : [],
		seen: state.seen ?? {},
		cookieSource:
			state.cookieSource && typeof state.cookieSource === 'object' ? state.cookieSource : null,
	};
}
async function saveState(state) {
	await privateDirectory(dataDirectory());
	await writeJson(accountsFile(), state);
}

function describe(row) {
	const {url, hosts, profile} = sessionTarget(row.url);
	return {...row, url: url.href, hosts, profile};
}
/** Find the account row for a site id, label or any URL on that site. */
export async function findAccount(input) {
	const state = await readState();
	const rows = [...KNOWN_SITES, ...state.custom];
	const byName = rows.find(
		(row) =>
			row.site === input ||
			row.label === input ||
			row.label.toLowerCase() === String(input).toLowerCase(),
	);
	let target;
	try {
		target = sessionTarget(byName?.url ?? input);
	} catch {
		throw new EngineError('invalid_url', '请提供站点名称，例如 bilibili，或该站的 HTTPS 链接。');
	}
	const row = rows.find((r) => sessionTarget(r.url).profile === target.profile);
	if (row) {
		const account = describe(row);
		// An explicit regional login opens the domain the user selected.
		if (account.site === 'xiaohongshu' && isRednoteHost(target.url.hostname)) {
			account.url = target.url.origin + '/';
			delete account.loginUrl;
		}
		return account;
	}
	const url = new URL(input);
	return describe({site: url.hostname, label: url.hostname, url: url.origin + '/', session: []});
}

export async function addAccount(input) {
	const account = await findAccount(input);
	const state = await readState();
	if (
		!KNOWN_SITES.some((s) => s.site === account.site) &&
		!state.custom.some((s) => s.site === account.site)
	) {
		state.custom.push({site: account.site, label: account.label, url: account.url, session: []});
		await saveState(state);
	}
	return account;
}

const matchesCookieHost = (host, domain) =>
	host === domain.replace(/^\./, '') || (domain.startsWith('.') && host.endsWith(domain));

const isXhsShortHost = (host) => (xiaohongshu.shortHosts ?? []).includes(host);

function isCookieLive(c, now = Date.now() / 1000) {
	if (c.expires === undefined || c.expires === null || c.expires === 0) return true;
	const exp = Number(c.expires);
	return Number.isFinite(exp) && exp > now;
}

function matchesCookiePath(requestPath, rawCookiePath) {
	const reqPath = requestPath || '/';
	const cookiePath =
		typeof rawCookiePath === 'string' && rawCookiePath.startsWith('/') ? rawCookiePath : '/';
	if (reqPath === cookiePath) return true;
	if (!reqPath.startsWith(cookiePath)) return false;
	return cookiePath.endsWith('/') || reqPath[cookiePath.length] === '/';
}

// The two regional logins live in one WebKit store, but either can expire independently.
// Pre-verification state only proved a cookie existed, which is also true for guests.
function loginScopes(account) {
	if (account.site !== 'xiaohongshu') return [account];
	const domesticHosts = [
		...new Set([...xiaohongshu.hosts, ...account.hosts, 'm.xiaohongshu.com']),
	].filter((h) => !isRednoteHost(h) && !isXhsShortHost(h));
	const rednoteHosts = [...new Set([...xiaohongshu.hosts, ...account.hosts])].filter(isRednoteHost);
	return [
		{
			...account,
			hosts: domesticHosts,
			stateKey: account.profile + ':verified:xiaohongshu.com',
		},
		{
			...account,
			hosts: rednoteHosts,
			stateKey: account.profile + ':verified:rednote.com',
		},
	];
}
const cookiesForHosts = (cookies, hosts) =>
	cookies.filter((c) => hosts.some((host) => matchesCookieHost(host, c.domain)));

async function hasRecordedAccountState(account) {
	const state = await readState();
	for (const scope of loginScopes(account)) {
		const key = scope.stateKey ?? scope.profile;
		if (state.seen[key]?.loggedIn) return true;
	}
	if (account.stateKey && state.seen[account.stateKey]?.loggedIn) return true;
	if (state.seen[account.profile]?.loggedIn) return true;
	return false;
}

function hasSavedDesktopProfileState(account) {
	if (process.platform !== 'darwin') return false;
	const home = homedir();
	const webkitRoot = path.join(home, 'Library', 'WebKit', 'app.fetchy.desktop');
	const httpStorage = path.join(home, 'Library', 'HTTPStorages', 'app.fetchy.desktop');
	const cookiesFile = path.join(home, 'Library', 'Cookies', 'app.fetchy.desktop.binarycookies');
	const signInPlist = path.join(home, 'Library', 'Preferences', 'app.fetchy.desktop.sign-in.plist');
	if (process.env.FETCHY_DATA_DIR) {
		const sharedKey = digest(process.env.FETCHY_DATA_DIR + '\0shared-browser').slice(0, 32);
		const sharedUuid = [
			sharedKey.slice(0, 8),
			sharedKey.slice(8, 12),
			sharedKey.slice(12, 16),
			sharedKey.slice(16, 20),
			sharedKey.slice(20),
		].join('-');
		const profileUuid = typeof account?.profile === 'string' ? account.profile : '';
		const storeBase = path.join(webkitRoot, 'WebsiteDataStore');
		return [
			path.join(storeBase, sharedUuid.toUpperCase()),
			path.join(storeBase, sharedUuid.toLowerCase()),
			profileUuid ? path.join(storeBase, profileUuid.toUpperCase()) : null,
			profileUuid ? path.join(storeBase, profileUuid.toLowerCase()) : null,
		].some((candidate) => candidate && existsSync(candidate));
	}
	return [webkitRoot, httpStorage, cookiesFile, signInPlist].some((candidate) =>
		existsSync(candidate),
	);
}

/** Cookies for exactly this site's hosts, read from the desktop app. */
export async function readSiteCookies(account, {force = false} = {}) {
	if (
		!force &&
		!(await hasRecordedAccountState(account)) &&
		!hasSavedDesktopProfileState(account)
	) {
		return [];
	}
	let binary;
	try {
		binary = path.join(await appBundle(), 'Contents/MacOS/Fetchy');
	} catch {
		return [];
	}
	let result;
	try {
		// Longer than the app's own 15 s limit, so its answer arrives first.
		result = await runProcess(binary, ['cookies', account.profile, account.hosts.join(',')], {
			timeoutMs: 20000,
			maxOutputBytes: 4 * 1024 * 1024,
		});
	} catch {
		// Without the app's answer the request goes ahead signed out.
		return [];
	}
	let payload;
	try {
		payload = JSON.parse(result.stdout);
	} catch {}
	if (result.code !== 0 || !payload?.ok || !Array.isArray(payload.cookies)) return [];
	if (account.site === 'xiaohongshu' && payload.xiaohongshuSessionVerification !== 1) return [];
	return payload.cookies.filter(
		(c) =>
			typeof c?.name === 'string' &&
			typeof c.value === 'string' &&
			typeof c.domain === 'string' &&
			account.hosts.some((h) => matchesCookieHost(h, c.domain)),
	);
}

function sessionDigest(account, cookies) {
	const now = Date.now() / 1000;
	const live = cookies.filter((c) => isCookieLive(c, now));
	const names = account.session?.length ? account.session : null;
	const session = names ? live.filter((c) => names.includes(c.name)) : live;
	return session.length
		? digest(
				session
					.map((c) => c.name + '=' + c.value)
					.sort()
					.join('\n'),
			)
		: null;
}

/**
 * logged_in: a session cookie is present and has not failed a download.
 * expired: the site signed in before, but the session is gone or was rejected.
 */
function computeStatus(current, seen = {}) {
	if (current && current !== seen.rejected) return 'logged_in';
	if (current || seen.loggedIn) return 'expired';
	return 'logged_out';
}
const statusRow = (account, status) => ({
	site: account.site,
	label: account.label,
	url: account.url,
	status,
	verified: Boolean(account.session?.length),
});

export async function accountStatus(account, {readCookies = readSiteCookies} = {}) {
	const reader =
		readCookies === readSiteCookies
			? (entry) => readSiteCookies(entry, {force: true})
			: readCookies;
	return (await statuses([account], reader))[0];
}
export async function listAccounts({readCookies = readSiteCookies} = {}) {
	const state = await readState();
	// A domain saved as a custom site by an older build may now be a built-in alias.
	const accounts = new Map();
	for (const row of [...KNOWN_SITES, ...state.custom]) {
		const account = describe(row);
		if (!accounts.has(account.profile)) accounts.set(account.profile, account);
	}
	const reader =
		readCookies === readSiteCookies
			? (entry) => readSiteCookies(entry, {force: true})
			: readCookies;
	return statuses([...accounts.values()], reader);
}
// Cookies are read in parallel; the state file is then read and written once, with no wait between.
async function statuses(accounts, readCookies) {
	const scoped = await Promise.all(
		accounts.map(async (account) => {
			const cookies = await readCookies(account);
			return loginScopes(account).map((scope) => ({
				key: scope.stateKey ?? scope.profile,
				current: sessionDigest(scope, cookiesForHosts(cookies, scope.hosts)),
			}));
		}),
	);
	const state = await readState();
	let changed = false;
	const rows = accounts.map((account, i) => {
		const results = scoped[i].map(({key, current}) => {
			const seen = state.seen[key];
			const status = computeStatus(current, seen);
			if (status === 'logged_in' && seen?.loggedIn !== current) {
				state.seen[key] = {loggedIn: current};
				changed = true;
			}
			return status;
		});
		return statusRow(
			account,
			results.includes('logged_in')
				? 'logged_in'
				: results.includes('expired')
					? 'expired'
					: 'logged_out',
		);
	});
	if (changed) await saveState(state);
	return rows;
}

/** After logout the site shows as signed out, not expired. */
export async function forgetAccount(account) {
	const state = await readState();
	for (const scope of loginScopes(account)) delete state.seen[scope.stateKey ?? scope.profile];
	await saveState(state);
}

/** A download was refused while signed in: show the site as expired until it signs in again. */
export async function markExpired(account, {readCookies = readSiteCookies} = {}) {
	const current = sessionDigest(account, await readCookies(account));
	const state = await readState();
	const key = account.stateKey ?? account.profile;
	state.seen[key] = {...state.seen[key], rejected: current ?? 'none'};
	await saveState(state);
}

export function cookieHeader(cookies, url) {
	const u = new URL(url);
	const now = Date.now() / 1000;
	return cookies
		.filter((c) => {
			return (
				isCookieLive(c, now) &&
				matchesCookieHost(u.hostname, c.domain) &&
				matchesCookiePath(u.pathname, c.path) &&
				(!c.secure || u.protocol === 'https:')
			);
		})
		.map((c) => c.name + '=' + c.value)
		.join('; ');
}

export function netscapeCookies(cookies) {
	const lines = ['# Netscape HTTP Cookie File'];
	const now = Date.now() / 1000;
	for (const c of cookies) {
		if (!isCookieLive(c, now)) continue;
		if (/[\t\n\r]/.test(c.name + c.value + c.domain + (c.path || ''))) continue;
		const exp = c.expires ? Math.floor(Number(c.expires)) : 0;
		if (!Number.isFinite(exp) || exp < 0) continue;
		lines.push(
			[
				(c.httpOnly ? '#HttpOnly_' : '') + c.domain,
				c.domain.startsWith('.') ? 'TRUE' : 'FALSE',
				c.path || '/',
				c.secure ? 'TRUE' : 'FALSE',
				String(exp),
				c.name,
				c.value,
			].join('\t'),
		);
	}
	return lines.join('\n') + '\n';
}

export const IMPORT_BROWSERS = [
	'ego',
	'chrome',
	'arc',
	'safari',
	'edge',
	'firefox',
	'brave',
	'chromium',
	'vivaldi',
	'opera',
];
const BROWSER_ALIASES = {
	'ego-lite': 'ego',
	egolite: 'ego',
	'google-chrome': 'chrome',
	msedge: 'edge',
};
export const BROWSER_LABELS = {
	ego: 'Ego Lite',
	chrome: 'Chrome',
	arc: 'Arc',
	safari: 'Safari',
	edge: 'Edge',
	firefox: 'Firefox',
	brave: 'Brave',
	chromium: 'Chromium',
	vivaldi: 'Vivaldi',
	opera: 'Opera',
};

/** Parse `<browser>` or `<browser>:<profile>` into a validated specification. */
export function normalizeBrowserSpec(raw) {
	const text = String(raw || '').trim();
	if (!text) {
		throw new EngineError(
			'invalid_options',
			'请指定浏览器名称（如 ego、chrome、safari、edge、firefox、brave、arc，可加 :Profile 名）。',
		);
	}
	const colon = text.indexOf(':');
	const rawName = (colon === -1 ? text : text.slice(0, colon)).trim().toLowerCase();
	const profile = colon === -1 ? null : text.slice(colon + 1).trim() || null;
	const browser = BROWSER_ALIASES[rawName] ?? rawName;
	if (!IMPORT_BROWSERS.includes(browser)) {
		throw new EngineError(
			'invalid_options',
			'不支持的浏览器。可选：ego、chrome、arc、safari、edge、firefox、brave、chromium、vivaldi、opera。',
		);
	}
	if (profile && (/[/\\\0]/.test(profile) || profile === '.' || profile === '..')) {
		throw new EngineError('invalid_options', '浏览器配置名称无效。');
	}
	const spec = profile ? `${browser}:${profile}` : browser;
	const label = profile ? `${BROWSER_LABELS[browser]} (${profile})` : BROWSER_LABELS[browser];
	return {browser, profile, spec, label};
}

export async function getCookieSource() {
	const envBrowser = process.env.FETCHY_COOKIES_FROM_BROWSER?.trim();
	if (envBrowser) {
		try {
			const parsed = normalizeBrowserSpec(envBrowser);
			return {mode: 'browser', browser: parsed.spec, label: parsed.label, fromEnv: true};
		} catch {}
	}
	const state = await readState();
	if (state.cookieSource?.mode === 'browser' && state.cookieSource.browser) {
		try {
			const parsed = normalizeBrowserSpec(state.cookieSource.browser);
			return {mode: 'browser', browser: parsed.spec, label: parsed.label, fromEnv: false};
		} catch {}
	}
	return {mode: 'desktop', browser: null, label: 'Fetchy 内置浏览器', fromEnv: false};
}

export async function setCookieSource(target) {
	const normalized = String(target || '')
		.trim()
		.toLowerCase();
	const state = await readState();
	if (!normalized || normalized === 'desktop' || normalized === 'auto' || normalized === 'fetchy') {
		state.cookieSource = {mode: 'desktop'};
		await saveState(state);
		return {mode: 'desktop', browser: null, label: 'Fetchy 内置浏览器'};
	}
	const parsed = normalizeBrowserSpec(target);
	state.cookieSource = {mode: 'browser', browser: parsed.spec};
	await saveState(state);
	return {mode: 'browser', browser: parsed.spec, label: parsed.label};
}

const MISSING_YTDLP_MESSAGE =
	'缺少本机依赖 yt-dlp，请在 Fetchy 设置中检查依赖或运行 brew install yt-dlp 后重试。';

function isMacXcodePythonStub(candidate, platform = process.platform) {
	if (platform !== 'darwin' || path.resolve(candidate) !== '/usr/bin/python3') return false;
	return ![
		'/Library/Developer/CommandLineTools/usr/bin/python3',
		'/Applications/Xcode.app/Contents/Developer/usr/bin/python3',
		'/Library/Developer/CommandLineTools/Library/Frameworks/Python3.framework',
	].some((p) => existsSync(p));
}

function isPythonExecutableName(candidate) {
	const base = path.basename(String(candidate || '')).toLowerCase();
	return /^python(\d+(\.\d+)*)?(\.exe)?$/.test(base);
}

function usablePython(candidate, {envPath, platform}) {
	if (!candidate || !isPythonExecutableName(candidate)) return null;
	const found = findExecutable(candidate, {envPath, platform});
	if (!found || isMacXcodePythonStub(found, platform)) return null;
	return found;
}

function readShebangPython(scriptPath, {envPath, platform}) {
	let fd;
	try {
		fd = openSync(scriptPath, 'r');
		const buffer = Buffer.alloc(512);
		const bytesRead = readSync(fd, buffer, 0, buffer.length, 0);
		if (bytesRead < 3 || buffer[0] !== 0x23 || buffer[1] !== 0x21) return null;
		const firstLine = buffer
			.subarray(2, bytesRead)
			.toString('utf8')
			.split(/[\r\n]/, 1)[0]
			.trim();
		if (!firstLine) return null;
		const direct = usablePython(firstLine, {envPath, platform});
		if (direct) return direct;
		const tokens = firstLine.split(/\s+/);
		if (tokens[0] === 'env' || tokens[0].endsWith('/env')) {
			const target = tokens.slice(1).find((token) => token && !token.startsWith('-'));
			return target ? usablePython(target, {envPath, platform}) : null;
		}
		return usablePython(tokens[0], {envPath, platform});
	} catch {
		return null;
	} finally {
		if (fd !== undefined) {
			try {
				closeSync(fd);
			} catch {}
		}
	}
}

export function findPythonForCookies({
	ytDlpPath,
	envPath = process.env.PATH ?? '',
	platform = process.platform,
} = {}) {
	const lookupOpts = {envPath, platform};
	const ytdlp = ytDlpPath ?? ytDlpCommand(lookupOpts);
	const located = path.isAbsolute(ytdlp) ? ytdlp : findExecutable(ytdlp, lookupOpts);
	if (located) {
		let resolved = located;
		try {
			resolved = realpathSync(located);
		} catch {}
		const fromShebang = readShebangPython(resolved, lookupOpts);
		if (fromShebang) return fromShebang;
		for (const dir of new Set([path.dirname(resolved), path.dirname(located)])) {
			const sibling =
				usablePython(path.join(dir, 'python3'), lookupOpts) ??
				usablePython(path.join(dir, 'python'), lookupOpts);
			if (sibling) return sibling;
		}
	}
	const sep = platform === 'win32' ? ';' : ':';
	for (const directory of String(envPath).split(sep)) {
		if (!directory) continue;
		const found = usablePython(path.join(directory, 'python3'), lookupOpts);
		if (found) return found;
	}
	if (platform === 'darwin') {
		for (const candidate of ['/opt/homebrew/bin/python3', '/usr/local/bin/python3']) {
			const found = usablePython(candidate, lookupOpts);
			if (found) return found;
		}
	}
	return usablePython('python3', lookupOpts);
}

export async function detectLocalBrowsers() {
	const script = fileURLToPath(new URL('../src/browser-cookies.py', import.meta.url));
	const python = findPythonForCookies();
	if (!python) return [];
	try {
		const result = await runProcess(python, [script, '--list-browsers'], {
			timeoutMs: 10000,
			maxOutputBytes: 512 * 1024,
		});
		if (result.code !== 0) return [];
		const payload = JSON.parse(result.stdout);
		return Array.isArray(payload?.browsers) ? payload.browsers : [];
	} catch {
		return [];
	}
}

export async function extractExternalBrowserCookies(
	browserSpec,
	hosts,
	{nonInteractive = false, sessionNames = [], allProfiles = false} = {},
) {
	const parsed = normalizeBrowserSpec(browserSpec);
	const script = fileURLToPath(new URL('../src/browser-cookies.py', import.meta.url));
	const python = findPythonForCookies();
	if (!python) {
		throw new EngineError(
			'unavailable',
			'读取外部浏览器登录信息需要本机 Python 3，或请直接在 Fetchy 内置浏览器中登录。',
		);
	}
	const args = [script, parsed.spec, hosts.join(',')];
	if (nonInteractive) args.push('--non-interactive');
	if (allProfiles) args.push('--all-profiles');
	if (sessionNames.length) args.push('--session-names', sessionNames.join(','));
	const result = await runProcess(python, args, {
		timeoutMs: 30000,
		maxOutputBytes: 4 * 1024 * 1024,
	});
	let payload;
	try {
		payload = JSON.parse(result.stdout);
	} catch {}
	if (result.code !== 0 || !payload?.ok || !Array.isArray(payload.cookies)) {
		const code = typeof payload?.error === 'string' ? payload.error : 'unavailable';
		let message =
			typeof payload?.message === 'string' && payload.message
				? payload.message
				: `无法从 ${parsed.label} 读取登录信息。`;
		if (message.includes('npm run deps:install')) {
			message = findExecutable(ytDlpCommand())
				? `读取 ${parsed.label} 登录信息需要 Python 版 yt-dlp（如 brew install yt-dlp），或请改用 Chromium 系浏览器 / Fetchy 内置浏览器登录。`
				: MISSING_YTDLP_MESSAGE;
		}
		throw new EngineError(code, message);
	}
	return payload.cookies.filter(
		(c) =>
			typeof c?.name === 'string' &&
			typeof c.value === 'string' &&
			typeof c.domain === 'string' &&
			hosts.some((h) => matchesCookieHost(h, c.domain)),
	);
}

export async function resolveScope(input) {
	const account = await findAccount(input);
	if (account.site !== 'xiaohongshu') return {account, hosts: account.hosts};
	const {url} = sessionTarget(URL.canParse(input) ? input : account.url);
	const scopes = loginScopes(account);
	if (isXhsShortHost(url.hostname)) {
		const domestic = scopes[0];
		return {account: domestic, hosts: domestic.hosts};
	}
	const scope = scopes.find((s) => s.hosts.includes(url.hostname));
	if (!scope) return {account, hosts: []};
	if (
		url.hostname === 'rednote.com' ||
		url.hostname === 'xiaohongshu.com' ||
		url.hostname === 'm.xiaohongshu.com'
	) {
		return {account: scope, hosts: scope.hosts};
	}
	return {account: scope, hosts: [url.hostname]};
}

async function requestCookies(
	input,
	{
		readCookies = readSiteCookies,
		fromBrowser,
		extractCookies = extractExternalBrowserCookies,
		cookieSource,
		nonInteractive,
	} = {},
) {
	const {account, hosts} = await resolveScope(input);
	if (!hosts.length) return {account, cookies: [], source: 'none'};

	const interactiveTty = Boolean(process.stdin.isTTY && process.stdout.isTTY);
	// Explicit per-command -b/--from-browser in an interactive terminal may request Keychain consent;
	// implicit env/saved defaults and all background/non-TTY callers strictly avoid GUI prompts.
	const explicitFlag = fromBrowser?.trim();
	if (explicitFlag) {
		const parsed = normalizeBrowserSpec(explicitFlag);
		const raw = await extractCookies(parsed.spec, hosts, {
			nonInteractive: nonInteractive ?? !interactiveTty,
			sessionNames: account.session ?? [],
		});
		return {
			account,
			hosts,
			cookies: cookiesForHosts(raw, hosts),
			source: 'browser',
			sourceLabel: parsed.label,
			explicit: true,
		};
	}

	const envBrowser = process.env.FETCHY_COOKIES_FROM_BROWSER?.trim();
	const configured = envBrowser
		? {mode: 'browser', browser: envBrowser, fromEnv: true}
		: cookieSource !== undefined
			? cookieSource
			: readCookies === readSiteCookies
				? await getCookieSource()
				: {mode: 'desktop'};

	if (configured?.mode === 'browser' && configured.browser) {
		try {
			const parsed = normalizeBrowserSpec(configured.browser);
			const raw = await extractCookies(parsed.spec, hosts, {
				nonInteractive: nonInteractive ?? true,
				sessionNames: account.session ?? [],
			});
			const filtered = cookiesForHosts(raw, hosts);
			if (sessionDigest(account, filtered)) {
				return {
					account,
					hosts,
					cookies: filtered,
					source: 'browser',
					sourceLabel: parsed.label,
					explicit: false,
				};
			}
		} catch (error) {
			// Fall back to desktop WebKit store if configured browser has no cookies or needs Keychain
			// authorization so background/native downloads never stall on a GUI prompt.
			const desktopCookies = cookiesForHosts(await readCookies({...account, hosts}), hosts);
			if (sessionDigest(account, desktopCookies)) {
				return {
					account,
					hosts,
					cookies: desktopCookies,
					source: 'desktop',
					sourceLabel: 'Fetchy 内置浏览器',
					explicit: false,
				};
			}
			if (
				interactiveTty &&
				['keychain_interaction_required', 'permission_denied'].includes(error?.code)
			)
				throw error;
			return {account, hosts, cookies: [], source: 'none', explicit: false};
		}
	}

	const cookies = cookiesForHosts(await readCookies({...account, hosts}), hosts);
	return {
		account,
		hosts,
		cookies,
		source: 'desktop',
		sourceLabel: 'Fetchy 内置浏览器',
		explicit: false,
	};
}

/**
 * Verify whether an account's session itself is still valid so a single restricted/private
 * post does not falsely mark a healthy login as expired. Returns `false` only when the
 * session cookie has disappeared/expired or the site explicitly rejects the session.
 */
export async function verifyAccountSession(
	account,
	cookies,
	{
		hosts = account.hosts,
		source = 'desktop',
		readCookies = readSiteCookies,
		fetchImpl = fetch,
	} = {},
) {
	if (!sessionDigest(account, cookies)) return false;
	if (source === 'desktop' && readCookies) {
		try {
			const fresh = cookiesForHosts(await readCookies({...account, hosts}), hosts);
			if (!sessionDigest(account, fresh)) return false;
		} catch {}
	}
	try {
		if (account.site === 'bilibili') {
			const navUrl = 'https://api.bilibili.com/x/web-interface/nav';
			const header = cookieHeader(cookies, navUrl);
			if (!header) return false;
			const res = await fetchImpl(navUrl, {
				headers: {
					Accept: 'application/json',
					Referer: 'https://www.bilibili.com/',
					Cookie: header,
				},
				redirect: 'manual',
				signal: AbortSignal.timeout(5000),
			});
			if (res.status === 401 || res.status === 403) return false;
			if (res.ok) {
				const body = await res.json().catch(() => null);
				if (body?.code === -101 || body?.data?.isLogin === false) return false;
				if (body?.code === 0 && body?.data?.isLogin === true) return true;
			}
			return true;
		}
		if (account.site === 'youtube') {
			const acctUrl = 'https://www.youtube.com/account';
			const header = cookieHeader(cookies, acctUrl);
			if (!header) return false;
			const res = await fetchImpl(acctUrl, {
				headers: {Cookie: header},
				redirect: 'manual',
				signal: AbortSignal.timeout(5000),
			});
			const loc = res.headers?.get?.('location') ?? '';
			if (res.status >= 300 && res.status < 400 && /accounts\.google\.com|ServiceLogin/i.test(loc))
				return false;
			return true;
		}
		if (account.site === 'zhihu') {
			const meUrl = 'https://www.zhihu.com/api/v4/me';
			const header = cookieHeader(cookies, meUrl);
			if (!header) return false;
			const res = await fetchImpl(meUrl, {
				headers: {Accept: 'application/json', Cookie: header},
				redirect: 'manual',
				signal: AbortSignal.timeout(5000),
			});
			if (res.status === 401 || res.status === 403) return false;
			return true;
		}
	} catch {
		return true;
	}
	return true;
}

/**
 * Give `action` a temporary cookies file for this site only while it runs.
 * Without a sign-in, `action` runs without one. A rejected sign-in marks the
 * desktop account expired and is reported as `login_expired`.
 */
export async function withSiteCookies(
	input,
	action,
	{
		readCookies = readSiteCookies,
		fromBrowser,
		extractCookies = extractExternalBrowserCookies,
		cookieSource,
		onAuthSource,
		verifySession,
		fetchImpl,
	} = {},
) {
	let account, hosts, cookies, source, sourceLabel, explicit;
	try {
		({account, hosts, cookies, source, sourceLabel, explicit} = await requestCookies(input, {
			readCookies,
			fromBrowser,
			extractCookies,
			cookieSource,
		}));
	} catch (error) {
		if (
			fromBrowser ||
			[
				'invalid_options',
				'permission_denied',
				'browser_not_found',
				'keychain_interaction_required',
			].includes(error?.code)
		)
			throw error;
		return action(undefined);
	}
	const signedIn = Boolean(sessionDigest(account, cookies));
	// Explicit --from-browser lends fresh site cookies even when the extractor only needs
	// non-logged-in session cookies (e.g. Douyin); implicit/desktop sources still require sign-in.
	if (!signedIn && !(explicit && source === 'browser' && cookies.length > 0))
		return action(undefined);
	try {
		onAuthSource?.({site: account.site, label: account.label, source, sourceLabel, signedIn});
	} catch {}
	const dir = await mkdtemp(path.join(tmpdir(), 'fetchy-session-'));
	const file = path.join(dir, 'cookies.txt');
	try {
		await writeFile(file, netscapeCookies(cookies), {mode: 0o600});
		return await action(file);
	} catch (error) {
		// Only a refused sign-in marks the site expired. Paid or members-only content
		// (premium_required), a missing browser session (session_required), or a single
		// restricted/private item while the session itself remains valid do not.
		if (signedIn && ['auth_required', 'login_required'].includes(error.code)) {
			let sessionFailed = error.code === 'login_required';
			if (!sessionFailed) {
				if (typeof verifySession === 'function') {
					sessionFailed = (await verifySession(account, cookies)) === false;
				} else if (
					fetchImpl ||
					(readCookies === readSiteCookies && extractCookies === extractExternalBrowserCookies)
				) {
					sessionFailed =
						(await verifyAccountSession(account, cookies, {
							hosts: hosts ?? account.hosts,
							source,
							readCookies,
							fetchImpl: fetchImpl ?? fetch,
						})) === false;
				} else {
					sessionFailed = true;
				}
			}
			if (sessionFailed) {
				if (source === 'desktop') {
					await markExpired(account, {readCookies: async () => cookies});
					throw new EngineError(
						'login_expired',
						`${account.label} 的登录已过期，请运行 fetchy auth import ${account.site} 或 fetchy login ${account.site} 重新登录后重试。`,
					);
				}
				throw new EngineError(
					'login_expired',
					`${sourceLabel ?? '浏览器'} 中的 ${account.label} 登录态已过期，请先在该浏览器重新登录 ${account.label} 后重试。`,
				);
			}
		}
		throw error;
	} finally {
		await rm(dir, {recursive: true, force: true});
	}
}

/** The Cookie header for one request to `url`, from that site's sign-in only. */
export async function siteCookieHeader(
	url,
	{readCookies = readSiteCookies, fromBrowser, extractCookies = extractExternalBrowserCookies} = {},
) {
	try {
		const {account, cookies} = await requestCookies(url, {
			readCookies,
			fromBrowser,
			extractCookies,
			nonInteractive: true,
		});
		return sessionDigest(account, cookies) ? cookieHeader(cookies, url) : '';
	} catch {
		return '';
	}
}

async function writeToDesktopStore(account, cookies) {
	const binary = path.join(await appBundle(), 'Contents/MacOS/Fetchy');
	const result = await runProcess(
		binary,
		['import-cookies', account.profile, account.hosts.join(',')],
		{
			input: JSON.stringify(cookies),
			timeoutMs: 30000,
			maxOutputBytes: 64 * 1024,
		},
	);
	let payload;
	try {
		payload = JSON.parse(result.stdout);
	} catch {}
	if (result.code !== 0 || !payload?.ok) {
		throw new EngineError('browser_unavailable', '无法将登录信息写入 Fetchy 内置浏览器。');
	}
}

/**
 * Import cookies for a single site from a local browser (Ego Lite, Chrome, Safari, etc.)
 * into Fetchy's shared WebKit data store so desktop, extension and CLI share the session.
 */
export async function importBrowserCookies(
	input,
	browser = 'chrome',
	{
		extractCookies = extractExternalBrowserCookies,
		readCookies = readSiteCookies,
		writeCookies,
	} = {},
) {
	const parsed = normalizeBrowserSpec(browser);
	if (
		String(input || '')
			.trim()
			.toLowerCase() === 'all'
	) {
		return importAllBrowserCookies(parsed.spec, {extractCookies, readCookies, writeCookies});
	}
	const account = await findAccount(input);
	const cookies = (
		await extractCookies(parsed.spec, account.hosts, {
			allProfiles: true,
			sessionNames: account.session ?? [],
		})
	).filter(
		(c) =>
			typeof c?.name === 'string' &&
			typeof c.value === 'string' &&
			typeof c.domain === 'string' &&
			account.hosts.some((h) => matchesCookieHost(h, c.domain)),
	);
	if (!cookies.length) {
		throw new EngineError(
			'auth_required',
			`${parsed.label} 中未找到 ${account.label} 的登录信息，请先在 ${parsed.label} 登录该站。`,
		);
	}
	if (account.session?.length && !sessionDigest(account, cookies)) {
		throw new EngineError(
			'auth_required',
			`${parsed.label} 中只有 ${account.label} 的访客 Cookie，请先在 ${parsed.label} 完成登录。`,
		);
	}
	if (writeCookies) {
		await writeCookies(account, cookies);
	} else {
		await writeToDesktopStore(account, cookies);
	}
	await forgetAccount(account);
	const status = await accountStatus(account, {readCookies});
	return {
		imported: true,
		site: account.site,
		label: account.label,
		browser: parsed.spec,
		count: cookies.length,
		status: status.status,
	};
}

/**
 * Import cookies for all known (and custom) sites from a local browser in one pass,
 * avoiding repeated keychain lookups or database copies.
 */
export async function importAllBrowserCookies(
	browser = 'chrome',
	{
		extractCookies = extractExternalBrowserCookies,
		readCookies = readSiteCookies,
		writeCookies,
	} = {},
) {
	const parsed = normalizeBrowserSpec(browser);
	const state = await readState();
	const accountsMap = new Map();
	for (const row of [...KNOWN_SITES, ...state.custom]) {
		const account = describe(row);
		if (!accountsMap.has(account.profile)) accountsMap.set(account.profile, account);
	}
	const accounts = [...accountsMap.values()];
	const allHosts = [...new Set(accounts.flatMap((a) => a.hosts))];
	const allSessionNames = [...new Set(accounts.flatMap((a) => a.session ?? []))];
	const allCookies = await extractCookies(parsed.spec, allHosts, {
		allProfiles: true,
		sessionNames: allSessionNames,
	});

	const results = [];
	for (const account of accounts) {
		const siteCookies = allCookies.filter(
			(c) =>
				typeof c?.name === 'string' &&
				typeof c.value === 'string' &&
				typeof c.domain === 'string' &&
				account.hosts.some((h) => matchesCookieHost(h, c.domain)),
		);
		if (!siteCookies.length) {
			results.push({
				site: account.site,
				label: account.label,
				imported: false,
				count: 0,
				reason: 'not_found',
			});
			continue;
		}
		if (account.session?.length && !sessionDigest(account, siteCookies)) {
			results.push({
				site: account.site,
				label: account.label,
				imported: false,
				count: 0,
				reason: 'guest_only',
			});
			continue;
		}
		if (writeCookies) await writeCookies(account, siteCookies);
		else await writeToDesktopStore(account, siteCookies);
		await forgetAccount(account);
		const status = await accountStatus(account, {readCookies});
		results.push({
			site: account.site,
			label: account.label,
			imported: true,
			count: siteCookies.length,
			status: status.status,
		});
	}
	return {
		imported: results.some((r) => r.imported),
		browser: parsed.spec,
		browserLabel: parsed.label,
		importedCount: results.filter((r) => r.imported).length,
		results,
	};
}
