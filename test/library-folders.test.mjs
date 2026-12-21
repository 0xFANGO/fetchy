import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdir, mkdtemp, readFile, realpath, rm, stat, symlink, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {
	arePathsNested,
	createDownloadFolder,
	deleteDownloadFolder,
	inspectOutputDirectoryChange,
	listDownloadFolders,
	migrateOutputDirectory,
	moveLibraryWorksToFolder,
	prepareLibraryTask,
	renameDownloadFolder,
	resolveDownloadTargetDir,
	runLibraryTask,
	searchLibrary,
} from '../src/library/index.mjs';
import {openLibrary, transaction} from '../src/library/storage.mjs';
import {NativeController} from '../native/controller.mjs';
import {submitArchive} from '../extension/archive-rpc.mjs';

async function sandbox(t) {
	const dir = await realpath(await mkdtemp(path.join(tmpdir(), 'fy-folders-')));
	t.after(() => rm(dir, {recursive: true, force: true}));
	return dir;
}

async function seedWork(libRoot, work) {
	const ctx = await openLibrary({root: libRoot});
	try {
		transaction(ctx.db, () => {
			ctx.db
				.prepare(
					'INSERT INTO works(key, record) VALUES(?, ?) ON CONFLICT(key) DO UPDATE SET record=excluded.record',
				)
				.run(work.key, JSON.stringify(work));
		});
	} finally {
		ctx.db.close();
	}
}

async function seedSingleFileWork(
	libRoot,
	outputDir,
	{key, title, filename, subfolder = '', mediaRel: customMediaRel = null},
) {
	const targetDir = subfolder ? path.join(outputDir, ...subfolder.split('/')) : outputDir;
	await mkdir(targetDir, {recursive: true});
	const filePath = path.join(targetDir, filename);
	await writeFile(filePath, `payload:${key}`, 'utf8');
	const mediaRel = customMediaRel || `media/${key.replace(':', '-')}.mp4`;
	await mkdir(path.join(libRoot, 'media'), {recursive: true});
	await writeFile(path.join(libRoot, mediaRel), `payload:${key}`, 'utf8');
	const work = {
		platform: key.split(':')[0],
		id: key.split(':')[1],
		key,
		sourceUrl: `https://example.com/${key.split(':')[1]}`,
		title,
		author: 'tester',
		kind: 'video',
		body: '',
		bodyFormat: 'text',
		bodyComplete: true,
		savedAt: '2026-12-22T00:00:00.000Z',
		topics: [],
		notes: '',
		summary: '',
		translation: '',
		folders: [],
		missing: [],
		status: 'complete',
		attachments: [{kind: 'video', name: filename, path: mediaRel, savedPath: filePath}],
		savedFiles: [filePath],
	};
	await seedWork(libRoot, work);
	return {work, filePath};
}

async function seedBundleDirWork(libRoot, outputDir, {key, title, dirName, subfolder = ''}) {
	const parentDir = subfolder ? path.join(outputDir, ...subfolder.split('/')) : outputDir;
	const bundleDir = path.join(parentDir, dirName);
	await mkdir(bundleDir, {recursive: true});
	const img1 = path.join(bundleDir, '01.jpg');
	const mdFile = path.join(bundleDir, `${dirName}.md`);
	await writeFile(img1, 'img-bytes', 'utf8');
	await writeFile(mdFile, `# ${title}\n`, 'utf8');
	const work = {
		platform: key.split(':')[0],
		id: key.split(':')[1],
		key,
		sourceUrl: `https://example.com/${key.split(':')[1]}`,
		title,
		author: 'author',
		kind: 'post',
		body: 'Hello post',
		bodyFormat: 'text',
		bodyComplete: true,
		savedAt: '2026-12-22T00:00:00.000Z',
		topics: [],
		notes: '',
		summary: '',
		translation: '',
		folders: [],
		missing: [],
		status: 'complete',
		attachments: [{kind: 'image', name: '01.jpg', path: 'media/shared.jpg', savedPath: img1}],
		savedDir: bundleDir,
		savedFiles: [mdFile, img1],
	};
	await seedWork(libRoot, work);
	return {work, bundleDir, img1, mdFile};
}

