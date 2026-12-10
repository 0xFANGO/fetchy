import {mkdir, mkdtemp, readFile, rm, stat, writeFile} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {runProcess} from '../src/process.mjs';

if (process.platform !== 'darwin') {
	throw new Error('Build brand assets on macOS with the Xcode command-line tools.');
}

const root = fileURLToPath(new URL('../', import.meta.url));
const tokensPath = path.join(root, 'assets/brand/tokens.json');
const tokens = JSON.parse(await readFile(tokensPath, 'utf8'));

function fmt(n) {
	return Number(n.toFixed(2)).toString();
}

/**
 * Build a mathematically tangent-continuous rounded polygon SVG path using circular arcs,
 * matching CGPath.addArc(tangent1End:tangent2End:radius:) used in render-brand-assets.swift.
 */
function roundedPolygonSvgPath(vertices) {
	const count = vertices.length;
	const segments = [];
	for (let i = 0; i < count; i += 1) {
		const prev = vertices[(i - 1 + count) % count];
		const curr = vertices[i];
		const next = vertices[(i + 1) % count];
		const v1x = prev.x - curr.x;
		const v1y = prev.y - curr.y;
		const v2x = next.x - curr.x;
		const v2y = next.y - curr.y;
		const len1 = Math.hypot(v1x, v1y);
		const len2 = Math.hypot(v2x, v2y);
		const u1x = v1x / len1;
		const u1y = v1y / len1;
		const u2x = v2x / len2;
		const u2y = v2y / len2;
		const dot = Math.max(-1, Math.min(1, u1x * u2x + u1y * u2y));
		const angle = Math.acos(dot);
		const half = angle / 2;
		const maxTrim = Math.min(len1, len2) * 0.45;
		const trim = Math.min(curr.r / Math.tan(half), maxTrim);
		const actualR = trim * Math.tan(half);
		const startX = curr.x + u1x * trim;
		const startY = curr.y + u1y * trim;
		const endX = curr.x + u2x * trim;
		const endY = curr.y + u2y * trim;
		// Cross product determines sweep direction in SVG (y-down) coordinates.
		const cross = u1x * u2y - u1y * u2x;
		const sweep = cross < 0 ? 1 : 0;
		segments.push({startX, startY, endX, endY, r: actualR, sweep});
	}
	const parts = [`M${fmt(segments[0].startX)} ${fmt(segments[0].startY)}`];
	for (let i = 0; i < segments.length; i += 1) {
		const s = segments[i];
		if (i > 0) parts.push(`L${fmt(s.startX)} ${fmt(s.startY)}`);
		parts.push(`A${fmt(s.r)} ${fmt(s.r)} 0 0 ${s.sweep} ${fmt(s.endX)} ${fmt(s.endY)}`);
	}
	parts.push('Z');
	return parts.join('');
}

