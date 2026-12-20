#!/usr/bin/env node
// Reports which local dependencies the download core, CLI and desktop app can
// find, with an install hint for each missing one. Exit code 1 when a
// required tool is missing so it can gate setup scripts.
import {existsSync} from 'node:fs';
import {access, constants, readFile} from 'node:fs/promises';
import net from 'node:net';
import {homedir} from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {parseArgs} from 'node:util';
import {manifestDirectories} from '../native/install-paths.mjs';
import {bundledBinary, findExecutable, ytDlpCommand} from '../src/dependencies.mjs';
import {runProcess} from '../src/process.mjs';

const mac = process.platform === 'darwin';
const projectRoot = fileURLToPath(new URL('../', import.meta.url));

export const DOCTOR_HELP = `用法: fetchy doctor [--json] [-h|--help]

检查 Node.js、yt-dlp、FFmpeg、ffprobe、桌面端应用、托管运行时与后台服务状态。

选项:
  --json       输出结构化 JSON 诊断报告
  -h, --help   显示此帮助`;

function isInsideCheckout(cwd = process.cwd(), scriptRoot = projectRoot) {
	try {
		const resolvedCwd = path.resolve(cwd);
		const resolvedRoot = path.resolve(scriptRoot);
		return (
			resolvedCwd === resolvedRoot ||
			existsSync(path.join(resolvedCwd, 'scripts', 'install-deps.mjs'))
		);
	} catch {
		return false;
	}
}

function resolveDataDir() {
	const override = process.env.FETCHY_DATA_DIR?.trim();
	if (override) return path.resolve(override);
	if (mac) return path.join(homedir(), 'Library', 'Application Support', 'Fetchy');
	return path.join(homedir(), '.local', 'share', 'fetchy');
}

async function isExecutable(candidate) {
	if (!candidate || typeof candidate !== 'string') return false;
	try {
		await access(candidate, constants.X_OK);
		return true;
	} catch {
		return false;
	}
}

async function discoverAppBundles() {
	if (!mac) return [];
	const explicit = process.env.FETCHY_DESKTOP_APP?.trim();
	const packaged = path.resolve(projectRoot, '../../..');
	const candidates = explicit
		? [explicit]
		: [
				packaged.endsWith('.app') ? packaged : null,
				'/Applications/Fetchy.app',
				path.join(homedir(), 'Applications/Fetchy.app'),
				path.join(projectRoot, 'dist/Fetchy.app'),
			].filter(Boolean);
	const seen = new Set();
	const found = [];
	for (const candidate of candidates) {
		const resolved = path.resolve(candidate);
		if (seen.has(resolved)) continue;
		seen.add(resolved);
		if (await isExecutable(path.join(resolved, 'Contents/MacOS/Fetchy'))) {
			found.push(resolved);
		}
	}
	return found;
}

async function readJsonSafe(filepath) {
	try {
		return JSON.parse(await readFile(filepath, 'utf8'));
	} catch {
		return null;
	}
}

async function readCurrentVersion() {
	const pkg = await readJsonSafe(path.join(projectRoot, 'package.json'));
	return typeof pkg?.version === 'string' && pkg.version ? pkg.version : null;
}

async function runtimeSearchDirs() {
	const dirs = [];
	const bundles = await discoverAppBundles();
	for (const bundle of bundles) {
		const bundledBin = path.join(bundle, 'Contents', 'Resources', 'bin');
		if (existsSync(bundledBin)) dirs.push({dir: bundledBin, source: 'bundled'});
	}
	const managedBin = path.join(resolveDataDir(), 'runtime', 'bin');
	if (existsSync(managedBin)) dirs.push({dir: managedBin, source: 'managed'});
	return dirs;
}

async function resolveToolCandidate(command, {isYtDlp = false} = {}) {
	if (isYtDlp && process.env.FETCHY_YT_DLP_PATH) {
		const explicit = findExecutable(process.env.FETCHY_YT_DLP_PATH);
		if (explicit) return {where: explicit, source: null};
	}
	const primary = findExecutable(
		isYtDlp
			? ytDlpCommand({root: projectRoot})
			: (bundledBinary(command, {root: projectRoot}) ?? command),
	);
	if (primary) {
		const source = primary.includes(
			`${path.sep}Contents${path.sep}Resources${path.sep}bin${path.sep}`,
		)
			? 'bundled'
			: primary.includes(`${path.sep}runtime${path.sep}bin${path.sep}`)
				? 'managed'
				: null;
		return {where: primary, source};
	}
	const names = isYtDlp ? ['yt-dlp', 'yt-dlp_macos'] : [command];
	for (const {dir, source} of await runtimeSearchDirs()) {
		for (const name of names) {
			const candidate = findExecutable(path.join(dir, name));
			if (candidate) return {where: candidate, source};
		}
	}
	return null;
}

