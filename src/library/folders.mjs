import {constants} from 'node:fs';
import {
	copyFile,
	cp,
	lstat,
	mkdir,
	readdir,
	realpath,
	rename,
	rm,
	rmdir,
	stat,
} from 'node:fs/promises';
import {randomUUID} from 'node:crypto';
import path from 'node:path';
import {openLibrary, problem, transaction} from './storage.mjs';
import {workFile} from './content.mjs';
import {isEmptyPartialShell} from './index.mjs';

const MAX_SEGMENT_LENGTH = 120;
const MAX_FOLDER_DEPTH = 6;
const IGNORED_ENTRIES = new Set(['.DS_Store', '.localized']);

function isIgnoredEntryName(name) {
	return (
		!name ||
		IGNORED_ENTRIES.has(name) ||
		name.startsWith('.') ||
		name.startsWith('.fetchy-write-check-')
	);
}

export function validateFolderName(name) {
	if (typeof name !== 'string') {
		throw problem('invalid_folder', '文件夹名称无效。');
	}
	const trimmed = name.trim();
	if (
		!trimmed ||
		trimmed === '.' ||
		trimmed === '..' ||
		trimmed.startsWith('.') ||
		trimmed.length > MAX_SEGMENT_LENGTH ||
		/[/\\:\0]/.test(trimmed) ||
		/\p{Cc}/u.test(trimmed)
	) {
		throw problem('invalid_folder', '文件夹名称不能包含斜杠、冒号、控制字符或以点开头。');
	}
	return trimmed;
}

export function normalizeRelativeFolder(raw) {
	if (raw === undefined || raw === null || raw === '') return '';
	if (typeof raw !== 'string' || raw.includes('\0') || path.isAbsolute(raw)) {
		throw problem('invalid_folder', '子文件夹路径无效。');
	}
	const parts = raw
		.split('/')
		.map((part) => part.trim())
		.filter(Boolean);
	if (parts.length > MAX_FOLDER_DEPTH) {
		throw problem('invalid_folder', `子文件夹层级不能超过 ${MAX_FOLDER_DEPTH} 层。`);
	}
	const clean = parts.map((part) => validateFolderName(part));
	return clean.join('/');
}

async function canonicalPath(target) {
	try {
		return await realpath(target);
	} catch {
		return path.resolve(target);
	}
}

function isStrictlyInside(parent, child) {
	return child.startsWith(parent + path.sep);
}

export function arePathsNested(a, b) {
	const resolvedA = path.resolve(a);
	const resolvedB = path.resolve(b);
	if (resolvedA === resolvedB) return false;
	return isStrictlyInside(resolvedA, resolvedB) || isStrictlyInside(resolvedB, resolvedA);
}

async function resolveSafeSubfolder(outputDir, relativePath, {mustExist = false} = {}) {
	const baseReal = await canonicalPath(outputDir);
	const rel = normalizeRelativeFolder(relativePath);
	if (!rel) {
		return {baseReal, rel: '', absPath: baseReal};
	}
	const joined = path.resolve(baseReal, ...rel.split('/'));
	if (!isStrictlyInside(baseReal, joined)) {
		throw problem('invalid_folder', '子文件夹路径超出下载目录范围。');
	}
	if (mustExist) {
		let info;
		try {
			info = await lstat(joined);
		} catch (error) {
			if (error?.code === 'ENOENT') throw problem('not_found', '找不到目标子文件夹。');
			throw error;
		}
		if (info.isSymbolicLink() || !info.isDirectory()) {
			throw problem('invalid_folder', '目标不是有效的本地子文件夹。');
		}
		const realJoined = await realpath(joined);
		if (!isStrictlyInside(baseReal, realJoined)) {
			throw problem('invalid_folder', '目标子文件夹超出下载目录范围。');
		}
		return {baseReal, rel, absPath: realJoined};
	}
	// Verify every existing ancestor component stays inside baseReal without symlink escape.
	const segments = rel.split('/');
	let cursor = baseReal;
	for (let i = 0; i < segments.length - 1; i++) {
		cursor = path.join(cursor, segments[i]);
		try {
			const info = await lstat(cursor);
			if (info.isSymbolicLink() || !info.isDirectory()) {
				throw problem('invalid_folder', '父级子文件夹不可用。');
			}
			const realCursor = await realpath(cursor);
			if (!isStrictlyInside(baseReal, realCursor)) {
				throw problem('invalid_folder', '父级子文件夹超出下载目录范围。');
			}
		} catch (error) {
			if (error?.code === 'ENOENT') throw problem('not_found', '找不到父级子文件夹。');
			throw error;
		}
	}
	return {baseReal, rel, absPath: joined};
}

