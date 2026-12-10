import {cp, mkdir, mkdtemp, readFile, rm, stat, symlink} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {runProcess} from '../src/process.mjs';

if (process.platform !== 'darwin') {
	throw new Error('Build the macOS DMG installer on macOS.');
}

const root = fileURLToPath(new URL('../', import.meta.url));
const pkg = JSON.parse(await readFile(path.join(root, 'package.json'), 'utf8'));
const version = pkg.version;
const arch = process.arch === 'arm64' ? 'arm64' : 'x64';
const dist = path.join(root, 'dist');
const appBundle = path.join(dist, 'Fetchy.app');
const outputDmg = path.join(dist, `Fetchy-${version}-${arch}.dmg`);

async function tool(name, args, timeoutMs = 240000) {
	const result = await runProcess(name, args, {timeoutMs});
	if (result.code !== 0) {
		throw new Error(result.stderr || result.stdout || `${name} failed (${result.code})`);
	}
	return result;
}

async function exists(filePath) {
	return stat(filePath).then(
		() => true,
		(error) => {
			if (error.code === 'ENOENT') return false;
			throw error;
		},
	);
}

// 1. Ensure brand assets exist.
const icnsPath = path.join(root, 'assets/brand/Fetchy.icns');
const bg1x = path.join(root, 'assets/brand/dmg-background@1x.png');
const bg2x = path.join(root, 'assets/brand/dmg-background@2x.png');
if (!(await exists(icnsPath)) || !(await exists(bg1x)) || !(await exists(bg2x))) {
	await tool(process.execPath, [path.join(root, 'scripts/build-brand.mjs')]);
}

// 2. Ensure dist/Fetchy.app exists (or rebuild when requested).
const rebuild = process.argv.includes('--rebuild');
const portable = process.argv.includes('--portable');
const bundleRuntime = process.argv.includes('--bundle-runtime');
if (rebuild || !(await exists(appBundle))) {
	const args = [path.join(root, 'scripts/build-desktop.mjs')];
	if (portable) args.push('--portable');
	if (bundleRuntime) args.push('--bundle-runtime');
	await tool(process.execPath, args);
}

await mkdir(dist, {recursive: true});
const staging = await mkdtemp(path.join(os.tmpdir(), 'fetchy-dmg-'));
const srcDir = path.join(staging, 'src');
const rwDmg = path.join(staging, 'Fetchy-rw.dmg');
const mountPoint = path.join(staging, 'mount');
let mounted = false;

try {
	await mkdir(srcDir, {recursive: true});
	await mkdir(mountPoint, {recursive: true});

	// Preserve code signature, permissions, and bundle metadata via ditto.
	await tool('/usr/bin/ditto', [appBundle, path.join(srcDir, 'Fetchy.app')]);
	await symlink('/Applications', path.join(srcDir, 'Applications'));

	// Bundle Retina multi-resolution DMG background (.tiff combines 1x + 2x cleanly for Finder).
	const bgDir = path.join(srcDir, '.background');
	await mkdir(bgDir, {recursive: true});
	const bgTiff = path.join(bgDir, 'background.tiff');
	const hasTiffUtil = await exists('/usr/bin/tiffutil');
	const bgFileName = hasTiffUtil ? 'background.tiff' : 'background.png';
	if (hasTiffUtil) {
		await tool('/usr/bin/tiffutil', ['-cathidpicheck', bg1x, bg2x, '-out', bgTiff]);
	} else {
		await cp(bg2x, path.join(bgDir, bgFileName));
	}

	// Compute writable HFS+ image size with comfortable headroom for .DS_Store & catalog metadata.
	const du = await tool('/usr/bin/du', ['-sk', srcDir]);
	const sizeKb = Number.parseInt(du.stdout.trim().split(/\s+/)[0] || '0', 10);
	const imageMb = Math.max(48, Math.ceil(sizeKb / 1024) + 32);

	await tool('/usr/bin/hdiutil', [
		'create',
		'-volname',
		'Fetchy',
		'-srcfolder',
		srcDir,
		'-ov',
		'-format',
		'UDRW',
		'-fs',
		'HFS+',
		'-size',
		`${imageMb}m`,
		rwDmg,
	]);

	await tool('/usr/bin/hdiutil', [
		'attach',
		'-readwrite',
		'-noverify',
		'-noautoopen',
		'-mountpoint',
		mountPoint,
		rwDmg,
	]);
	mounted = true;

	// Apply Finder window bounds, Retina background image, and icon coordinates when Finder GUI is available.
	const skipFinder = process.argv.includes('--no-finder') || process.env.CI === 'true';
	if (!skipFinder) {
		const appleScript = `
on run argv
	set mountPath to item 1 of argv
	set bgPath to item 2 of argv
	tell application "Finder"
		set mountFolder to (POSIX file mountPath) as alias
		open mountFolder
		set win to container window of mountFolder
		set current view of win to icon view
		set toolbar visible of win to false
		set statusbar visible of win to false
		set the bounds of win to {200, 140, 860, 568}
		set opts to the icon view options of win
		set arrangement of opts to not arranged
		set icon size of opts to 128
		set text size of opts to 13
		set background picture of opts to (POSIX file bgPath) as alias
		set position of item "Fetchy.app" of mountFolder to {184, 182}
		set position of item "Applications" of mountFolder to {476, 182}
		update mountFolder without registering applications
		delay 1
		close win
	end tell
end run
`;
		try {
			await tool(
				'/usr/bin/osascript',
				['-e', appleScript, mountPoint, path.join(mountPoint, '.background', bgFileName)],
				25000,
			);
		} catch (error) {
			console.warn(`Finder layout skipped (headless or permission restricted): ${error.message}`);
		}
	}

	// Copy custom volume icon onto the mounted HFS+ volume (hdiutil -srcfolder omits it).
	const volumeIcon = path.join(mountPoint, '.VolumeIcon.icns');
	await cp(icnsPath, volumeIcon);

	// Mark custom volume icon and hide internal background & icon files.
	if (await exists('/usr/bin/SetFile')) {
		await tool('/usr/bin/SetFile', ['-a', 'C', mountPoint]);
		await tool('/usr/bin/SetFile', ['-a', 'V', path.join(mountPoint, '.background')]);
		await tool('/usr/bin/SetFile', ['-a', 'V', volumeIcon]);
	}

	// Flush metadata and detach RW image cleanly before UDZO compression.
	await tool('/bin/sync', []);
	await tool('/usr/bin/hdiutil', ['detach', mountPoint]);
	mounted = false;

	const tempOut = path.join(staging, path.basename(outputDmg));
	await tool('/usr/bin/hdiutil', [
		'convert',
		rwDmg,
		'-format',
		'UDZO',
		'-imagekey',
		'zlib-level=9',
		'-ov',
		'-o',
		tempOut,
	]);

	await rm(outputDmg, {force: true});
	await cp(tempOut, outputDmg);
	const info = await stat(outputDmg);
	console.log(`${outputDmg} (${(info.size / (1024 * 1024)).toFixed(2)} MB)`);
} finally {
	if (mounted) {
		try {
			await tool('/usr/bin/hdiutil', ['detach', '-force', mountPoint], 30000);
		} catch {
			/* Ignore cleanup errors if already detached. */
		}
	}
	await rm(staging, {recursive: true, force: true});
}