test('subfolders CRUD excludes work bundle dirs, supports nested folders, rename & SQLite rewrite', async (t) => {
	const root = await sandbox(t);
	const libRoot = path.join(root, 'library');
	const outputDir = path.join(root, 'Downloads');
	await mkdir(outputDir, {recursive: true});

	// Create Finder-side subfolder + hidden dot folder + a work bundle dir (must not appear as user subfolder).
	await mkdir(path.join(outputDir, '剪辑素材'), {recursive: true});
	await mkdir(path.join(outputDir, '.hidden'), {recursive: true});
	await seedSingleFileWork(libRoot, outputDir, {
		key: 'youtube:v1',
		title: 'Root Video',
		filename: 'Root Video.mp4',
	});
	await seedBundleDirWork(libRoot, outputDir, {
		key: 'xiaohongshu:p1',
		title: 'Gallery Post',
		dirName: 'Gallery Post',
	});

	// 1. Create nested subfolder via API
	const created = await createDownloadFolder(
		outputDir,
		{parent: '剪辑素材', name: '转场'},
		{root: libRoot},
	);
	assert.equal(created.created, '剪辑素材/转场');
	assert.equal(created.allCount, 2);
	assert.equal(created.rootCount, 2);
	assert.deepEqual(
		created.folders.map((f) => f.path),
		['剪辑素材', '剪辑素材/转场'],
	);

	// Validation rejects traversal, slashes, hidden names, and work bundle collisions
	await assert.rejects(createDownloadFolder(outputDir, {name: '../escape'}, {root: libRoot}), {
		code: 'invalid_folder',
	});
	await assert.rejects(createDownloadFolder(outputDir, {name: '.secret'}, {root: libRoot}), {
		code: 'invalid_folder',
	});
	await assert.rejects(createDownloadFolder(outputDir, {name: 'Gallery Post'}, {root: libRoot}), {
		code: 'already_exists',
	});

	// 2. Move both works into nested subfolder & verify disk + SQLite rewrite
	const moved = await moveLibraryWorksToFolder(
		outputDir,
		['youtube:v1', 'xiaohongshu:p1'],
		'剪辑素材/转场',
		{root: libRoot},
	);
	assert.deepEqual(new Set(moved.moved), new Set(['youtube:v1', 'xiaohongshu:p1']));
	assert.equal(moved.rootCount, 0);
	assert.equal(moved.folders.find((f) => f.path === '剪辑素材').totalItemCount, 2);
	assert.equal(moved.folders.find((f) => f.path === '剪辑素材/转场').itemCount, 2);

	let works = await searchLibrary({}, {root: libRoot});
	const v1AfterMove = works.find((w) => w.key === 'youtube:v1');
	const p1AfterMove = works.find((w) => w.key === 'xiaohongshu:p1');
	assert.equal(
		v1AfterMove.savedFiles[0],
		path.join(outputDir, '剪辑素材', '转场', 'Root Video.mp4'),
	);
	assert.equal(await readFile(v1AfterMove.savedFiles[0], 'utf8'), 'payload:youtube:v1');
	assert.equal(p1AfterMove.savedDir, path.join(outputDir, '剪辑素材', '转场', 'Gallery Post'));
	assert.equal(
		p1AfterMove.attachments[0].savedPath,
		path.join(outputDir, '剪辑素材', '转场', 'Gallery Post', '01.jpg'),
	);
	assert.equal(await readFile(p1AfterMove.attachments[0].savedPath, 'utf8'), 'img-bytes');

	// 3. Rename parent subfolder & verify all nested work paths update atomically
	const renamed = await renameDownloadFolder(
		outputDir,
		{folderPath: '剪辑素材', newName: '后期素材'},
		{root: libRoot},
	);
	assert.equal(renamed.from, '剪辑素材');
	assert.equal(renamed.to, '后期素材');
	assert.equal(renamed.updatedWorks, 2);
	assert.deepEqual(
		renamed.folders.map((f) => f.path),
		['后期素材', '后期素材/转场'],
	);

	works = await searchLibrary({}, {root: libRoot});
	const v1AfterRename = works.find((w) => w.key === 'youtube:v1');
	const p1AfterRename = works.find((w) => w.key === 'xiaohongshu:p1');
	assert.equal(
		v1AfterRename.savedFiles[0],
		path.join(outputDir, '后期素材', '转场', 'Root Video.mp4'),
	);
	assert.equal(await readFile(v1AfterRename.savedFiles[0], 'utf8'), 'payload:youtube:v1');
	assert.equal(p1AfterRename.savedDir, path.join(outputDir, '后期素材', '转场', 'Gallery Post'));
	assert.equal(await readFile(p1AfterRename.savedFiles[0], 'utf8'), '# Gallery Post\n');

	// 4. Delete subfolder in move_to_root mode: works move cleanly back to root and folder disappears
	const deleted = await deleteDownloadFolder(
		outputDir,
		{folderPath: '后期素材', mode: 'move_to_root'},
		{root: libRoot},
	);
	assert.equal(deleted.movedToRoot, 2);
	assert.equal(deleted.removedDirectory, true);
	assert.equal(deleted.rootCount, 2);
	assert.deepEqual(deleted.folders, []);
	works = await searchLibrary({}, {root: libRoot});
	assert.equal(
		works.find((w) => w.key === 'youtube:v1').savedFiles[0],
		path.join(outputDir, 'Root Video.mp4'),
	);
	assert.equal(
		works.find((w) => w.key === 'xiaohongshu:p1').savedDir,
		path.join(outputDir, 'Gallery Post'),
	);
});