export async function resolveDownloadTargetDir(outputDir, subfolder) {
	const rel = normalizeRelativeFolder(subfolder);
	if (!rel) return outputDir;
	await mkdir(outputDir, {recursive: true});
	const {baseReal, absPath} = await resolveSafeSubfolder(outputDir, rel, {mustExist: false});
	await mkdir(absPath, {recursive: true});
	const realTarget = await realpath(absPath);
	if (!isStrictlyInside(baseReal, realTarget)) {
		throw problem('invalid_folder', '目标下载目录超出允许范围。');
	}
	return realTarget;
}

function workContainerDir(work) {
	if (typeof work?.savedDir === 'string' && work.savedDir) {
		return path.dirname(path.resolve(work.savedDir));
	}
	if (Array.isArray(work?.savedFiles) && work.savedFiles.length) {
		const first = work.savedFiles.find((f) => typeof f === 'string' && f);
		if (first) return path.dirname(path.resolve(first));
	}
	return null;
}

/**
 * Returns the work's relative subfolder under `baseOutputReal`:
 * - `""` when directly in the download root
 * - `"a/b"` when inside a subfolder
 * - `null` when outside `baseOutputReal` or not materialized on disk
 */
export function workLocalFolder(work, baseOutputReal) {
	if (!baseOutputReal) return null;
	const container = workContainerDir(work);
	if (!container) return null;
	const normalizedBase = path.resolve(baseOutputReal);
	if (container === normalizedBase) return '';
	if (!isStrictlyInside(normalizedBase, container)) return null;
	const rel = path.relative(normalizedBase, container);
	if (!rel || rel.startsWith('..') || path.isAbsolute(rel)) return null;
	return rel.split(path.sep).join('/');
}

export function matchesLocalFolderFilter(work, localFolderFilter, baseOutputReal) {
	if (!localFolderFilter || localFolderFilter === '__all__') return true;
	const rel = workLocalFolder(work, baseOutputReal);
	if (localFolderFilter === '__root__') return rel === '';
	if (rel === null) return false;
	const target = normalizeRelativeFolder(localFolderFilter);
	return rel === target || rel.startsWith(target + '/');
}

function collectWorkSavedDirs(works) {
	const savedDirs = new Set();
	for (const work of works) {
		if (typeof work?.savedDir === 'string' && work.savedDir) {
			savedDirs.add(path.resolve(work.savedDir));
		}
	}
	return savedDirs;
}

async function readAllWorks(options) {
	const ctx = await openLibrary(options);
	try {
		return ctx.db
			.prepare('SELECT key, record FROM works')
			.all()
			.map((row) => ({key: row.key, work: JSON.parse(row.record)}))
			.filter(({work}) => !isEmptyPartialShell(work));
	} finally {
		ctx.db.close();
	}
}