async function tool(command, args = ['-version'], {isYtDlp = false} = {}) {
	const located = await resolveToolCandidate(command, {isYtDlp});
	if (!located) return null;
	const {where, source} = located;
	try {
		// PyInstaller onefile builds (yt-dlp_macos) take ~15s to unpack on cold macOS launches.
		const result = await runProcess(where, args, {timeoutMs: 30_000, maxOutputBytes: 1 << 16});
		if (result.code !== 0) return {error: `${where}: version check failed`};
		const versionText = result.stdout.split('\n')[0].trim().split(' ').slice(0, 3).join(' ');
		if (!versionText) return {error: `${where}: no version reported`};
		const sourceTag =
			source === 'bundled'
				? ' (Fetchy.app bundled)'
				: source === 'managed'
					? ' (Fetchy app runtime)'
					: '';
		return {where, detail: `${versionText}${sourceTag}`};
	} catch (error) {
		return {
			error: `${where}: ${error.code === 'timeout' ? 'version check timed out' : 'cannot run'}`,
		};
	}
}

function encodeNativeFrame(message) {
	const body = Buffer.from(JSON.stringify(message), 'utf8');
	const frame = Buffer.allocUnsafe(body.length + 4);
	frame.writeUInt32LE(body.length, 0);
	body.copy(frame, 4);
	return frame;
}

function queryDaemonSocket(socketPath, timeoutMs = 1200) {
	return new Promise((resolve) => {
		if (!existsSync(socketPath)) {
			resolve(null);
			return;
		}
		const socket = net.createConnection(socketPath);
		let pending = Buffer.alloc(0);
		let triedHello = false;
		let done = false;
		const finish = (val) => {
			if (done) return;
			done = true;
			clearTimeout(timer);
			try {
				socket.destroy();
			} catch {}
			resolve(val);
		};
		const timer = setTimeout(() => finish(null), timeoutMs);
		socket.on('error', () => finish(null));
		socket.on('connect', () => {
			try {
				socket.write(encodeNativeFrame({id: 'doctor-status', method: 'status', params: {}}));
			} catch {
				finish(null);
			}
		});
		socket.on('data', (chunk) => {
			pending = Buffer.concat([pending, chunk]);
			while (pending.length >= 4) {
				const size = pending.readUInt32LE(0);
				if (size === 0 || size > 512 * 1024) {
					finish(null);
					return;
				}
				if (pending.length < size + 4) break;
				let msg;
				try {
					msg = JSON.parse(pending.subarray(4, size + 4).toString('utf8'));
				} catch {
					finish(null);
					return;
				}
				pending = pending.subarray(size + 4);
				if (msg?.id === 'doctor-status') {
					if (msg.ok && msg.result) {
						finish(msg.result);
						return;
					}
					if (!triedHello) {
						triedHello = true;
						try {
							socket.write(encodeNativeFrame({id: 'doctor-hello', method: 'hello', params: {}}));
						} catch {
							finish(null);
						}
						return;
					}
					finish(null);
					return;
				}
				if (msg?.id === 'doctor-hello') {
					finish(msg.ok && msg.result ? msg.result : null);
					return;
				}
			}
		});
	});
}