function buildBrandSvg({size, insetRatio, cornerRadiusRatio, includeInnerFrame, idPrefix}) {
	const {palette, icon} = tokens;
	const master = icon.masterSize;
	const inset = size * insetRatio;
	const sq = size - inset * 2;
	const rx = sq * cornerRadiusRatio;
	const scale = sq / icon.squircle.size;
	const cx = size / 2;
	const cy = size / 2;

	const ribW = icon.ribbon.width * scale;
	const ribH = icon.ribbon.height * scale;
	const ribCy = cy + (icon.ribbon.y + icon.ribbon.height / 2 - master / 2) * scale;
	const ribX = cx - ribW / 2;
	const ribY = ribCy - ribH / 2;
	const notchDepth = icon.ribbon.notchDepth * scale;
	const topR = icon.ribbon.topCornerRadius * scale;
	const notchR = icon.ribbon.notchCornerRadius * scale;

	const ribbonD = roundedPolygonSvgPath([
		{x: ribX, y: ribY, r: topR},
		{x: ribX + ribW, y: ribY, r: topR},
		{x: ribX + ribW, y: ribY + ribH, r: notchR},
		{x: ribX + ribW / 2, y: ribY + ribH - notchDepth, r: notchR},
		{x: ribX, y: ribY + ribH, r: notchR},
	]);

	const playCx = cx + icon.play.opticalOffsetX * scale;
	const playCy = cy + (icon.play.centerY - master / 2) * scale;
	const playW = icon.play.width * scale;
	const playH = icon.play.height * scale;
	const playR = icon.play.cornerRadius * scale;

	const playD = roundedPolygonSvgPath([
		{x: playCx - playW / 2, y: playCy - playH / 2, r: playR},
		{x: playCx + playW / 2, y: playCy, r: playR},
		{x: playCx - playW / 2, y: playCy + playH / 2, r: playR},
	]);

	const innerInset = 34 * scale;
	const innerSq = sq - innerInset * 2;
	const innerRx = Math.max(4, rx - innerInset);
	const innerFrameLine = includeInnerFrame
		? `\n\t<rect x="${fmt(inset + innerInset)}" y="${fmt(inset + innerInset)}" width="${fmt(innerSq)}" height="${fmt(innerSq)}" rx="${fmt(innerRx)}" fill="none" stroke="#fffaf2" stroke-opacity="0.07" stroke-width="${fmt(1.5 * scale)}"/>`
		: '';

	return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${size} ${size}" width="${size}" height="${size}">
	<defs>
		<linearGradient id="${idPrefix}-bg" x1="0" y1="0" x2="0" y2="1">
			<stop offset="0%" stop-color="${palette.obsidian.top}"/>
			<stop offset="50%" stop-color="${palette.obsidian.mid}"/>
			<stop offset="100%" stop-color="${palette.obsidian.bottom}"/>
		</linearGradient>
		<radialGradient id="${idPrefix}-sheen" cx="50%" cy="14%" r="68%">
			<stop offset="0%" stop-color="#fff8ec" stop-opacity="0.09"/>
			<stop offset="100%" stop-color="#fff8ec" stop-opacity="0"/>
		</radialGradient>
		<linearGradient id="${idPrefix}-ribbon" x1="0" y1="0" x2="0" y2="1">
			<stop offset="0%" stop-color="${palette.vermilion.specular}"/>
			<stop offset="38%" stop-color="${palette.vermilion.body}"/>
			<stop offset="100%" stop-color="${palette.vermilion.fold}"/>
		</linearGradient>
		<linearGradient id="${idPrefix}-ivory" x1="0" y1="0" x2="0" y2="1">
			<stop offset="0%" stop-color="${palette.ivory.top}"/>
			<stop offset="100%" stop-color="${palette.ivory.bottom}"/>
		</linearGradient>
		<filter id="${idPrefix}-shadow" x="-20%" y="-15%" width="140%" height="145%">
			<feDropShadow dx="0" dy="${fmt(14 * scale)}" stdDeviation="${fmt(14 * scale)}" flood-color="#000000" flood-opacity="0.42"/>
		</filter>
		<filter id="${idPrefix}-play-shadow" x="-25%" y="-25%" width="150%" height="150%">
			<feDropShadow dx="0" dy="${fmt(5 * scale)}" stdDeviation="${fmt(5 * scale)}" flood-color="#691608" flood-opacity="0.34"/>
		</filter>
	</defs>
	<rect x="${fmt(inset)}" y="${fmt(inset)}" width="${fmt(sq)}" height="${fmt(sq)}" rx="${fmt(rx)}" fill="url(#${idPrefix}-bg)"/>
	<rect x="${fmt(inset)}" y="${fmt(inset)}" width="${fmt(sq)}" height="${fmt(sq)}" rx="${fmt(rx)}" fill="url(#${idPrefix}-sheen)"/>${innerFrameLine}
	<rect x="${fmt(inset + 0.75 * scale)}" y="${fmt(inset + 0.75 * scale)}" width="${fmt(sq - 1.5 * scale)}" height="${fmt(sq - 1.5 * scale)}" rx="${fmt(rx - 0.75 * scale)}" fill="none" stroke="#fffaf2" stroke-opacity="0.14" stroke-width="${fmt(1.5 * scale)}"/>
	<path d="${ribbonD}" fill="url(#${idPrefix}-ribbon)" filter="url(#${idPrefix}-shadow)"/>
	<path d="${playD}" fill="url(#${idPrefix}-ivory)" filter="url(#${idPrefix}-play-shadow)"/>
</svg>
`;
}

async function tool(name, args) {
	const result = await runProcess(name, args, {timeoutMs: 180000});
	if (result.code !== 0) {
		throw new Error(result.stderr || result.stdout || `${name} failed (${result.code})`);
	}
	return result;
}

function parseIcnsChunks(buffer) {
	if (buffer.length < 8 || buffer.subarray(0, 4).toString('ascii') !== 'icns') {
		throw new Error('Invalid ICNS magic header');
	}
	const chunks = [];
	let offset = 8;
	while (offset + 8 <= buffer.length) {
		const type = buffer.subarray(offset, offset + 4).toString('ascii');
		const length = buffer.readUInt32BE(offset + 4);
		if (length < 8 || offset + length > buffer.length) break;
		chunks.push({type, bytes: length - 8});
		offset += length;
	}
	return chunks;
}

const staging = await mkdtemp(path.join(os.tmpdir(), 'fetchy-brand-'));
try {
	await mkdir(path.join(root, 'assets/brand'), {recursive: true});
	await mkdir(path.join(root, 'extension/icons'), {recursive: true});
	await mkdir(path.join(root, 'docs/assets/brand'), {recursive: true});

	// 1. Write crisp token-driven SVG marks.
	const extensionSvg = buildBrandSvg({
		size: 128,
		insetRatio: tokens.icon.extension.insetRatio,
		cornerRadiusRatio: tokens.icon.extension.cornerRadiusRatio,
		includeInnerFrame: false,
		idPrefix: 'fetchy-ext',
	});
	await writeFile(path.join(root, 'extension/icons/icon.svg'), extensionSvg, 'utf8');

	const markSvg = buildBrandSvg({
		size: 512,
		insetRatio: tokens.icon.squircle.origin / tokens.icon.masterSize,
		cornerRadiusRatio: tokens.icon.squircle.cornerRadius / tokens.icon.squircle.size,
		includeInnerFrame: true,
		idPrefix: 'fetchy-mark',
	});
	await writeFile(path.join(root, 'docs/assets/brand/fetchy-mark.svg'), markSvg, 'utf8');

	// 2. Compile & run pure Swift deterministic renderer.
	const rendererBin = path.join(staging, 'render-brand-assets');
	const iconsetDir = path.join(staging, 'Fetchy.iconset');
	await mkdir(iconsetDir, {recursive: true});

	await tool('/usr/bin/xcrun', [
		'swiftc',
		'-O',
		'-swift-version',
		'5',
		'-framework',
		'AppKit',
		'-framework',
		'CoreGraphics',
		'-framework',
		'CoreText',
		'-framework',
		'SwiftUI',
		'-framework',
		'ImageIO',
		'-framework',
		'UniformTypeIdentifiers',
		'-o',
		rendererBin,
		path.join(root, 'scripts/render-brand-assets.swift'),
	]);

	await tool(rendererBin, ['--tokens', tokensPath, '--root', root, '--iconset', iconsetDir]);

	// 3. Compile multi-resolution macOS .icns bundle from all 10 .iconset slots.
	const icnsPath = path.join(root, 'assets/brand/Fetchy.icns');
	await tool('/usr/bin/iconutil', ['-c', 'icns', iconsetDir, '-o', icnsPath]);

	// 4. Verify every expected generated asset & ICNS multi-resolution chunks.
	const expectedFiles = [
		'assets/brand/AppIcon-1024.png',
		'assets/brand/Fetchy.icns',
		'assets/brand/dmg-background@1x.png',
		'assets/brand/dmg-background@2x.png',
		'extension/icons/icon.svg',
		'extension/icons/icon16.png',
		'extension/icons/icon32.png',
		'extension/icons/icon48.png',
		'extension/icons/icon128.png',
		'docs/assets/brand/fetchy-mark.svg',
		'docs/assets/brand/fetchy-icon-512.png',
		'docs/assets/brand/fetchy-og.png',
	];
	for (const rel of expectedFiles) {
		const info = await stat(path.join(root, rel));
		if (info.size <= 0) throw new Error(`Generated asset is empty: ${rel}`);
	}

	const icnsChunks = parseIcnsChunks(await readFile(icnsPath));
	const chunkTypes = new Set(icnsChunks.map((c) => c.type));
	for (const required of ['ic10', 'ic09', 'ic08', 'ic07', 'ic11', 'ic12', 'ic13', 'ic14']) {
		if (!chunkTypes.has(required)) {
			throw new Error(`Fetchy.icns missing expected chunk ${required}`);
		}
	}

	console.log(
		`Built Fetchy brand assets (${expectedFiles.length} files, ICNS chunks: ${icnsChunks
			.map((c) => `${c.type}:${c.bytes}B`)
			.join(', ')})`,
	);
} finally {
	await rm(staging, {recursive: true, force: true});
}
