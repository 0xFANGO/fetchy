#!/usr/bin/env node
// Reports which local dependencies the download core, CLI and desktop app can
// find, with an install hint for each missing one. Exit code 1 when a
// required tool is missing so it can gate setup scripts.
import {access, constants} from 'node:fs/promises';
import {homedir} from 'node:os';
import path from 'node:path';
import {manifestDirectories} from '../native/install-paths.mjs';
import {findExecutable, ytDlpCommand} from '../src/dependencies.mjs';
import {runProcess} from '../src/process.mjs';

const mac = process.platform === 'darwin';

async function tool(command, args = ['-version']) {
	const where = findExecutable(command);
	if (!where) return null;
	try {
		const result = await runProcess(where, args, {timeoutMs: 10_000, maxOutputBytes: 1 << 16});
		if (result.code !== 0) return {error: `${where}: version check failed`};
		const detail = result.stdout.split('\n')[0].trim().split(' ').slice(0, 3).join(' ');
		return detail ? {where, detail} : {error: `${where}: no version reported`};
	} catch (error) {
		return {
			error: `${where}: ${error.code === 'timeout' ? 'version check timed out' : 'cannot run'}`,
		};
	}
}

const hint = (brew, other) => (mac ? `brew install ${brew}` : other);

const checks = [
	{
		name: 'Node.js',
		required: true,
		async find() {
			const [major, minor] = process.versions.node.split('.').map(Number);
			const supported = major > 22 || (major === 22 && minor >= 13);
			return supported
				? {where: process.execPath, detail: `v${process.versions.node}`}
				: {error: `v${process.versions.node} found, 22.13.0+ required`};
		},
		hint: hint('node', 'https://nodejs.org/en/download'),
	},
	{
		name: 'yt-dlp',
		required: true,
		async find() {
			return tool(ytDlpCommand(), ['--version']);
		},
		hint: 'npm run deps:install',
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
		hint: 'ln -sf "$(pwd)/bin/fetchy.mjs" ~/.local/bin/fetchy  (or npm link)',
	},
	{
		name: 'Fetchy.app',
		required: false,
		async find() {
			if (!mac) return {where: 'n/a', detail: 'desktop app supports macOS only'};
			try {
				const {appBundle} = await import('../bin/desktop.mjs');
				const where = await appBundle();
				return {where, detail: 'shared WebKit session store'};
			} catch {
				return null;
			}
		},
		hint: 'npm run desktop:build',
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
		hint: 'npm run extension:build && npm run native:install -- --browser chrome',
	},
];

export async function runDoctor({json = false} = {}) {
	let failed = false;
	const report = [];
	for (const check of checks) {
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
			const mark = ok ? 'OK ' : check.required ? 'MISSING' : 'optional';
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

if (!globalThis.__FETCHY_DOCTOR_NO_AUTORUN__) {
	await runDoctor({json: process.argv.includes('--json')});
}
