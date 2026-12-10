#!/usr/bin/env node
import {rm} from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {NativeController} from './controller.mjs';
import {dataDirectory, privateDirectory, readJson} from './settings.mjs';
import {startServer} from './server.mjs';
import {shouldStopIdle} from './lifecycle.mjs';
import {acquireDaemonLock} from './daemon-lock.mjs';

function mergeEnvPath(preferred, fallback) {
	const entries = [];
	const seen = new Set();
	for (const chunk of [preferred, fallback]) {
		if (typeof chunk !== 'string') continue;
		for (const item of chunk.split(path.delimiter)) {
			const trimmed = item.trim();
			if (!trimmed || seen.has(trimmed)) continue;
			seen.add(trimmed);
			entries.push(trimmed);
		}
	}
	return entries.join(path.delimiter);
}

process.umask(0o077);
const directory = dataDirectory();
const lockDirectory = path.join(directory, 'daemon.lock');
const socketPath = path.join(directory, 'bridge.sock');
let lock,
	bridge,
	controller,
	shuttingDown = false;
async function shutdown() {
	if (shuttingDown) return;
	shuttingDown = true;
	await controller?.close().catch(() => {});
	await bridge?.close().catch(() => {});
	await lock?.release().catch(() => {});
	process.exit(0);
}
try {
	await privateDirectory(directory);
	const scriptPath = fileURLToPath(import.meta.url);
	const pkg = await readJson(fileURLToPath(new URL('../package.json', import.meta.url)), {});
	const version = typeof pkg?.version === 'string' ? pkg.version : undefined;
	lock = await acquireDaemonLock(lockDirectory, scriptPath, {version, scriptPath});
	if (!lock) process.exit(0);
	const runtime = await readJson(path.join(directory, 'runtime.json'), {});
	if (typeof runtime.path === 'string' && runtime.path) {
		process.env.PATH = mergeEnvPath(runtime.path, process.env.PATH);
	}
	controller = await new NativeController({
		directory,
		version,
		scriptPath,
		onShutdown: shutdown,
		engineOptions: runtime.engineOptions ?? {},
	}).initialize();
	await rm(socketPath, {force: true});
	bridge = await startServer(controller, socketPath);
	process.on('SIGTERM', shutdown);
	process.on('SIGINT', shutdown);
	const idleTimer = setInterval(() => {
		if (shouldStopIdle(controller, bridge)) void shutdown();
	}, 30_000);
	idleTimer.unref();
} catch {
	await lock?.release().catch(() => {});
	process.exit(1);
}
