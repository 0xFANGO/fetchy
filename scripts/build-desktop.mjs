import {createHash} from 'node:crypto';
import {createReadStream} from 'node:fs';
import {
	chmod,
	cp,
	mkdir,
	mkdtemp,
	readdir,
	readFile,
	rename,
	rm,
	stat,
	writeFile,
} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {Readable} from 'node:stream';
import {pipeline} from 'node:stream/promises';
import {createWriteStream} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {findExecutable, ytDlpCommand} from '../src/dependencies.mjs';
import {
	advanceArchivePage,
	captureArchivePage,
	discoverArchiveMedia,
	readBilibiliCollectionPage,
} from '../extension/capture-page.mjs';
import {captureSocialCollection} from '../extension/collection-page.mjs';
import {captureSocialPost} from '../extension/social-post.mjs';
import {isCollectionRoute, readPostPage} from '../extension/archive-source.mjs';
import {installBrowserCompat} from '../src/browser-compat.mjs';
import {installMediaSniffer} from '../src/browser-sniffer.mjs';
import {extractPageMedia} from '../src/page-extract.mjs';
import {runProcess} from '../src/process.mjs';

if (process.platform !== 'darwin')
	throw new Error('Build the macOS application on macOS with the Xcode command-line tools.');
const root = fileURLToPath(new URL('../', import.meta.url));
const version = JSON.parse(await readFile(path.join(root, 'package.json'), 'utf8')).version;
const dist = path.join(root, 'dist');
await mkdir(dist, {recursive: true});
const staging = await mkdtemp(path.join(dist, '.desktop-build-'));
const bundle = path.join(staging, 'Fetchy.app'),
	contents = path.join(bundle, 'Contents'),
	binary = path.join(contents, 'MacOS/Fetchy');
const resources = path.join(contents, 'Resources'),
	app = path.join(resources, 'app');
async function tool(name, args) {
	const result = await runProcess(name, args, {timeoutMs: 600000});
	if (result.code !== 0) {
		const combined = [result.stderr, result.stdout].filter(Boolean).join('\n').trim();
		const errorLines = combined
			.split('\n')
			.filter((line) => /\berror:|fatal error|\*\* BUILD FAILED \*\*/i.test(line))
			.slice(0, 40)
			.join('\n');
		throw new Error(errorLines || combined.slice(-8000) || name + ' failed');
	}
}

const PINNED_ARM64_RUNTIME = [
	{
		name: 'node',
		cacheFile: 'node-v26.15.1-darwin-arm64.tar.gz',
		url: 'https://nodejs.org/dist/v26.15.1/node-v26.15.1-darwin-arm64.tar.gz',
		sha256: '61736b6519adcc3142aba5a7cffe0763cd750f96b58a27ea4c95f109d9fe6515',
		binarySha256: '7bc30ef77e903a8c55b5a37593066215598f18069d0f054d4b90db5011749470',
		kind: 'tar.gz',
		member: 'node-v26.15.1-darwin-arm64/bin/node',
	},
	{
		name: 'yt-dlp',
		cacheFile: 'yt-dlp_macos-2026.12.06',
		url: 'https://github.com/yt-dlp/yt-dlp/releases/download/2026.12.06/yt-dlp_macos',
		sha256: '4cc85940e10e5d7f8705d1461dba87fda6d9f703fc3ea3de978349c4492c1417',
		kind: 'raw',
	},
	{
		name: 'ffmpeg',
		cacheFile: 'ffmpeg-darwin-arm64-b6.1.1.gz',
		url: 'https://github.com/eugeneware/ffmpeg-static/releases/download/b6.1.1/ffmpeg-darwin-arm64.gz',
		sha256: '8923876afa8db5585022d7860ec7e589af192f441c56793971276d450ed3bbfa',
		binarySha256: 'a90e3db6a3fd35f6074b013f948b1aa45b31c6375489d39e572bea3f18336584',
		kind: 'gz',
	},
	{
		name: 'ffprobe',
		cacheFile: 'ffprobe-darwin-arm64-b6.1.1.gz',
		url: 'https://github.com/eugeneware/ffmpeg-static/releases/download/b6.1.1/ffprobe-darwin-arm64.gz',
		sha256: 'd986a8ec7b030899fe66a8a288ed809a3543338705a3ce178cfb85869c5d80be',
		binarySha256: 'bb2db6f5d8cef919da12fbf592119a987202a8c060a886f3cab091f9cab90b64',
		kind: 'gz',
	},
];