export async function listDownloadFolders(outputDir, options = {}) {
	const baseReal = await canonicalPath(outputDir);
	const rows = await readAllWorks(options);
	const works = rows.map((r) => r.work);
	const workSavedDirs = collectWorkSavedDirs(works);

	let allCount = 0;
	let rootCount = 0;
	const directCounts = new Map();
	const subtreeCounts = new Map();

	for (const work of works) {
		allCount++;
		const rel = workLocalFolder(work, baseReal);
		if (rel === '') {
			rootCount++;
		} else if (typeof rel === 'string' && rel.length > 0) {
			directCounts.set(rel, (directCounts.get(rel) ?? 0) + 1);
			const parts = rel.split('/');
			for (let i = 1; i <= parts.length; i++) {
				const prefix = parts.slice(0, i).join('/');
				subtreeCounts.set(prefix, (subtreeCounts.get(prefix) ?? 0) + 1);
			}
		}
	}

	const folders = [];
	const walk = async (dirAbs, parentRel, depth) => {
		if (depth > MAX_FOLDER_DEPTH) return;
		let entries;
		try {
			entries = await readdir(dirAbs, {withFileTypes: true});
		} catch (error) {
			if (error?.code === 'ENOENT' || error?.code === 'EACCES') return;
			throw error;
		}
		entries.sort((a, b) =>
			a.name.localeCompare(b.name, 'zh-CN', {numeric: true, sensitivity: 'base'}),
		);
		for (const entry of entries) {
			if (isIgnoredEntryName(entry.name)) continue;
			if (entry.isSymbolicLink() || !entry.isDirectory()) continue;
			const childAbs = path.join(dirAbs, entry.name);
			if (workSavedDirs.has(path.resolve(childAbs))) continue;
			const rel = parentRel ? `${parentRel}/${entry.name}` : entry.name;
			folders.push({
				path: rel,
				name: entry.name,
				parent: parentRel,
				depth,
				itemCount: directCounts.get(rel) ?? 0,
				totalItemCount: subtreeCounts.get(rel) ?? 0,
			});
			await walk(childAbs, rel, depth + 1);
		}
	};

	await walk(baseReal, '', 0);

	return {
		outputDir: baseReal,
		allCount,
		rootCount,
		folders,
	};
}

export async function createDownloadFolder(outputDir, {parent = '', name}, options = {}) {
	const cleanName = validateFolderName(name);
	const cleanParent = normalizeRelativeFolder(parent);
	const targetRel = cleanParent ? `${cleanParent}/${cleanName}` : cleanName;
	await mkdir(outputDir, {recursive: true});
	const {absPath} = await resolveSafeSubfolder(outputDir, targetRel, {mustExist: false});

	const rows = await readAllWorks(options);
	const workSavedDirs = collectWorkSavedDirs(rows.map((r) => r.work));
	if (workSavedDirs.has(path.resolve(absPath))) {
		throw problem('already_exists', '该名称与已有图文作品目录冲突，请换一个名称。');
	}
	try {
		await lstat(absPath);
		throw problem('already_exists', `子文件夹「${cleanName}」已存在。`);
	} catch (error) {
		if (error?.code !== 'ENOENT') throw error;
	}
	await mkdir(absPath);
	const tree = await listDownloadFolders(outputDir, options);
	return {created: targetRel, ...tree};
}

function rewritePathPrefix(filePath, oldPrefix, newPrefix) {
	if (typeof filePath !== 'string' || !filePath) return filePath;
	const resolved = path.resolve(filePath);
	if (resolved === oldPrefix) return newPrefix;
	if (resolved.startsWith(oldPrefix + path.sep)) {
		return path.join(newPrefix, resolved.slice(oldPrefix.length + 1));
	}
	return filePath;
}

function rewriteWorkByPathMap(work, replacements) {
	let changed = false;
	const applyOne = (value) => {
		if (typeof value !== 'string' || !value) return value;
		const resolved = path.resolve(value);
		for (const [oldPrefix, newPrefix] of replacements) {
			const next = rewritePathPrefix(resolved, oldPrefix, newPrefix);
			if (next !== resolved) {
				changed = true;
				return next;
			}
		}
		return value;
	};
	if (typeof work.savedDir === 'string' && work.savedDir) {
		work.savedDir = applyOne(work.savedDir);
	}
	if (Array.isArray(work.savedFiles)) {
		work.savedFiles = work.savedFiles.map((f) => applyOne(f));
	}
	if (Array.isArray(work.attachments)) {
		for (const a of work.attachments) {
			if (typeof a.savedPath === 'string' && a.savedPath) {
				a.savedPath = applyOne(a.savedPath);
			}
		}
	}
	return changed;
}

