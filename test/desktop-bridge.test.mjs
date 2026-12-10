import test from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {mkdir, mkdtemp, realpath, rm, stat} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {startServer} from '../native/server.mjs';
import {spawn} from 'node:child_process';

const bridgeScript = fileURLToPath(new URL('../desktop/bridge.mjs', import.meta.url));

async function sandbox(t) {
	const dir = await realpath(await mkdtemp(path.join(tmpdir(), 'fy-bridge-')));
	t.after(() => rm(dir, {recursive: true, force: true}));
	return dir;
}

function runBridge(args, env) {
	return new Promise((resolve, reject) => {
		const child = spawn(process.execPath, [bridgeScript, ...args], {
			env: {...process.env, ...env},
			stdio: ['ignore', 'pipe', 'pipe'],
		});
		let stdout = '';
		let stderr = '';
		const timer = setTimeout(() => {
			child.kill('SIGKILL');
			reject(new Error('bridge.mjs timed out'));
		}, 10_000);
		child.stdout.on('data', (chunk) => {
			stdout += chunk.toString('utf8');
		});
		child.stderr.on('data', (chunk) => {
			stderr += chunk.toString('utf8');
		});
		child.on('error', (err) => {
			clearTimeout(timer);
			reject(err);
		});
		child.on('close', (code) => {
			clearTimeout(timer);
			resolve({code, stdout, stderr});
		});
	});
}

test('bridge.mjs site command runs locally without spawning or connecting to the daemon', async (t) => {
	const dir = await sandbox(t);
	const res = await runBridge(['site', 'https://www.bilibili.com/video/BV1xx411c7mD'], {
		FETCHY_DATA_DIR: dir,
	});
	assert.equal(res.code, 0, res.stderr);
	const payload = JSON.parse(res.stdout);
	assert.equal(payload.site, 'bilibili');
	assert.equal(payload.label, 'B站');
	assert.ok(Array.isArray(payload.hosts));
	assert.ok(payload.hosts.includes('bilibili.com'));
	// No daemon socket or lock should have been created by a purely local command.
	await assert.rejects(stat(path.join(dir, 'bridge.sock')), {code: 'ENOENT'});
	await assert.rejects(stat(path.join(dir, 'daemon.lock')), {code: 'ENOENT'});
});

test('bridge.mjs dispatches deps, settings, set-output-dir and search (with limit/sort) over daemon socket', async (t) => {
	const dir = await sandbox(t);
	const targetDir = path.join(dir, 'Downloads');
	await mkdir(targetDir, {recursive: true});

	const calls = [];
	const controller = Object.assign(new EventEmitter(), {
		snapshot: () => ({settings: {outputDir: targetDir}}),
		request: async (method, params) => {
			calls.push({method, params});
			switch (method) {
				case 'dependencies':
					return {
						node: {
							ok: true,
							available: true,
							path: process.execPath,
							version: process.version,
							required: '>=22.13.0',
						},
						ytdlp: {ok: true, available: true},
						ffmpeg: {ok: true, available: true},
						ffprobe: {ok: true, available: true},
					};
				case 'getSettings':
					return {outputDir: targetDir};
				case 'saveSettings':
					return {settings: {outputDir: params.outputDir}};
				case 'librarySearch':
					return {
						items: [{key: 'x:1', title: 'Sample', kind: 'post'}],
						hasMore: true,
						total: 65,
					};
				default:
					throw new Error('unexpected method: ' + method);
			}
		},
	});
	const server = await startServer(controller, path.join(dir, 'bridge.sock'));
	t.after(() => server.close());

	// 1. deps
	const depsRes = await runBridge(['deps'], {FETCHY_DATA_DIR: dir});
	assert.equal(depsRes.code, 0, depsRes.stderr);
	const deps = JSON.parse(depsRes.stdout);
	assert.equal(deps.node.ok, true);
	assert.equal(deps.node.required, '>=22.13.0');
	assert.equal(deps.ytdlp.ok, true);

	// 2. settings
	const settingsRes = await runBridge(['settings'], {FETCHY_DATA_DIR: dir});
	assert.equal(settingsRes.code, 0, settingsRes.stderr);
	assert.deepEqual(JSON.parse(settingsRes.stdout), {outputDir: targetDir});

	// 3. set-output-dir
	const newDir = path.join(dir, 'CustomOut');
	const saveRes = await runBridge(['set-output-dir', newDir], {FETCHY_DATA_DIR: dir});
	assert.equal(saveRes.code, 0, saveRes.stderr);
	assert.deepEqual(JSON.parse(saveRes.stdout), {settings: {outputDir: newDir}});

	// 4. set-output-dir with missing arg fails cleanly
	const badSave = await runBridge(['set-output-dir'], {FETCHY_DATA_DIR: dir});
	assert.equal(badSave.code, 1);
	assert.equal(JSON.parse(badSave.stderr).error.code, 'directory_invalid');

	// 5. search with optional limit & sort
	const searchRes = await runBridge(
		['search', 'hello', 'x', '', '', '50', 'post', '150', 'title'],
		{FETCHY_DATA_DIR: dir},
	);
	assert.equal(searchRes.code, 0, searchRes.stderr);
	const searchJson = JSON.parse(searchRes.stdout);
	assert.equal(searchJson.total, 65);
	assert.equal(searchJson.hasMore, true);
	assert.equal(searchJson.items.length, 1);

	// Verify exact RPC calls received by the daemon
	assert.deepEqual(
		calls.map((c) => c.method),
		['dependencies', 'getSettings', 'saveSettings', 'librarySearch'],
	);
	assert.equal(calls[2].params.outputDir, newDir);
	assert.deepEqual(calls[3].params, {
		filters: {query: 'hello', platform: 'x', folder: '', topic: '', kind: 'post'},
		offset: 50,
		limit: 150,
		sort: 'title',
		paginated: true,
	});
});
