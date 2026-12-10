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

function buildBrandSvg({size, insetRatio, cornerRadiusRatio, idPrefix}) {
	const inset = size * insetRatio;
	const sq = size - inset * 2;
	const rx = sq * cornerRadiusRatio;
	const scale = sq / 824;
	const cx = size / 2;
	const cy = size / 2;

	const card = (dx, dy, w, h, r, rot, fillId, filterId = '') => {
		const x = -(w / 2);
		const y = -(h / 2);
		const fAttr = filterId ? ` filter="url(#${filterId})"` : '';
		return `<g transform="translate(${fmt(cx + dx * scale)} ${fmt(cy + dy * scale)}) rotate(${rot})">
		<rect x="${fmt(x * scale)}" y="${fmt(y * scale)}" width="${fmt(w * scale)}" height="${fmt(h * scale)}" rx="${fmt(r * scale)}" fill="url(#${fillId})" stroke="#ffffff" stroke-opacity="0.55" stroke-width="${fmt(3.5 * scale)}"${fAttr}/>
	</g>`;
	};

	const playD = roundedPolygonSvgPath([
		{x: -75, y: -123, r: 28},
		{x: 99, y: -26, r: 28},
		{x: -75, y: 71, r: 28},
	]);

	return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${size} ${size}" width="${size}" height="${size}">
	<defs>
		<linearGradient id="${idPrefix}-tile" x1="0" y1="0" x2="0" y2="1">
			<stop offset="0%" stop-color="#ffffff"/>
			<stop offset="56%" stop-color="#fcf7f1"/>
			<stop offset="100%" stop-color="#f3eae1"/>
		</linearGradient>
		<linearGradient id="${idPrefix}-sky" x1="0.2" y1="0" x2="0.8" y2="1">
			<stop offset="0%" stop-color="#7ad0ff"/>
			<stop offset="52%" stop-color="#3c98ff"/>
			<stop offset="100%" stop-color="#286ef2"/>
		</linearGradient>
		<linearGradient id="${idPrefix}-mango" x1="0.2" y1="0" x2="0.8" y2="1">
			<stop offset="0%" stop-color="#ffe26a"/>
			<stop offset="52%" stop-color="#ffae34"/>
			<stop offset="100%" stop-color="#ff8424"/>
		</linearGradient>
		<linearGradient id="${idPrefix}-coral" x1="0.2" y1="0" x2="0.8" y2="1">
			<stop offset="0%" stop-color="#ff865c"/>
			<stop offset="48%" stop-color="#ff5248"/>
			<stop offset="100%" stop-color="#e82c5c"/>
		</linearGradient>
		<filter id="${idPrefix}-hero-shadow" x="-22%" y="-18%" width="144%" height="148%">
			<feDropShadow dx="0" dy="${fmt(18 * scale)}" stdDeviation="${fmt(18 * scale)}" flood-color="#e83648" flood-opacity="0.34"/>
		</filter>
	</defs>
	<rect x="${fmt(inset)}" y="${fmt(inset)}" width="${fmt(sq)}" height="${fmt(sq)}" rx="${fmt(rx)}" fill="url(#${idPrefix}-tile)" stroke="#241a16" stroke-opacity="0.09" stroke-width="${fmt(2 * scale)}"/>
	${card(-138, -36, 320, 376, 66, -14.5, `${idPrefix}-sky`)}
	${card(140, -30, 320, 376, 66, 14.5, `${idPrefix}-mango`)}
	<g transform="translate(${fmt(cx)} ${fmt(cy + 36 * scale)}) rotate(2.2)">
		<rect x="${fmt(-211 * scale)}" y="${fmt(-220 * scale)}" width="${fmt(422 * scale)}" height="${fmt(440 * scale)}" rx="${fmt(88 * scale)}" fill="url(#${idPrefix}-coral)" stroke="#ffffff" stroke-opacity="0.58" stroke-width="${fmt(3.5 * scale)}" filter="url(#${idPrefix}-hero-shadow)"/>
		<g transform="scale(${fmt(scale)})">
			<path d="${playD}" fill="#ffffff"/>
			<path d="M -94 122 Q 0 156 94 122" fill="none" stroke="#ffffff" stroke-opacity="0.94" stroke-width="25" stroke-linecap="round"/>
		</g>
	</g>
	<path d="M ${fmt(cx + 240 * scale)} ${fmt(cy - 290 * scale)} Q ${fmt(cx + 248 * scale)} ${fmt(cy - 264 * scale)} ${fmt(cx + 274 * scale)} ${fmt(cy - 256 * scale)} Q ${fmt(cx + 248 * scale)} ${fmt(cy - 248 * scale)} ${fmt(cx + 240 * scale)} ${fmt(cy - 222 * scale)} Q ${fmt(cx + 232 * scale)} ${fmt(cy - 248 * scale)} ${fmt(cx + 206 * scale)} ${fmt(cy - 256 * scale)} Q ${fmt(cx + 232 * scale)} ${fmt(cy - 264 * scale)} ${fmt(cx + 240 * scale)} ${fmt(cy - 290 * scale)} Z" fill="#ffffff" fill-opacity="0.96"/>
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