function argValue(flag) {
	const index = process.argv.indexOf(flag);
	if (index < 0) return null;
	const next = process.argv[index + 1];
	if (!next || next.startsWith('--')) throw new Error(`Missing value for ${flag}`);
	return next;
}

async function sha256File(filePath) {
	const hash = createHash('sha256');
	for await (const chunk of createReadStream(filePath)) {
		hash.update(chunk);
	}
	return hash.digest('hex');
}

async function downloadVerified(url, expectedSha256, destination) {
	const existingOk = await stat(destination).then(
		async (info) => info.size > 0 && (await sha256File(destination)) === expectedSha256,
		() => false,
	);
	if (existingOk) return;

	let lastError;
	for (let attempt = 1; attempt <= 3; attempt++) {
		const tempFile = `${destination}.tmp-${process.pid}-${attempt}`;
		try {
			const response = await fetch(url, {redirect: 'follow'});
			if (!response.ok || !response.body) {
				throw new Error(`HTTP ${response.status} fetching ${url}`);
			}
			await pipeline(Readable.fromWeb(response.body), createWriteStream(tempFile));
			const digest = await sha256File(tempFile);
			if (digest !== expectedSha256) {
				throw new Error(`SHA-256 mismatch for ${url}: expected ${expectedSha256}, got ${digest}`);
			}
			await rename(tempFile, destination);
			return;
		} catch (error) {
			lastError = error;
			await rm(tempFile, {force: true});
			if (attempt < 3) {
				await new Promise((resolve) => setTimeout(resolve, attempt * 1000));
			}
		}
	}
	throw lastError;
}