export async function renameDownloadFolder(outputDir, {folderPath, newName}, options = {}) {
	const rel = normalizeRelativeFolder(folderPath);
	if (!rel) throw problem('invalid_folder', '不能重命名默认下载根目录。');
	const cleanNewName = validateFolderName(newName);
	const {baseReal, absPath: oldAbs} = await resolveSafeSubfolder(outputDir, rel, {
		mustExist: true,
	});
	const parentRel = rel.includes('/') ? rel.slice(0, rel.lastIndexOf('/')) : '';
	const newRel = parentRel ? `${parentRel}/${cleanNewName}` : cleanNewName;
	const newAbs = path.join(path.dirname(oldAbs), cleanNewName);
	if (!isStrictlyInside(baseReal, newAbs)) {
		throw problem('invalid_folder', '目标路径无效。');
	}
	if (oldAbs === newAbs) {
		const tree = await listDownloadFolders(outputDir, options);
		return {from: rel, to: newRel, updatedWorks: 0, ...tree};
	}

	const isCaseOnlyRename = oldAbs.toLowerCase() === newAbs.toLowerCase();
	if (!isCaseOnlyRename) {
		try {
			await lstat(newAbs);
			throw problem('already_exists', `子文件夹「${cleanNewName}」已存在。`);
		} catch (error) {
			if (error?.code !== 'ENOENT') throw error;
		}
	}

	const ctx = await openLibrary(options);
	let renamedOnDisk = false;
	try {
		const allRows = ctx.db.prepare('SELECT key, record FROM works').all();
		const workSavedDirs = collectWorkSavedDirs(allRows.map((r) => JSON.parse(r.record)));
		if (workSavedDirs.has(path.resolve(oldAbs))) {
			throw problem('invalid_folder', '不能将作品目录当作子文件夹重命名。');
		}

		if (isCaseOnlyRename) {
			const intermediate = path.join(path.dirname(oldAbs), `.fetchy-rename-${randomUUID()}`);
			await rename(oldAbs, intermediate);
			try {
				await rename(intermediate, newAbs);
			} catch (err) {
				await rename(intermediate, oldAbs).catch(() => {});
				throw err;
			}
		} else {
			await rename(oldAbs, newAbs);
		}
		renamedOnDisk = true;

		let updatedWorks = 0;
		const replacements = [[path.resolve(oldAbs), path.resolve(newAbs)]];
		try {
			transaction(ctx.db, () => {
				const update = ctx.db.prepare('UPDATE works SET record=? WHERE key=?');
				for (const row of allRows) {
					const work = JSON.parse(row.record);
					if (rewriteWorkByPathMap(work, replacements)) {
						update.run(JSON.stringify(work), row.key);
						updatedWorks++;
					}
				}
			});
		} catch (dbErr) {
			if (renamedOnDisk) {
				await rename(newAbs, oldAbs).catch(() => {});
			}
			throw dbErr;
		}
		const tree = await listDownloadFolders(outputDir, options);
		return {from: rel, to: newRel, updatedWorks, ...tree};
	} finally {
		ctx.db.close();
	}
}

async function uniqueDestinationPath(targetDir, baseName, isDirectory) {
	const ext = isDirectory ? '' : path.extname(baseName);
	const stem = isDirectory ? baseName : baseName.slice(0, baseName.length - ext.length);
	for (let index = 1; index <= 1000; index++) {
		const candidateName = index === 1 ? baseName : `${stem} (${index})${ext}`;
		const candidate = path.join(targetDir, candidateName);
		try {
			await lstat(candidate);
		} catch (error) {
			if (error?.code === 'ENOENT') return candidate;
			throw error;
		}
	}
	return path.join(targetDir, `${stem}-${randomUUID().slice(0, 8)}${ext}`);
}

async function verifyTreeSizesMatch(srcPath, dstPath) {
	const srcInfo = await lstat(srcPath);
	const dstInfo = await lstat(dstPath);
	if (srcInfo.isFile()) {
		if (!dstInfo.isFile() || srcInfo.size !== dstInfo.size) {
			throw problem('migration_verify_failed', '跨卷迁移校验失败：文件大小不一致。');
		}
		return;
	}
	if (srcInfo.isDirectory()) {
		if (!dstInfo.isDirectory()) {
			throw problem('migration_verify_failed', '跨卷迁移校验失败：目标目录结构不一致。');
		}
		const entries = await readdir(srcPath, {withFileTypes: true});
		for (const entry of entries) {
			if (isIgnoredEntryName(entry.name)) continue;
			await verifyTreeSizesMatch(path.join(srcPath, entry.name), path.join(dstPath, entry.name));
		}
	}
}

/**
 * Moves a file or directory from `src` to `dst`.
 * Uses atomic `rename` on same volume; falls back to copy+verify on `EXDEV` and defers
 * deleting `src` until `deferCleanup` is executed after DB commit.
 */