test('deleteDownloadFolder in trash mode removes works from SQLite and genuinely excludes shared internal media', async (t) => {
	const root = await sandbox(t);
	const libRoot = path.join(root, 'library');
	const outputDir = path.join(root, 'Downloads');
	await mkdir(path.join(outputDir, '临时'), {recursive: true});

	const sharedMediaRel = 'media/shared-asset.mp4';
	const sharedMediaAbs = path.resolve(libRoot, sharedMediaRel);

	await seedSingleFileWork(libRoot, outputDir, {
		key: 'youtube:trash-me',
		title: 'Trash Me',
		filename: 'Trash Me.mp4',
		subfolder: '临时',
		mediaRel: sharedMediaRel,
	});
	await seedSingleFileWork(libRoot, outputDir, {
		key: 'youtube:keep-me',
		title: 'Keep Me',
		filename: 'Keep Me.mp4',
		mediaRel: sharedMediaRel,
	});

	const res = await deleteDownloadFolder(
		outputDir,
		{folderPath: '临时', mode: 'trash'},
		{root: libRoot},
	);
	assert.deepEqual(res.removedWorks, ['youtube:trash-me']);
	assert.ok(res.trashFiles.includes(path.join(outputDir, '临时')));
	// Shared internal media is still referenced by youtube:keep-me and MUST NOT be trashed!
	assert.ok(!res.trashFiles.includes(sharedMediaAbs));
	const remaining = await searchLibrary({}, {root: libRoot});
	assert.deepEqual(
		remaining.map((w) => w.key),
		['youtube:keep-me'],
	);
});