async function inspectDaemonAndRuntime() {
	const dataDir = resolveDataDir();
	const issues = [];
	const notes = [];
	const whereParts = [];

	const bundles = await discoverAppBundles();
	for (const bundle of bundles) {
		const bundledBin = path.join(bundle, 'Contents', 'Resources', 'bin');
		const foundBins = ['node', 'yt-dlp', 'yt-dlp_macos', 'ffmpeg', 'ffprobe'].filter((n) =>
			Boolean(findExecutable(path.join(bundledBin, n))),
		);
		if (foundBins.length) {
			whereParts.push(bundledBin);
			notes.push(`bundled: ${foundBins.join(', ')}`);
		}
	}

	const managedBin = path.join(dataDir, 'runtime', 'bin');
	const managedBins = ['node', 'yt-dlp', 'yt-dlp_macos', 'ffmpeg', 'ffprobe'].filter((n) =>
		Boolean(findExecutable(path.join(managedBin, n))),
	);
	if (managedBins.length) {
		whereParts.push(managedBin);
		notes.push(`app runtime: ${managedBins.join(', ')}`);
	}

	const runtimeFile = path.join(dataDir, 'runtime.json');
	if (existsSync(runtimeFile)) {
		const runtime = await readJsonSafe(runtimeFile);
		if (!runtime || typeof runtime !== 'object') {
			issues.push(`${runtimeFile}: invalid JSON`);
		} else if (typeof runtime.nodePath === 'string' && runtime.nodePath) {
			if (!findExecutable(runtime.nodePath)) {
				issues.push(`stale runtime.json nodePath missing on disk: ${runtime.nodePath}`);
			} else {
				notes.push(`runtime.json node: ${runtime.nodePath}`);
			}
		}
	}

	const currentVersion = await readCurrentVersion();
	const lockDir = path.join(dataDir, 'daemon.lock');
	const socketPath = path.join(dataDir, 'bridge.sock');
	let daemonVersion = null;
	let daemonPid = null;
	let daemonAlive = false;

	if (existsSync(lockDir)) {
		const pidRaw = await readFile(path.join(lockDir, 'pid'), 'utf8').catch(() => '');
		const pid = Number(pidRaw.trim());
		if (Number.isSafeInteger(pid) && pid > 1) {
			try {
				process.kill(pid, 0);
				daemonAlive = true;
				daemonPid = pid;
			} catch {}
		}
		const owner = await readJsonSafe(path.join(lockDir, 'owner.json'));
		if (typeof owner?.version === 'string') daemonVersion = owner.version;
		if (daemonAlive && typeof owner?.scriptPath === 'string' && !existsSync(owner.scriptPath)) {
			issues.push(`running daemon scriptPath missing on disk: ${owner.scriptPath}`);
		}
	}

	const rpcStatus = await queryDaemonSocket(socketPath);
	if (rpcStatus) {
		daemonAlive = true;
		if (typeof rpcStatus.version === 'string') daemonVersion = rpcStatus.version;
		if (Number.isSafeInteger(rpcStatus.pid)) daemonPid = rpcStatus.pid;
		if (typeof rpcStatus.scriptPath === 'string' && !existsSync(rpcStatus.scriptPath)) {
			issues.push(`running daemon scriptPath missing on disk: ${rpcStatus.scriptPath}`);
		}
	}

	if (daemonAlive) {
		if (currentVersion && daemonVersion && daemonVersion !== currentVersion) {
			issues.push(
				`stale running daemon v${daemonVersion}${daemonPid ? ` (pid ${daemonPid})` : ''}, current is v${currentVersion}`,
			);
		} else {
			notes.push(
				`daemon: running${daemonVersion ? ` v${daemonVersion}` : ''}${daemonPid ? ` (pid ${daemonPid})` : ''}`,
			);
		}
	}

	if (issues.length) {
		return {error: issues.join('; ')};
	}
	if (!whereParts.length && !notes.length) {
		return {where: dataDir, detail: 'on-demand runtime (daemon idle)'};
	}
	return {
		where: whereParts[0] ?? dataDir,
		detail: notes.join(' · '),
	};
}

const hint = (brew, other) => (mac ? `brew install ${brew}` : other);

