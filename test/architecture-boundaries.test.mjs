import assert from 'node:assert/strict';
import {readdirSync, readFileSync} from 'node:fs';
import {dirname, relative, resolve} from 'node:path';
import {describe, it} from 'node:test';
import {fileURLToPath} from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const STATIC_IMPORT_RE = /(?:^|[;\n])\s*(?:import|export)\s+(?:[^'"]*?from\s+)?['"]([^'"]+)['"]/g;
const DYNAMIC_IMPORT_RE = /\bimport\s*\(\s*['"`]([^'"`]+)['"`]\s*\)/g;

function stripComments(source) {
	return source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:\\])\/\/[^\n]*/g, '$1');
}

function listMjs(dir) {
	const full = resolve(ROOT, dir);
	const out = [];
	for (const entry of readdirSync(full, {withFileTypes: true})) {
		const next = resolve(full, entry.name);
		if (entry.isDirectory()) {
			out.push(...listMjs(relative(ROOT, next)));
		} else if (entry.name.endsWith('.mjs')) {
			out.push(relative(ROOT, next).replaceAll('\\', '/'));
		}
	}
	return out.sort();
}

function getImports(relPath) {
	const text = stripComments(readFileSync(resolve(ROOT, relPath), 'utf8'));
	const imports = [];
	for (const match of text.matchAll(STATIC_IMPORT_RE)) {
		imports.push(match[1]);
	}
	for (const match of text.matchAll(DYNAMIC_IMPORT_RE)) {
		imports.push(match[1]);
	}
	return imports;
}

function resolveRel(fromRel, spec) {
	if (!spec.startsWith('.')) return spec;
	return relative(ROOT, resolve(ROOT, dirname(fromRel), spec)).replaceAll('\\', '/');
}

describe('architecture boundaries', () => {
	it('keeps src/page-extract.mjs import-free and src/urls.mjs + src/sites/* browser-safe', () => {
		const pageExtract = stripComments(readFileSync(resolve(ROOT, 'src/page-extract.mjs'), 'utf8'));
		assert.deepEqual(
			getImports('src/page-extract.mjs'),
			[],
			'src/page-extract.mjs must have zero imports (serialized/injected into video pages)',
		);
		assert.doesNotMatch(
			pageExtract,
			/\bimport\s*\(/,
			'src/page-extract.mjs must not use dynamic import()',
		);

		for (const file of ['src/urls.mjs', ...listMjs('src/sites')]) {
			const clean = stripComments(readFileSync(resolve(ROOT, file), 'utf8'));
			assert.doesNotMatch(clean, /\bimport\s*\(/, `${file} must not use dynamic import()`);
			for (const spec of getImports(file)) {
				const target = resolveRel(file, spec);
				assert.ok(
					target.startsWith('src/sites/'),
					`${file} must stay browser-safe and only import src/sites/* (found ${spec} -> ${target})`,
				);
			}
		}
	});

	it('enforces one-way dependency direction across src/, extension/, bin/, and native/', () => {
		for (const file of listMjs('src')) {
			for (const spec of getImports(file)) {
				if (spec.startsWith('node:')) continue;
				const target = resolveRel(file, spec);
				assert.ok(
					target.startsWith('src/'),
					`${file} must not import outside src/ (found ${spec} -> ${target})`,
				);
			}
		}

		const allowedBinExternal = new Set([
			'native/settings.mjs',
			'native/library-bridge.mjs',
			'scripts/doctor.mjs',
		]);
		for (const file of listMjs('bin')) {
			for (const spec of getImports(file)) {
				if (spec.startsWith('node:')) continue;
				const target = resolveRel(file, spec);
				assert.ok(
					target.startsWith('src/') || target.startsWith('bin/') || allowedBinExternal.has(target),
					`${file} may only import src/*, bin/*, or shared native/doctor helpers (found ${spec} -> ${target})`,
				);
			}
		}

		const allowedNativeBin = new Set(['bin/accounts.mjs', 'bin/get.mjs']);
		for (const file of listMjs('native')) {
			for (const spec of getImports(file)) {
				if (spec.startsWith('node:')) continue;
				const target = resolveRel(file, spec);
				assert.ok(
					target.startsWith('native/') || target.startsWith('src/') || allowedNativeBin.has(target),
					`${file} may only import native/*, src/*, or {bin/accounts.mjs, bin/get.mjs} (found ${spec} -> ${target})`,
				);
			}
		}

		const allowedExtSrc = new Set(['src/urls.mjs', 'src/page-extract.mjs']);
		for (const file of listMjs('extension')) {
			for (const spec of getImports(file)) {
				const target = resolveRel(file, spec);
				assert.ok(
					target.startsWith('extension/') ||
						target.startsWith('src/sites/') ||
						allowedExtSrc.has(target),
					`${file} may only import extension/*, src/sites/*, or {src/urls.mjs, src/page-extract.mjs} (found ${spec} -> ${target})`,
				);
			}
		}
	});

	it('restricts child_process usage and bans shell execution', () => {
		const allowedCallers = new Set([
			'src/process.mjs',
			'native/client.mjs',
			'scripts/pack-extension.mjs',
		]);
		const allFiles = ['src', 'bin', 'native', 'extension', 'scripts', 'desktop'].flatMap(listMjs);
		for (const file of allFiles) {
			const text = stripComments(readFileSync(resolve(ROOT, file), 'utf8'));
			const imports = getImports(file);
			const usesCp = imports.some(
				(spec) => spec === 'child_process' || spec === 'node:child_process',
			);
			if (usesCp) {
				assert.ok(
					allowedCallers.has(file),
					`${file} must not import child_process; route bounded subprocess execution through src/process.mjs`,
				);
				assert.doesNotMatch(
					text,
					/import\s*(?:\*\s+as\s+\w+|\{[^}]*\bexec(?:Sync)?\b[^}]*\})\s*from\s*['"](?:node:)?child_process['"]/,
					`${file} must use named imports without exec/execSync from child_process; pass argument arrays instead`,
				);
			}
			assert.doesNotMatch(
				text,
				/\bshell\s*:\s*true\b/,
				`${file} must not enable shell: true; always pass argument arrays`,
			);
		}
	});

	it('has zero runtime npm dependencies and keeps CLAUDE.md pointing to AGENTS.md', () => {
		const pkg = JSON.parse(readFileSync(resolve(ROOT, 'package.json'), 'utf8'));
		assert.deepEqual(
			Object.keys(pkg.dependencies ?? {}),
			[],
			'fetchy must keep zero runtime npm dependencies',
		);
		const claude = readFileSync(resolve(ROOT, 'CLAUDE.md'), 'utf8').trim();
		assert.equal(claude, '@AGENTS.md', 'CLAUDE.md must point exclusively to @AGENTS.md');
	});
});