test('targeted subfolder download via prepareLibraryTask + runLibraryTask writes directly into subfolder', async (t) => {
	const root = await sandbox(t);
	const libRoot = path.join(root, 'library');
	const outputDir = path.join(root, 'Downloads');
	await mkdir(path.join(outputDir, '文案灵感'), {recursive: true});

	const manifest = {
		version: 1,
		items: [
			{
				platform: 'x',
				id: 'note-1',
				sourceUrl: 'https://x.com/user/status/1',
				title: 'Direct Subfolder Article',
				author: 'alice',
				kind: 'post',
				body: 'Full markdown body for subfolder test.',
				bodyFormat: 'markdown',
				bodyComplete: true,
				attachments: [],
			},
		],
	};

	const task = await prepareLibraryTask(manifest, {root: libRoot, subfolder: '文案灵感'});
	const done = await runLibraryTask(task.id, {root: libRoot, outputDir});
	assert.equal(done.status, 'completed');

	const works = await searchLibrary({}, {root: libRoot});
	assert.equal(works.length, 1);
	assert.equal(path.dirname(works[0].savedFiles[0]), path.join(outputDir, '文案灵感'));
	assert.ok((await stat(works[0].savedFiles[0])).isFile());

	const tree = await listDownloadFolders(outputDir, {root: libRoot});
	assert.equal(tree.allCount, 1);
	assert.equal(tree.rootCount, 0);
	assert.equal(tree.folders[0].path, '文案灵感');
	assert.equal(tree.folders[0].itemCount, 1);
});

test('output directory change supports keep-in-place, full migration, nested blocking, and active download guard', async (t) => {
	const root = await sandbox(t);
	const dataDir = path.join(root, 'data');
	const libRoot = path.join(dataDir, 'library');
	const dirA = path.join(root, 'DirA');
	const dirB = path.join(root, 'DirB');
	const dirC = path.join(root, 'DirC');
	const nestedInA = path.join(dirA, 'SubInsideA');
	await mkdir(dirA, {recursive: true});
	await mkdir(dirB, {recursive: true});
	await mkdir(dirC, {recursive: true});
	await mkdir(nestedInA, {recursive: true});

	const {filePath: aVideoPath} = await seedSingleFileWork(libRoot, dirA, {
		key: 'youtube:a1',
		title: 'Video In A',
		filename: 'Video In A.mp4',
		subfolder: '教程',
	});

	const controller = await new NativeController({
		directory: dataDir,
		defaultDirectory: dirA,
	}).initialize();
	t.after(() => controller.close());

	// 1. Inspect nested directory -> flagged isNested = true
	const nestedInfo = await controller.request('inspectOutputDir', {outputDir: nestedInA});
	assert.equal(nestedInfo.isNested, true);
	assert.equal(nestedInfo.isEmpty, false);
	await assert.rejects(
		controller.request('changeOutputDir', {
			outputDir: nestedInA,
			mode: 'migrate',
			source: 'desktop',
		}),
		{code: 'nested_directory'},
	);

	// 2. Active download blocks migration
	await assert.rejects(migrateOutputDirectory(dirA, dirB, {activeTasksCount: 1, root: libRoot}), {
		code: 'busy',
	});

	// 3. Inspect valid non-nested target
	const infoB = await controller.request('inspectOutputDir', {outputDir: dirB});
	assert.equal(infoB.isNested, false);
	assert.equal(infoB.isEmpty, false);
	assert.equal(infoB.indexedWorkCount, 1);

	// 4. Mode "keep": switches settings to dirB while old file remains in dirA and stays searchable in __all__
	const keepRes = await controller.request('changeOutputDir', {
		outputDir: dirB,
		mode: 'keep',
		source: 'desktop',
	});
	assert.equal(keepRes.settings.outputDir, dirB);
	assert.equal(await readFile(aVideoPath, 'utf8'), 'payload:youtube:a1');
	const allSearch = await controller.request('librarySearch', {
		filters: {localFolder: '__all__'},
		paginated: true,
	});
	assert.equal(allSearch.items.length, 1);
	assert.equal(allSearch.items[0].primaryFile, aVideoPath);
	assert.equal(allSearch.items[0].localFolder, null);

	// 5. Switch back to dirA (keep), then migrate dirA -> dirC and verify disk move + SQLite path rewrite
	await controller.request('changeOutputDir', {outputDir: dirA, mode: 'keep', source: 'desktop'});
	// Remove nested empty test folder first so migration cleanly tests real content
	await rm(nestedInA, {recursive: true, force: true});

	const migRes = await controller.request('changeOutputDir', {
		outputDir: dirC,
		mode: 'migrate',
		source: 'desktop',
	});
	assert.equal(migRes.settings.outputDir, dirC);
	assert.equal(migRes.migration.updatedWorks, 1);
	const expectedNewPath = path.join(dirC, '教程', 'Video In A.mp4');
	assert.equal(await readFile(expectedNewPath, 'utf8'), 'payload:youtube:a1');
	await assert.rejects(stat(aVideoPath), {code: 'ENOENT'});

	const searchInC = await controller.request('librarySearch', {
		filters: {localFolder: '教程'},
		paginated: true,
	});
	assert.equal(searchInC.items.length, 1);
	assert.equal(searchInC.items[0].primaryFile, expectedNewPath);
	assert.equal(searchInC.items[0].localFolder, '教程');

	const inspectEmptyAfterMig = await inspectOutputDirectoryChange(dirA, dirC, {root: libRoot});
	assert.equal(inspectEmptyAfterMig.isEmpty, true);
});