async function moveEntryAtomicOrCrossVolume(src, dst, {deferredCleanup, rollbackOps}) {
	try {
		await rename(src, dst);
		rollbackOps.push(async () => {
			await rename(dst, src).catch(() => {});
		});
		return {crossVolume: false};
	} catch (error) {
		if (error?.code !== 'EXDEV') throw error;
		const info = await lstat(src);
		if (info.isDirectory()) {
			await cp(src, dst, {recursive: true, errorOnExist: true, force: false});
		} else {
			await copyFile(src, dst, constants.COPYFILE_EXCL);
		}
		rollbackOps.push(async () => {
			await rm(dst, {recursive: true, force: true}).catch(() => {});
		});
		await verifyTreeSizesMatch(src, dst);
		deferredCleanup.push(async () => {
			await rm(src, {recursive: true, force: true}).catch(() => {});
		});
		return {crossVolume: true};
	}
}

export async function moveLibraryWorksToFolder(outputDir, keys, targetFolder, options = {}) {
	if (!Array.isArray(keys) || keys.length === 0 || !keys.every((k) => typeof k === 'string' && k)) {
		throw problem('invalid_options', '请提供要移动的作品列表。');
	}
	await mkdir(outputDir, {recursive: true});
	const targetRel = normalizeRelativeFolder(targetFolder);
	const {absPath: targetAbs} = await resolveSafeSubfolder(outputDir, targetRel, {
		mustExist: Boolean(targetRel),
	});

	const ctx = await openLibrary(options);
	const rollbackOps = [];
	const deferredCleanup = [];
	const rollbackAll = async () => {
		for (const undo of rollbackOps.splice(0).reverse()) {
			await undo();
		}
	};
	try {
		const allRows = ctx.db.prepare('SELECT key, record FROM works').all();
		const workSavedDirs = collectWorkSavedDirs(allRows.map((r) => JSON.parse(r.record)));
		if (targetRel && workSavedDirs.has(path.resolve(targetAbs))) {
			throw problem('invalid_folder', '不能将作品移动到另一个作品目录内。');
		}

		const byKey = new Map(allRows.map((r) => [r.key, JSON.parse(r.record)]));
		const moved = [];
		const skipped = [];
		const updatedRecords = [];

		for (const key of new Set(keys)) {
			const work = byKey.get(key);
			if (!work) continue;
			const currentContainer = workContainerDir(work);
			if (!currentContainer) {
				skipped.push(key);
				continue;
			}
			if (path.resolve(currentContainer) === path.resolve(targetAbs)) {
				skipped.push(key);
				continue;
			}

			if (typeof work.savedDir === 'string' && work.savedDir) {
				let exists = false;
				try {
					exists = (await stat(work.savedDir)).isDirectory();
				} catch {}
				if (!exists) {
					skipped.push(key);
					continue;
				}
				const oldDir = path.resolve(work.savedDir);
				const dstDir = await uniqueDestinationPath(targetAbs, path.basename(oldDir), true);
				await moveEntryAtomicOrCrossVolume(oldDir, dstDir, {deferredCleanup, rollbackOps});
				rewriteWorkByPathMap(work, [[oldDir, dstDir]]);
				updatedRecords.push([key, work]);
				moved.push(key);
			} else if (Array.isArray(work.savedFiles) && work.savedFiles.length > 0) {
				const replacements = [];
				let movedAnyFile = false;
				for (const oldFile of work.savedFiles) {
					if (typeof oldFile !== 'string' || !oldFile) continue;
					let exists = false;
					try {
						exists = (await stat(oldFile)).isFile();
					} catch {}
					if (!exists) continue;
					const resolvedOld = path.resolve(oldFile);
					const dstFile = await uniqueDestinationPath(targetAbs, path.basename(resolvedOld), false);
					await moveEntryAtomicOrCrossVolume(resolvedOld, dstFile, {deferredCleanup, rollbackOps});
					replacements.push([resolvedOld, dstFile]);
					movedAnyFile = true;
				}
				if (!movedAnyFile) {
					skipped.push(key);
					continue;
				}
				rewriteWorkByPathMap(work, replacements);
				updatedRecords.push([key, work]);
				moved.push(key);
			} else {
				skipped.push(key);
			}
		}

		if (updatedRecords.length > 0) {
			transaction(ctx.db, () => {
				const update = ctx.db.prepare('UPDATE works SET record=? WHERE key=?');
				for (const [key, work] of updatedRecords) {
					update.run(JSON.stringify(work), key);
				}
			});
		}

		for (const cleanup of deferredCleanup) {
			await cleanup();
		}

		const tree = await listDownloadFolders(outputDir, options);
		return {moved, skipped, targetFolder: targetRel, ...tree};
	} catch (error) {
		await rollbackAll();
		throw error;
	} finally {
		ctx.db.close();
	}
}