async function stageBundledRuntime(targetBinDir, explicitRuntimeDir) {
	await mkdir(targetBinDir, {recursive: true});
	if (explicitRuntimeDir) {
		const resolvedDir = path.resolve(explicitRuntimeDir);
		for (const item of PINNED_ARM64_RUNTIME) {
			const candidates =
				item.name === 'yt-dlp'
					? [path.join(resolvedDir, 'yt-dlp'), path.join(resolvedDir, 'yt-dlp_macos')]
					: [path.join(resolvedDir, item.name)];
			let sourcePath = null;
			for (const candidate of candidates) {
				const ok = await stat(candidate).then(
					(info) => info.isFile() && info.size > 0,
					() => false,
				);
				if (ok) {
					sourcePath = candidate;
					break;
				}
			}
			if (!sourcePath) {
				throw new Error(`Missing required bundled runtime binary '${item.name}' in ${resolvedDir}`);
			}
			const expectedBinSha = item.binarySha256 ?? item.sha256;
			const actualBinSha = await sha256File(sourcePath);
			if (actualBinSha !== expectedBinSha) {
				throw new Error(
					`SHA-256 mismatch for ${item.name} in ${resolvedDir}: expected ${expectedBinSha}, got ${actualBinSha}`,
				);
			}
			await cp(sourcePath, path.join(targetBinDir, item.name));
		}
	} else {
		if (process.arch !== 'arm64') {
			throw new Error('--bundle-runtime automatic download targets Apple Silicon (arm64).');
		}
		const cacheDir = path.join(root, '.local/runtime-cache');
		await mkdir(cacheDir, {recursive: true});
		const extractScratch = await mkdtemp(path.join(staging, 'runtime-extract-'));
		for (const item of PINNED_ARM64_RUNTIME) {
			const cachedArchive = path.join(cacheDir, item.cacheFile);
			await downloadVerified(item.url, item.sha256, cachedArchive);
			const destination = path.join(targetBinDir, item.name);
			if (item.kind === 'raw') {
				await cp(cachedArchive, destination);
			} else if (item.kind === 'gz') {
				const gzStage = path.join(extractScratch, `${item.name}.gz`);
				const unpacked = path.join(extractScratch, item.name);
				await cp(cachedArchive, gzStage);
				await tool('/usr/bin/gunzip', ['-f', gzStage]);
				const actual = await sha256File(unpacked);
				if (actual !== item.binarySha256) {
					throw new Error(`Uncompressed SHA-256 mismatch for ${item.name}`);
				}
				await rename(unpacked, destination);
			} else if (item.kind === 'tar.gz') {
				await tool('/usr/bin/tar', ['-xzf', cachedArchive, '-C', extractScratch, item.member]);
				const unpacked = path.join(extractScratch, item.member);
				if (item.binarySha256) {
					const actual = await sha256File(unpacked);
					if (actual !== item.binarySha256) {
						throw new Error(`Extracted SHA-256 mismatch for ${item.name}`);
					}
				}
				await rename(unpacked, destination);
			}
		}
		await rm(extractScratch, {recursive: true, force: true});
	}

	for (const item of PINNED_ARM64_RUNTIME) {
		const binPath = path.join(targetBinDir, item.name);
		await chmod(binPath, 0o755);
		if (process.arch === 'arm64') {
			await tool('/usr/bin/lipo', [binPath, '-verify_arch', 'arm64']);
		}
		await tool('/usr/bin/codesign', ['--force', '--sign', '-', binPath]);
	}
}
try {
	await mkdir(path.dirname(binary), {recursive: true});
	await mkdir(app, {recursive: true});
	const desktopDir = path.join(root, 'desktop');
	const swiftSources = (await readdir(desktopDir))
		.filter((name) => name.endsWith('.swift'))
		.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
		.map((name) => path.join(desktopDir, name));
	if (swiftSources.length === 0) throw new Error('No Swift sources found in desktop/.');

	const scratchPath = path.join(root, '.local/swift-build');
	const derivedDataPath = path.join(scratchPath, 'xcode');
	const spmCachePath = path.join(scratchPath, 'spm');
	await mkdir(scratchPath, {recursive: true});
	const arch = process.arch === 'arm64' ? 'arm64' : 'x86_64';
	const normalizedRoot = path.resolve(root);
	const prevCwd = process.cwd();
	try {
		// Use xcodebuild so SwiftPM generates the macOS App Bundle.main.resourceURL accessor
		// consistently across Xcode 16.x (CI) and Xcode 26/27+ (local), avoiding CLI-only fatalError.
		process.chdir(desktopDir);
		await tool('/usr/bin/xcodebuild', [
			'-quiet',
			'-scheme',
			'FetchyDesktop',
			'-configuration',
			'Release',
			'-destination',
			`platform=macOS,arch=${arch}`,
			'-derivedDataPath',
			derivedDataPath,
			'-clonedSourcePackagesDirPath',
			spmCachePath,
			`OTHER_SWIFT_FLAGS=$(inherited) -debug-prefix-map ${normalizedRoot}=/src -file-prefix-map ${normalizedRoot}=/src`,
			'build',
		]);
	} finally {
		process.chdir(prevCwd);
	}
	const builtBinDir = path.join(derivedDataPath, 'Build/Products/Release');
	const builtBinary = path.join(builtBinDir, 'Fetchy');
	await cp(builtBinary, binary);
	await chmod(binary, 0o755);
	await tool('/usr/bin/strip', ['-x', binary]);

	// Copy only the allowlisted SwiftPM resource bundle into Contents/Resources.
	const requiredBundles = ['KubaiIcons_KubaiIcons.bundle'];
	for (const bundleName of requiredBundles) {
		const srcBundle = path.join(builtBinDir, bundleName);
		await stat(srcBundle);
		await cp(srcBundle, path.join(resources, bundleName), {recursive: true});
	}

	// Include KubaiIcons MIT license notice in Contents/Resources/ThirdPartyNotices.
	const noticesDir = path.join(resources, 'ThirdPartyNotices');
	await mkdir(noticesDir, {recursive: true});
	const kubaiLicense = path.join(spmCachePath, 'checkouts/kubai-icons-swift/LICENSE');
	await cp(kubaiLicense, path.join(noticesDir, 'KubaiIcons-LICENSE.txt'));
	for (const directory of ['bin', 'src', 'native'])
		await cp(path.join(root, directory), path.join(app, directory), {recursive: true});
	await mkdir(path.join(app, 'extension'));
	for (const file of ['archive-rpc.mjs', 'manifest.json'])
		await cp(path.join(root, 'extension', file), path.join(app, 'extension', file));
	await mkdir(path.join(app, 'desktop'));
	await cp(path.join(root, 'desktop/bridge.mjs'), path.join(app, 'desktop/bridge.mjs'));
	await mkdir(path.join(app, 'scripts'));
	await cp(path.join(root, 'scripts/doctor.mjs'), path.join(app, 'scripts/doctor.mjs'));
	await writeFile(
		path.join(resources, 'extract-media.js'),
		`if (document.readyState === 'loading') return {ok: false, retry: true};
		if (document.querySelector('input[type=password]')?.getClientRects().length || /\\/(login|signin|sign_in)(\\/|$)/i.test(location.pathname)) {
		  return {ok: false, error: 'auth_required'};
		}
		try {
		  const media = (${extractPageMedia.toString()})({platform, expectedId});
		  return {ok: true, media, userAgent: navigator.userAgent};
		} catch (err) {
		  const code = typeof err?.code === 'string' ? err.code : 'no_formats';
		  return {ok: false, error: code, retry: code === 'browser_state_missing'};
		}`,
	);
	await writeFile(
		path.join(resources, 'capture-post.js'),
		`if(document.readyState==='loading') return {type:'unsupported',reason:'source_not_ready'};
		if (document.querySelector('input[type=password]')?.getClientRects().length || /\\/(login|signin|sign_in)(\\/|$)/i.test(location.pathname)) return {type:'unsupported',reason:'auth_required'};
		let capture = (${captureArchivePage.toString()})(true);
		const hostname=location.hostname.replace(/^www[.]/,'');
		if (['threads.net','threads.com','instagram.com','kuaishou.com'].includes(hostname)
		  && (capture.type==='unsupported' || capture.entry?.platform==='web')) {
		  capture=(${captureSocialPost.toString()})();
		}
		return JSON.stringify(capture).length<=40*1024*1024?capture:{type:'unsupported',reason:'too_large'};`,
	);
	// The built-in browser's side column runs the extension's page readers in the open page.
	// The body receives `action` and `input` and returns JSON text.
	function findFavoritesUrl() {
		const host = location.hostname.replace(/^www\./, '');
		if (host === 'xiaohongshu.com' || host === 'rednote.com') {
			const unwrap = (v) => (v && v.__v_isRef === true ? v.value : v);
			const app =
				document.querySelector('[data-v-app]')?.__vue_app__ ??
				document.querySelector('#app')?.__vue_app__;
			const liveUser = unwrap(app?.config?.globalProperties?.$pinia?.state?.value?.user);
			const initUser = unwrap(window.__INITIAL_STATE__?.user);
			const liveInfo = unwrap(liveUser?.userInfo);
			const initInfo = unwrap(initUser?.userInfo);
			const guest =
				liveInfo?.guest === true || (liveInfo?.guest === undefined && initInfo?.guest === true);
			let uid = guest
				? ''
				: liveInfo?.userId ||
					initInfo?.userId ||
					unwrap(initUser?.userPageData)?.basicInfo?.userId ||
					'';
			if (!uid) {
				for (const a of document.querySelectorAll('a[href*="/user/profile/"]')) {
					const m = /\/user\/profile\/([a-f0-9]{16,32})/i.exec(a.getAttribute('href') || '');
					if (m) {
						uid = m[1];
						break;
					}
				}
			}
			if (uid) return {url: location.origin + '/user/profile/' + uid + '?tab=fav&subTab=note'};
			return {url: null};
		}
		if (location.hostname === 'space.bilibili.com') {
			const m = /^\/(\d+)(?:\/.*)?$/.exec(location.pathname);
			if (m && !/^\/\d+\/favlist\/?$/.test(location.pathname)) {
				return {url: 'https://space.bilibili.com/' + m[1] + '/favlist'};
			}
			return {url: null};
		}
		if (host === 'instagram.com') {
			const saved = document.querySelector('a[href$="/saved/"]');
			if (saved?.href) return {url: saved.href};
			for (const a of document.querySelectorAll('nav a[href^="/"], a[role="link"][href^="/"]')) {
				const href = a.getAttribute('href') || '';
				if (
					/^\/[a-zA-Z0-9._]{2,40}\/$/.test(href) &&
					!/^\/(explore|reels|direct|accounts|stories)\/$/.test(href) &&
					a.querySelector('img')
				) {
					return {url: location.origin + href + 'saved/'};
				}
			}
			return {url: null};
		}
		if (host === 'tiktok.com') {
			const prof = document.querySelector('a[data-e2e="nav-profile"][href*="/@"], a[href^="/@"]');
			if (prof?.href) return {url: prof.href};
			return {url: null};
		}
		return {url: null};
	}
	const tools = {
		captureArchivePage,
		captureSocialCollection,
		captureSocialPost,
		advanceArchivePage,
		readBilibiliCollectionPage,
		discoverArchiveMedia,
		readPostPage,
		isCollectionRoute,
		findFavoritesUrl,
	};
	await writeFile(
		path.join(resources, 'page-tools.js'),
		`const tools = {${Object.entries(tools)
			.map(([name, fn]) => JSON.stringify(name) + ': ' + fn.toString())
			.join(',\n')}};
		const run = async () => {
			if (action === 'capture') {
				const u = new URL(location.href);
				let snap = tools.isCollectionRoute(u) ? tools.captureSocialCollection() : tools.captureArchivePage(false);
				const social = ['www.kuaishou.com','kuaishou.com','www.threads.com','threads.com','www.threads.net','threads.net','www.instagram.com','instagram.com'];
				if (snap.type === 'unsupported' && snap.reason === 'unsupported_page' && social.includes(u.hostname))
					snap = tools.captureSocialPost();
				if (snap.type === 'folders' && snap.provider === 'bilibili')
					return tools.readBilibiliCollectionPage(null, 1, snap.ownerId);
				if (snap.type === 'collection' && snap.provider === 'bilibili')
					return {...(await tools.readBilibiliCollectionPage(snap.folder.id, 1)), provider: 'bilibili'};
				return snap;
			}
			if (action === 'advance') return tools.advanceArchivePage(input.fromTop === true);
			if (action === 'bilibili') return tools.readBilibiliCollectionPage(input.folderId, input.page);
			if (action === 'media') {
				if (window.__fetchySniffer && typeof window.__fetchySniffer.list === 'function') {
					return {items: window.__fetchySniffer.list()};
				}
				return tools.discoverArchiveMedia();
			}
			if (action === 'findFavorites') return tools.findFavoritesUrl();
			if (action === 'readPost') return tools.readPostPage(input.url, input.maxBytes);
			return {error: 'unknown_action'};
		};
		return JSON.stringify(await run());`,
	);
	await writeFile(
		path.join(resources, 'media-sniffer.js'),
		`(${installMediaSniffer.toString()})();\n`,
	);
	await writeFile(
		path.join(resources, 'browser-compat.js'),
		`(${installBrowserCompat.toString()})();\n`,
	);
	await cp(path.join(root, 'package.json'), path.join(app, 'package.json'));
	for (const executableScript of ['bin/fetchy.mjs', 'native/daemon.mjs', 'native/install.mjs']) {
		await chmod(path.join(app, executableScript), 0o755);
	}
	const bundleRuntime = process.argv.includes('--bundle-runtime');
	const runtimeDir = argValue('--runtime-dir') || process.env.FETCHY_BUNDLE_RUNTIME_DIR || null;
	if (bundleRuntime) {
		await stageBundledRuntime(path.join(resources, 'bin'), runtimeDir);
	}
	const portable = process.argv.includes('--portable') || bundleRuntime;
	const binaries = portable
		? []
		: [
				process.execPath,
				findExecutable(ytDlpCommand()),
				findExecutable('ffmpeg'),
				findExecutable('ffprobe'),
			].filter(Boolean);
	const searchPath = [
		...new Set([
			...(portable
				? []
				: [path.join(os.homedir(), 'Library/Application Support/Fetchy/runtime/bin')]),
			...binaries.map((file) => path.dirname(file)),
			'/opt/homebrew/bin',
			'/usr/local/bin',
			'/usr/bin',
			'/bin',
		]),
	].join(path.delimiter);
	await writeFile(
		path.join(resources, 'tools.json'),
		JSON.stringify({
			...(bundleRuntime ? {bundledBin: 'bin'} : {}),
			node: portable ? undefined : process.execPath,
			path: searchPath,
		}),
	);
	const brandIcns = path.join(root, 'assets/brand/Fetchy.icns');
	const hasBrandIcns = await stat(brandIcns).then(
		(info) => info.size > 0,
		() => false,
	);
	if (!hasBrandIcns) {
		await tool(process.execPath, [path.join(root, 'scripts/build-brand.mjs')]);
	}
	await cp(brandIcns, path.join(resources, 'Fetchy.icns'));
	const brandCredits = path.join(root, 'assets/brand/Credits.html');
	await cp(brandCredits, path.join(resources, 'Credits.html'));
	await writeFile(
		path.join(contents, 'Info.plist'),
		`<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
	<key>CFBundleIdentifier</key>
	<string>app.fetchy.desktop</string>
	<key>CFBundleName</key>
	<string>Fetchy</string>
	<key>CFBundleDisplayName</key>
	<string>Fetchy</string>
	<key>CFBundleExecutable</key>
	<string>Fetchy</string>
	<key>CFBundleIconFile</key>
	<string>Fetchy.icns</string>
	<key>CFBundlePackageType</key>
	<string>APPL</string>
	<key>CFBundleShortVersionString</key>
	<string>${version}</string>
	<key>CFBundleVersion</key>
	<string>${version}</string>
	<key>CFBundleDevelopmentRegion</key>
	<string>zh_CN</string>
	<key>CFBundleLocalizations</key>
	<array>
		<string>zh_CN</string>
		<string>en</string>
	</array>
	<key>LSApplicationCategoryType</key>
	<string>public.app-category.utilities</string>
	<key>LSMinimumSystemVersion</key>
	<string>14.0</string>
	<key>NSHighResolutionCapable</key>
	<true/>
	<key>NSHumanReadableCopyright</key>
	<string>Copyright © 2026 Fetchy Contributors. AGPL-3.0-only.</string>
	<key>CFBundleURLTypes</key>
	<array>
		<dict>
			<key>CFBundleTypeRole</key>
			<string>Viewer</string>
			<key>CFBundleURLName</key>
			<string>app.fetchy.desktop.url</string>
			<key>CFBundleURLSchemes</key>
			<array>
				<string>fetchy</string>
			</array>
		</dict>
	</array>
	<key>UTExportedTypeDeclarations</key>
	<array>
		<dict>
			<key>UTTypeIdentifier</key>
			<string>app.fetchy.desktop.work-keys</string>
			<key>UTTypeDescription</key>
			<string>Fetchy Library Selection</string>
			<key>UTTypeConformsTo</key>
			<array>
				<string>public.data</string>
			</array>
		</dict>
	</array>
</dict>
</plist>
`,
	);
	await tool('/usr/bin/codesign', ['--force', '--sign', '-', bundle]);
	const destination = path.join(dist, 'Fetchy.app');
	const previous = path.join(staging, 'previous.app');
	const exists = await stat(destination).then(
		() => true,
		(error) => {
			if (error.code === 'ENOENT') return false;
			throw error;
		},
	);
	if (exists) await rename(destination, previous);
	try {
		await rename(bundle, destination);
	} catch (error) {
		if (exists) await rename(previous, destination);
		throw error;
	}
	console.log(destination);
} finally {
	await rm(staging, {recursive: true, force: true});
}