test('folder safety regressions: whitespace-distinct siblings, root nesting, protected descendants, symlinks, honest move receipts, invalid subfolder cleanup, and chunked archive subfolder', async (t) => {
	const root = await sandbox(t);
	const dataDir = path.join(root, 'data');
	const libRoot = path.join(dataDir, 'library');
	const outputDir = path.join(root, 'Downloads');
	await mkdir(outputDir, {recursive: true});

	// 1. arePathsNested handles filesystem root '/' cleanly
	assert.equal(arePathsNested('/', '/Volumes/External'), true);
	assert.equal(arePathsNested('/Volumes/External', '/'), true);
	assert.equal(arePathsNested('/tmp/a', '/tmp/ab'), false);

	// 2. Whitespace-distinct sibling folders ("Art" vs " Art") never cross-target on delete
	await mkdir(path.join(outputDir, 'Art'), {recursive: true});
	await mkdir(path.join(outputDir, ' Art'), {recursive: true});
	await seedSingleFileWork(libRoot, outputDir, {
		key: 'youtube:art-clean',
		title: 'Art Clean',
		filename: 'clean.mp4',
		subfolder: 'Art',
	});
	await seedSingleFileWork(libRoot, outputDir, {
		key: 'youtube:art-space',
		title: 'Art Space',
		filename: 'space.mp4',
		subfolder: ' Art',
	});
	const delSpace = await deleteDownloadFolder(
		outputDir,
		{folderPath: ' Art', mode: 'trash'},
		{root: libRoot},
	);
	assert.deepEqual(delSpace.removedWorks, ['youtube:art-space']);
	assert.ok(delSpace.trashFiles.includes(path.join(outputDir, ' Art')));
	assert.ok(!delSpace.trashFiles.includes(path.join(outputDir, 'Art')));
	assert.equal(
		(await searchLibrary({}, {root: libRoot})).some((w) => w.key === 'youtube:art-clean'),
		true,
	);

	// 3. Protected work directory and its descendants cannot be targeted by folder/move/download ops
	const workBundleDir = path.join(outputDir, 'Protected Gallery');
	const workBundleChild = path.join(workBundleDir, 'sub');
	await mkdir(workBundleChild, {recursive: true});
	await writeFile(path.join(workBundleDir, '01.jpg'), 'img', 'utf8');
	await seedWork(libRoot, {
		platform: 'xiaohongshu',
		id: 'protected-1',
		key: 'xiaohongshu:protected-1',
		sourceUrl: 'https://www.xiaohongshu.com/explore/protected-1',
		title: 'Protected Gallery',
		author: 'alice',
		kind: 'post',
		body: 'text',
		bodyFormat: 'text',
		bodyComplete: true,
		savedAt: '2026-12-22T00:00:00.000Z',
		topics: [],
		notes: '',
		summary: '',
		translation: '',
		folders: [],
		attachments: [],
		savedDir: workBundleDir,
		savedFiles: [path.join(workBundleDir, '01.jpg')],
	});
	await assert.rejects(
		resolveDownloadTargetDir(outputDir, 'Protected Gallery/sub', {root: libRoot}),
		{code: 'invalid_folder'},
	);
	await assert.rejects(
		moveLibraryWorksToFolder(outputDir, ['youtube:art-clean'], 'Protected Gallery/sub', {
			root: libRoot,
		}),
		{code: 'invalid_folder'},
	);

	// 4. Source symlink rejection + honest move receipts for missing/internal-only works
	const outsideFile = path.join(root, 'secret.txt');
	await writeFile(outsideFile, 'secret', 'utf8');
	const symPath = path.join(outputDir, 'Art', 'escape.mp4');
	await symlink(outsideFile, symPath);
	await seedWork(libRoot, {
		platform: 'youtube',
		id: 'sym-work',
		key: 'youtube:sym-work',
		sourceUrl: 'https://example.com/sym',
		title: 'Sym',
		author: 'a',
		kind: 'video',
		body: '',
		bodyFormat: 'text',
		bodyComplete: true,
		savedAt: '2026-12-22T00:00:00.000Z',
		topics: [],
		notes: '',
		summary: '',
		translation: '',
		folders: [],
		attachments: [],
		savedFiles: [symPath],
	});
	await assert.rejects(
		moveLibraryWorksToFolder(outputDir, ['youtube:sym-work'], '', {root: libRoot}),
		{
			code: 'invalid_folder',
		},
	);

	// Internal-only work (no savedFiles) reports unavailable instead of alreadyInTarget
	await seedWork(libRoot, {
		platform: 'youtube',
		id: 'internal-only',
		key: 'youtube:internal-only',
		sourceUrl: 'https://example.com/internal',
		title: 'Internal',
		author: 'a',
		kind: 'video',
		body: '',
		bodyFormat: 'text',
		bodyComplete: true,
		savedAt: '2026-12-22T00:00:00.000Z',
		topics: [],
		notes: '',
		summary: '',
		translation: '',
		folders: [],
		attachments: [{kind: 'video', path: 'media/internal.mp4'}],
	});
	const internalMove = await moveLibraryWorksToFolder(outputDir, ['youtube:internal-only'], 'Art', {
		root: libRoot,
	});
	assert.deepEqual(internalMove.moved, []);
	assert.deepEqual(internalMove.unavailable, ['youtube:internal-only']);
	assert.deepEqual(internalMove.alreadyInTarget, []);

	// 5. Invalid subfolder in libraryDownloadUrl does not leave a phantom active download
	const controller = await new NativeController({
		directory: dataDir,
		defaultDirectory: outputDir,
	}).initialize();
	t.after(() => controller.close());
	await assert.rejects(
		controller.request('libraryDownloadUrl', {
			url: 'https://example.com/video.mp4',
			subfolder: '../escape',
		}),
		{code: 'invalid_folder'},
	);
	assert.equal(controller.library.urlDownloads.size, 0);
	assert.equal(controller.activeTasksCount(), 0);

	// 6. Large (>350 KiB) chunked submitArchive preserves subfolder inside uploaded JSON payload
	const hugeText = 'x'.repeat(400_000);
	const chunks = [];
	let finishPayload = null;
	await submitArchive(
		{version: 1, items: [{platform: 'x', id: 'big', body: hugeText}]},
		['x:big'],
		null,
		async (method, params) => {
			if (method === 'libraryUploadStart') return {uploadId: 'u1'};
			if (method === 'libraryUploadPart') {
				chunks.push(params.data);
				return {ok: true};
			}
			if (method === 'libraryUploadFinish') {
				const raw = Buffer.concat(chunks.map((c) => Buffer.from(c, 'base64'))).toString('utf8');
				finishPayload = JSON.parse(raw);
				return {id: 'task-1'};
			}
			throw new Error('unexpected rpc: ' + method);
		},
		{feed: false, subfolder: 'Art'},
	);
	assert.equal(finishPayload.subfolder, 'Art');
});