async function removeEmptyDirTree(dirAbs, stopAtAbs) {
	let entries;
	try {
		entries = await readdir(dirAbs, {withFileTypes: true});
	} catch {
		return false;
	}
	for (const entry of entries) {
		const child = path.join(dirAbs, entry.name);
		if (IGNORED_ENTRIES.has(entry.name)) {
			await rm(child, {force: true}).catch(() => {});
			continue;
		}
		if (entry.isDirectory() && !entry.isSymbolicLink()) {
			await removeEmptyDirTree(child, stopAtAbs);
		}
	}
	const remaining = await readdir(dirAbs).catch(() => []);
	if (remaining.length === 0 && path.resolve(dirAbs) !== path.resolve(stopAtAbs)) {
		await rmdir(dirAbs).catch(() => {});
		return true;
	}
	return false;
}

const ownMedia = (root, relative) => {
	const file = path.resolve(root, relative);
	return file.startsWith(path.join(root, 'media') + path.sep) ? file : null;
};

export async function deleteDownloadFolder(
	outputDir,
	{folderPath, mode = 'move_to_root'},
	options = {},
) {
	const rel = normalizeRelativeFolder(folderPath);
	if (!rel) throw problem('invalid_folder', '不能删除默认下载根目录。');
	if (!['move_to_root', 'trash'].includes(mode)) {
		throw problem('invalid_options', '无效的删除模式。');
	}
	const {baseReal, absPath: folderAbs} = await resolveSafeSubfolder(outputDir, rel, {
		mustExist: true,
	});

	const rows = await readAllWorks(options);
	const workSavedDirs = collectWorkSavedDirs(rows.map((r) => r.work));
	if (workSavedDirs.has(path.resolve(folderAbs))) {
		throw problem('invalid_folder', '不能将作品目录当作子文件夹删除。');
	}

	const affectedKeys = rows
		.filter(({work}) => {
			const wRel = workLocalFolder(work, baseReal);
			return wRel === rel || (typeof wRel === 'string' && wRel.startsWith(rel + '/'));
		})
		.map(({key}) => key);

	if (mode === 'move_to_root') {
		let movedCount = 0;
		if (affectedKeys.length > 0) {
			const res = await moveLibraryWorksToFolder(outputDir, affectedKeys, '', options);
			movedCount = res.moved.length;
		}
		const removedDir = await removeEmptyDirTree(folderAbs, baseReal);
		const tree = await listDownloadFolders(outputDir, options);
		return {
			deleted: rel,
			mode,
			movedToRoot: movedCount,
			removedDirectory: removedDir,
			trashFiles: [],
			...tree,
		};
	}

	// mode === 'trash': remove affected works from SQLite and return folder + unshared internal media for macOS Trash.
	const ctx = await openLibrary(options);
	try {
		const wanted = new Set(affectedKeys);
		const removed = [];
		const keptMedia = new Set();
		transaction(ctx.db, () => {
			for (const {key, record} of ctx.db.prepare('SELECT key, record FROM works').all()) {
				const work = JSON.parse(record);
				if (!wanted.has(key)) {
					for (const a of work.attachments ?? []) {
						if (a.path) keptMedia.add(path.resolve(ctx.root, a.path));
					}
					continue;
				}
				removed.push(work);
				ctx.db.prepare('DELETE FROM works WHERE key=?').run(key);
			}
		});
		const trashFiles = new Set([folderAbs]);
		for (const work of removed) {
			trashFiles.add(path.dirname(workFile(ctx.root, work)));
			for (const a of work.attachments ?? []) {
				const file = a.path && ownMedia(ctx.root, a.path);
				if (file && !keptMedia.has(file)) trashFiles.add(file);
			}
		}
		const tree = await listDownloadFolders(outputDir, options);
		return {
			deleted: rel,
			mode,
			removedWorks: removed.map((w) => w.key),
			trashFiles: [...trashFiles],
			...tree,
		};
	} finally {
		ctx.db.close();
	}
}

