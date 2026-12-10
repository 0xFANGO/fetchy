import test from 'node:test';
import assert from 'node:assert/strict';
import {EventEmitter} from 'node:events';
import {chmod, mkdir, mkdtemp, readFile, realpath, rm, stat, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {startServer} from '../native/server.mjs';
import {EngineError, runProcess} from '../src/process.mjs';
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

test('bridge.mjs dispatches status and shutdown RPCs cleanly', async (t) => {
	const dir = await sandbox(t);
	const calls = [];
	const controller = Object.assign(new EventEmitter(), {
		snapshot: () => ({settings: {}}),
		request: async (method, params) => {
			calls.push({method, params});
			if (method === 'status') {
				return {version: '0.4.0', pid: process.pid, scriptPath: '/app/daemon.mjs', activeTasks: 0};
			}
			if (method === 'shutdown') {
				return {ok: true, forced: params?.force === true};
			}
			throw new Error('unexpected method: ' + method);
		},
	});
	const server = await startServer(controller, path.join(dir, 'bridge.sock'));
	t.after(() => server.close());

	const statusRes = await runBridge(['status'], {FETCHY_DATA_DIR: dir});
	assert.equal(statusRes.code, 0, statusRes.stderr);
	assert.equal(JSON.parse(statusRes.stdout).version, '0.4.0');

	const shutdownRes = await runBridge(['shutdown'], {FETCHY_DATA_DIR: dir});
	assert.equal(shutdownRes.code, 0, shutdownRes.stderr);
	assert.deepEqual(JSON.parse(shutdownRes.stdout), {ok: true, forced: false});

	const forceRes = await runBridge(['shutdown', '--force'], {FETCHY_DATA_DIR: dir});
	assert.equal(forceRes.code, 0, forceRes.stderr);
	assert.deepEqual(JSON.parse(forceRes.stdout), {ok: true, forced: true});

	assert.deepEqual(calls, [
		{method: 'status', params: {}},
		{method: 'shutdown', params: {}},
		{method: 'shutdown', params: {force: true}},
	]);
});

test(
	'Swift desktop runtime repairs stale runtime.json, orders search paths, guards RedNote hosts, and auto-upgrades stale idle daemons',
	{skip: process.platform !== 'darwin'},
	async (t) => {
		const dir = await sandbox(t);
		const bundledRes = path.join(dir, 'FakeApp.app/Contents/Resources');
		const bundledBin = path.join(bundledRes, 'bin');
		const managedBin = path.join(dir, 'data/runtime/bin');
		const dataDir = path.join(dir, 'data');
		await mkdir(bundledBin, {recursive: true});
		await mkdir(managedBin, {recursive: true});

		// Create executable stubs in bundledBin & managedBin to verify 1 -> 2 priority order
		const stubScript = '#!/bin/sh\necho "v22.24.0"\n';
		await writeFile(path.join(bundledBin, 'yt-dlp'), '#!/bin/sh\necho "2026.12.06"\n');
		await chmod(path.join(bundledBin, 'yt-dlp'), 0o755);
		await writeFile(path.join(managedBin, 'yt-dlp'), '#!/bin/sh\necho "2025.01.01"\n');
		await chmod(path.join(managedBin, 'yt-dlp'), 0o755);
		await writeFile(path.join(managedBin, 'ffmpeg'), '#!/bin/sh\necho "ffmpeg version 6.0"\n');
		await chmod(path.join(managedBin, 'ffmpeg'), 0o755);
		await writeFile(path.join(bundledBin, 'node'), stubScript);
		await chmod(path.join(bundledBin, 'node'), 0o755);
		await writeFile(
			path.join(bundledRes, 'tools.json'),
			JSON.stringify({bundledBin: 'bin', path: '/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin'}),
		);

		// Seed a stale runtime.json pointing to deleted binaries
		const runtimeJsonPath = path.join(dataDir, 'runtime.json');
		await writeFile(
			runtimeJsonPath,
			JSON.stringify({
				extensionId: 'abcdefghijklmnopabcdefghijklmnop',
				nodePath: path.join(dir, 'deleted-cellar/bin/node'),
				path: '/usr/bin:/bin',
				engineOptions: {
					ytDlpPath: path.join(dir, 'deleted-cellar/bin/yt-dlp'),
					ffmpegLocation: path.join(dir, 'deleted-cellar/bin/ffmpeg'),
				},
			}),
			{mode: 0o600},
		);

		// Start a mock stale daemon (version 0.1.0 vs expectedscript mismatch) on bridge.sock
		const rpcLog = [];
		let server = await startServer(
			Object.assign(new EventEmitter(), {
				snapshot: () => ({settings: {}}),
				request: async (method) => {
					rpcLog.push(method);
					if (method === 'status') {
						return {
							version: '0.1.0',
							pid: 999999,
							scriptPath: '/old/Fetchy.app/Contents/Resources/app/native/daemon.mjs',
							activeTasks: 0,
						};
					}
					if (method === 'shutdown') {
						setImmediate(() => {
							void server?.close();
							server = null;
						});
						return {ok: true};
					}
					throw new EngineError('invalid_request', 'unexpected');
				},
			}),
			path.join(dataDir, 'bridge.sock'),
		);
		t.after(async () => {
			if (server) await server.close();
		});

		const appContents = path.join(dir, 'FakeApp.app/Contents');
		const macosDir = path.join(appContents, 'MacOS');
		await mkdir(macosDir, {recursive: true});
		await writeFile(
			path.join(appContents, 'Info.plist'),
			`<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleIdentifier</key><string>app.fetchy.test-harness</string>
  <key>CFBundleExecutable</key><string>harness</string>
  <key>CFBundleShortVersionString</key><string>0.4.0</string>
</dict>
</plist>`,
		);

		const harnessPath = path.join(dir, 'harness.swift');
		const binaryPath = path.join(macosDir, 'harness');
		await writeFile(
			harnessPath,
			`import Foundation

var dataDirectoryOverride: String? = CommandLine.arguments[1]
let fakeResources = URL(fileURLWithPath: CommandLine.arguments[2], isDirectory: true)

struct FetchyFailure: LocalizedError {
  let text: String
  let code: String?
  init(text: String, code: String? = nil) { self.text = text; self.code = code }
  var errorDescription: String? { text }
}

struct NodeRuntimeInfo: Sendable, Equatable {
  let path: String
  let version: String
  let isSupported: Bool
  let enrichedPath: String
}

final class NodeRuntimeResolver: @unchecked Sendable {
  static let shared = NodeRuntimeResolver()
  func invalidate() {}
  func peekCached() -> NodeRuntimeInfo? { nil }
  func resolve(resources: URL? = Bundle.main.resourceURL) throws -> NodeRuntimeInfo {
    let dirs = RuntimePaths.orderedSearchDirectories(resources: resources ?? fakeResources)
    guard let nodePath = RuntimePaths.findExecutable(named: "node", resources: resources ?? fakeResources) else {
      throw FetchyFailure(text: "missing node", code: "dependency_missing")
    }
    return NodeRuntimeInfo(
      path: nodePath, version: "v22.24.0", isSupported: true,
      enrichedPath: dirs.joined(separator: ":"))
  }
}

struct DependencyStatus: Equatable {
  let node: DiscoveredToolInfo
  let ytdlp: DiscoveredToolInfo
  let ffmpeg: DiscoveredToolInfo
  let ffprobe: DiscoveredToolInfo
}

final class Counter: @unchecked Sendable {
  var count = 0
}

@main struct Harness {
  static func main() async throws {
    // 1. Xiaohongshu domestic vs RedNote guard checks
    precondition(XiaohongshuLogin.domesticLoginURLString == "https://www.xiaohongshu.com/login")
    precondition(XiaohongshuLogin.isDomesticHost("www.xiaohongshu.com"))
    precondition(XiaohongshuLogin.isDomesticHost("m.xiaohongshu.com"))
    precondition(XiaohongshuLogin.isDomesticHost("xhslink.com"))
    precondition(!XiaohongshuLogin.isDomesticHost("www.rednote.com"))
    precondition(XiaohongshuLogin.isRednoteHost("rednote.com"))
    precondition(XiaohongshuLogin.isRednoteHost("www.rednote.com"))
    precondition(!XiaohongshuLogin.isRednoteHost("rednote.com.example.org"))
    precondition(XiaohongshuLogin.isDomesticLoginURL(URL(string: "https://www.xiaohongshu.com/login?redirectPath=/explore")))

    // 2. Priority search order: bundled Contents/Resources/bin beats managed runtime/bin
    let ytdlpFound = RuntimePaths.findExecutable(named: "yt-dlp", resources: fakeResources)
    precondition(ytdlpFound == fakeResources.appendingPathComponent("bin/yt-dlp").path)
    let ffmpegFound = RuntimePaths.findExecutable(named: "ffmpeg", resources: fakeResources)
    precondition(ffmpegFound == (fetchyDataDirectory() as NSString).appendingPathComponent("runtime/bin/ffmpeg"))

    // 3. Stale runtime.json auto-repair + stale daemon auto-upgrade via ensureCompatibleDaemon()
    let bootstrapped = Counter()
    NativeSocketClient.shared.configureBootstrap {
      bootstrapped.count += 1
    }
    try await NativeSocketClient.shared.ensureCompatibleDaemon()
    precondition(bootstrapped.count == 1, "Expected stale 0.1.0 daemon to shut down and bootstrap 0.4.0 once")
    precondition(!NativeSocketClient.canConnectSocket())
    print("SWIFT_HARNESS_OK")
  }
}
`,
		);

		const swiftFiles = [
			'../desktop/XiaohongshuLogin.swift',
			'../desktop/NativeSocket.swift',
			'../desktop/RuntimeManager.swift',
		].map((rel) => fileURLToPath(new URL(rel, import.meta.url)));

		const compile = await runProcess(
			'/usr/bin/xcrun',
			['swiftc', '-swift-version', '5', ...swiftFiles, harnessPath, '-o', binaryPath],
			{timeoutMs: 90_000},
		);
		assert.equal(compile.code, 0, compile.stderr);

		const execRes = await runProcess(binaryPath, [dataDir, bundledRes], {timeoutMs: 20_000});
		assert.equal(execRes.code, 0, execRes.stderr);
		assert.match(execRes.stdout, /SWIFT_HARNESS_OK/);

		// Verify runtime.json was repaired on disk with preserved extensionId and 0600 mode
		const repairedJson = JSON.parse(await readFile(runtimeJsonPath, 'utf8'));
		assert.equal(repairedJson.extensionId, 'abcdefghijklmnopabcdefghijklmnop');
		assert.equal(repairedJson.nodePath, path.join(bundledBin, 'node'));
		assert.equal(repairedJson.engineOptions.ytDlpPath, path.join(bundledBin, 'yt-dlp'));
		assert.equal(repairedJson.engineOptions.ffmpegLocation, path.join(managedBin, 'ffmpeg'));
		const mode = (await stat(runtimeJsonPath)).mode & 0o777;
		assert.equal(mode, 0o600);
		assert.ok(rpcLog.includes('status'));
		assert.ok(rpcLog.includes('shutdown'));
	},
);
