import {accessSync, constants, existsSync, statSync} from 'node:fs';
import {homedir} from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const projectRoot = fileURLToPath(new URL('../', import.meta.url));

function executable(candidate) {
	try {
		if (!statSync(candidate).isFile()) return null;
		accessSync(candidate, constants.X_OK);
		return path.resolve(candidate);
	} catch {
		return null;
	}
}

function appSupportRuntimeDir(platform = process.platform) {
	if (process.env.FETCHY_DATA_DIR) {
		return path.join(process.env.FETCHY_DATA_DIR, 'runtime', 'bin');
	}
	if (platform === 'darwin') {
		return path.join(homedir(), 'Library', 'Application Support', 'Fetchy', 'runtime', 'bin');
	}
	return null;
}

export function bundledBinary(name, {root = projectRoot, platform = process.platform} = {}) {
	const suffix = platform === 'win32' && !name.endsWith('.exe') ? `${name}.exe` : name;
	// Only probe Contents/Resources/bin when invoked from a packaged .app bundle
	// (where Contents/Info.plist sits two levels above Contents/Resources/app).
	const contentsDir = path.resolve(root, '..', '..');
	if (existsSync(path.join(contentsDir, 'Info.plist'))) {
		const inBundle = executable(path.join(contentsDir, 'Resources', 'bin', suffix));
		if (inBundle) return inBundle;
	}
	return null;
}

export function managedBinary(name, {platform = process.platform} = {}) {
	const runtimeDir = appSupportRuntimeDir(platform);
	if (!runtimeDir) return null;
	const suffix = platform === 'win32' && !name.endsWith('.exe') ? `${name}.exe` : name;
	return executable(path.join(runtimeDir, suffix));
}

export function findExecutable(
	name,
	{envPath = process.env.PATH ?? '', platform = process.platform} = {},
) {
	if (path.isAbsolute(name) || /[\\/]/.test(name)) return executable(name);
	const names = platform === 'win32' && !name.endsWith('.exe') ? [`${name}.exe`, name] : [name];
	for (const directory of envPath.split(platform === 'win32' ? ';' : ':')) {
		if (!directory) continue;
		for (const file of names) {
			const found = executable(path.join(directory, file));
			if (found) return found;
		}
	}
	return null;
}

export function ytDlpCommand({
	ytDlpPath,
	root = projectRoot,
	envPath,
	platform = process.platform,
} = {}) {
	if (ytDlpPath !== undefined && ytDlpPath !== null) return ytDlpPath;
	if (envPath === undefined && process.env.FETCHY_YT_DLP_PATH) {
		return process.env.FETCHY_YT_DLP_PATH;
	}
	const local = path.join(
		root,
		'.venv',
		platform === 'win32' ? 'Scripts' : 'bin',
		platform === 'win32' ? 'yt-dlp.exe' : 'yt-dlp',
	);
	return (
		executable(local) ??
		bundledBinary('yt-dlp', {root, platform}) ??
		findExecutable('yt-dlp', {envPath, platform}) ??
		(envPath === undefined ? managedBinary('yt-dlp', {platform}) : null) ??
		'yt-dlp'
	);
}