function buildChecks() {
	const inCheckout = isInsideCheckout();
	return [
		{
			name: 'Node.js',
			required: true,
			async find() {
				const [major, minor] = process.versions.node.split('.').map(Number);
				const supported = major > 22 || (major === 22 && minor >= 13);
				if (!supported) {
					return {
						error: `v${process.versions.node} found, Node.js 26 LTS recommended (>=22.13.0 required)`,
					};
				}
				const detail =
					major >= 26
						? `v${process.versions.node}`
						: `v${process.versions.node} (compatible; Node.js 26 LTS recommended)`;
				return {where: process.execPath, detail};
			},
			hint: hint('node', 'https://nodejs.org/en/download'),
		},
		{
			name: 'yt-dlp',
			required: true,
			async find() {
				return tool('yt-dlp', ['--version'], {isYtDlp: true});
			},
			hint: inCheckout
				? 'npm run deps:install (or brew install yt-dlp)'
				: mac
					? 'brew install yt-dlp (or install in Fetchy.app → Settings)'
					: 'python3 -m pip install -U yt-dlp',
		},
		{
			name: 'FFmpeg',
			required: true,
			async find() {
				return tool('ffmpeg');
			},
			hint: hint('ffmpeg', 'https://ffmpeg.org/download.html'),
		},
		{
			name: 'ffprobe',
			required: true,
			async find() {
				return tool('ffprobe');
			},
			hint: hint('ffmpeg', 'ships with FFmpeg'),
		},
		{
			name: 'Fetchy CLI',
			required: false,
			async find() {
				const where = findExecutable('fetchy');
				return where ? {where, detail: 'on PATH'} : null;
			},
			hint: inCheckout
				? 'ln -sf "$(pwd)/bin/fetchy.mjs" ~/.local/bin/fetchy  (or npm link)'
				: 'Open Fetchy.app → Settings → Install CLI (or symlink fetchy to ~/.local/bin/fetchy)',
		},
		{
			name: 'Fetchy.app',
			required: false,
			async find() {
				if (!mac) return {where: 'n/a', detail: 'desktop app supports macOS only'};
				const bundles = await discoverAppBundles();
				if (!bundles.length) return null;
				const primary = bundles[0];
				const extras = bundles.slice(1);
				const bundledBin = path.join(primary, 'Contents', 'Resources', 'bin');
				const hasBundledRuntime = existsSync(bundledBin);
				const details = ['shared WebKit session store'];
				if (hasBundledRuntime) details.push('bundled runtime');
				if (extras.length) details.push(`also found: ${extras.join(', ')}`);
				return {where: primary, detail: details.join(' · ')};
			},
			hint: inCheckout
				? 'npm run desktop:build (or install Fetchy.dmg to /Applications)'
				: 'Download Fetchy.dmg from https://github.com/0xFANGO/fetchy/releases and drag to /Applications',
		},
		{
			name: 'Runtime',
			required: false,
			async find() {
				return inspectDaemonAndRuntime();
			},
			hint: inCheckout
				? 'Restart Fetchy.app / background daemon or re-run npm run native:install'
				: 'Open Fetchy.app → Settings to refresh runtime and restart background service',
		},
		{
			name: 'Browsers',
			required: false,
			async find() {
				try {
					const {detectLocalBrowsers, getCookieSource} = await import('../bin/accounts.mjs');
					const [source, browsers] = await Promise.all([getCookieSource(), detectLocalBrowsers()]);
					const sourceText = source.browser
						? `default: ${source.label} (${source.browser})${source.fromEnv ? ' [env]' : ''}`
						: 'default: Fetchy desktop WebKit';
					if (!browsers.length)
						return {where: sourceText, detail: 'no local browser profiles detected'};
					const list = browsers
						.map((b) => (b.defaultProfile ? `${b.id} (${b.defaultProfile})` : b.id))
						.join(', ');
					return {where: list, detail: sourceText};
				} catch {
					return null;
				}
			},
			hint: 'fetchy auth use <browser> or fetchy auth import all --from <browser>',
		},
		{
			name: 'Native host',
			required: false,
			async find() {
				if (!mac) return {where: 'n/a', detail: 'installer supports macOS only'};
				for (const directory of manifestDirectories('all', homedir())) {
					const manifest = path.join(directory, 'com.fetchy.video_downloader.json');
					try {
						await access(manifest, constants.R_OK);
						return {where: manifest, detail: 'registered'};
					} catch {}
				}
				return null;
			},
			hint: inCheckout
				? 'npm run extension:build && npm run native:install -- --browser chrome'
				: 'Open Fetchy.app → Settings → Connect Chrome / Ego Lite Extension',
		},
	];
}

export async function runDoctor({json = false} = {}) {
	let failed = false;
	const report = [];
	for (const check of buildChecks()) {
		const found = await check.find();
		const ok = Boolean(found && !found.error);
		if (!ok && check.required) failed = true;
		report.push({
			name: check.name,
			required: check.required,
			ok,
			where: ok ? found.where : null,
			detail: ok ? (found.detail ?? null) : null,
			error: found?.error ?? null,
			hint: ok ? null : check.hint,
		});
		if (!json) {
			const mark = ok ? 'OK ' : check.required ? 'MISSING' : found?.error ? 'WARN' : 'optional';
			console.log(
				`${mark.padEnd(8)} ${check.name.padEnd(12)} ${ok ? found.where : (found?.error ?? '')}`,
			);
			if (ok && found.detail) console.log(`${''.padEnd(21)}${found.detail}`);
			if (!ok) console.log(`${''.padEnd(21)}→ ${check.hint}`);
		}
	}
	if (json) {
		console.log(JSON.stringify({ok: !failed, checks: report}, null, 2));
	} else {
		console.log(
			failed
				? '\nInstall the missing tools above, then run `fetchy doctor` again.'
				: '\nAll required tools found.',
		);
	}
	process.exitCode = failed ? 1 : 0;
	return {ok: !failed, checks: report};
}

export async function runDoctorCli(args = process.argv.slice(2)) {
	const {values, positionals} = parseArgs({
		args,
		allowPositionals: true,
		strict: true,
		options: {
			json: {type: 'boolean'},
			help: {type: 'boolean', short: 'h'},
		},
	});
	if (values.help) {
		console.log(DOCTOR_HELP);
		return null;
	}
	if (positionals.length) {
		throw Object.assign(new Error('fetchy doctor 不接受位置参数，请加 --help 查看用法。'), {
			code: 'invalid_arguments',
		});
	}
	return runDoctor({json: Boolean(values.json)});
}

if (!globalThis.__FETCHY_DOCTOR_NO_AUTORUN__) {
	await runDoctorCli(process.argv.slice(2));
}
