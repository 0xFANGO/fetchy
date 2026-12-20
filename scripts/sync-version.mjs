#!/usr/bin/env node
// Runs from the npm "version" hook: copies the version npm just wrote to
// package.json into extension/manifest.json and .claude-plugin manifests so they never drift.
import {readFile, writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const {version} = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'));

for (const rel of ['extension/manifest.json', '.claude-plugin/plugin.json']) {
	const file = join(root, rel);
	const manifest = JSON.parse(await readFile(file, 'utf8'));
	manifest.version = version;
	await writeFile(file, JSON.stringify(manifest, null, '\t') + '\n');
	console.log(`${rel} → ${version}`);
}

const marketplaceFile = join(root, '.claude-plugin', 'marketplace.json');
const marketplace = JSON.parse(await readFile(marketplaceFile, 'utf8'));
if (Array.isArray(marketplace.plugins)) {
	for (const plugin of marketplace.plugins) {
		plugin.version = version;
	}
}
await writeFile(marketplaceFile, JSON.stringify(marketplace, null, '\t') + '\n');
console.log(`.claude-plugin/marketplace.json → ${version}`);