export async function inspectOutputDirectoryChange(
	currentOutputDir,
	targetOutputDir,
	{activeTasksCount = 0, ...options} = {},
) {
	const oldReal = await canonicalPath(currentOutputDir);
	const newReal = await canonicalPath(targetOutputDir);
	const sameDir = oldReal === newReal;
	const isNested = arePathsNested(oldReal, newReal);

	let fileCount = 0;
	let subfolderCount = 0;
	let visibleEntryCount = 0;
	try {
		const entries = await readdir(oldReal, {withFileTypes: true});
		for (const entry of entries) {
			if (isIgnoredEntryName(entry.name)) continue;
			visibleEntryCount++;
			if (entry.isDirectory() && !entry.isSymbolicLink()) subfolderCount++;
			else fileCount++;
		}
	} catch (error) {
		if (error?.code !== 'ENOENT') throw error;
	}

	const rows = await readAllWorks(options);
	let indexedWorkCount = 0;
	for (const {work} of rows) {
		const rel = workLocalFolder(work, oldReal);
		if (rel !== null) indexedWorkCount++;
	}

	return {
		currentDir: oldReal,
		targetDir: newReal,
		sameDir,
		isNested,
		hasActiveDownloads: activeTasksCount > 0,
		isEmpty: visibleEntryCount === 0,
		visibleEntryCount,
		fileCount,
		subfolderCount,
		indexedWorkCount,
	};
}

export async function migrateOutputDirectory(
	currentOutputDir,
	targetOutputDir,
	{activeTasksCount = 0, ...options} = {},
) {
	if (activeTasksCount > 0) {
		throw problem('busy', '当前有进行中的下载任务，请等待完成后再迁移下载目录。');
	}
	await mkdir(targetOutputDir, {recursive: true});
	const oldReal = await canonicalPath(currentOutputDir);
	const newReal = await canonicalPath(targetOutputDir);
	if (oldReal === newReal) {
		return {oldDir: oldReal, newDir: newReal, movedEntries: 0, updatedWorks: 0};
	}
	if (arePathsNested(oldReal, newReal)) {
		throw problem(
			'nested_directory',
			'新旧下载目录存在嵌套包含关系，无法整库迁移，请选择互不包含的目录或选择「仅对新下载生效」。',
		);
	}

	let entries = [];
	try {
		entries = await readdir(oldReal, {withFileTypes: true});
	} catch (error) {
		if (error?.code !== 'ENOENT') throw error;
	}

	const rollbackOps = [];
	const deferredCleanup = [];
	const rollbackAll = async () => {
		for (const undo of rollbackOps.splice(0).reverse()) {
			await undo();
		}
	};
	const replacements = [];
	let movedEntries = 0;

	const ctx = await openLibrary(options);
	try {
		for (const entry of entries) {
			if (isIgnoredEntryName(entry.name)) continue;
			const src = path.join(oldReal, entry.name);
			const isDir = entry.isDirectory() && !entry.isSymbolicLink();
			const dst = await uniqueDestinationPath(newReal, entry.name, isDir);
			await moveEntryAtomicOrCrossVolume(src, dst, {deferredCleanup, rollbackOps});
			replacements.push([path.resolve(src), path.resolve(dst)]);
			movedEntries++;
		}

		let updatedWorks = 0;
		const allRows = ctx.db.prepare('SELECT key, record FROM works').all();
		transaction(ctx.db, () => {
			const update = ctx.db.prepare('UPDATE works SET record=? WHERE key=?');
			for (const row of allRows) {
				const work = JSON.parse(row.record);
				if (rewriteWorkByPathMap(work, replacements)) {
					update.run(JSON.stringify(work), row.key);
					updatedWorks++;
				}
			}
		});

		for (const cleanup of deferredCleanup) {
			await cleanup();
		}

		return {
			oldDir: oldReal,
			newDir: newReal,
			movedEntries,
			updatedWorks,
		};
	} catch (error) {
		await rollbackAll();
		throw error;
	} finally {
		ctx.db.close();
	}
}
