import {constants} from 'node:fs';
import {
	copyFile,
	cp,
	link,
	lstat,
	mkdir,
	readdir,
	readFile,
	realpath,
	rename,
	rm,
	rmdir,
	unlink,
	writeFile,
} from 'node:fs/promises';
import {randomUUID} from 'node:crypto';
import path from 'node:path';
import {openLibrary, problem, transaction} from './storage.mjs';
import {workFile} from './content.mjs';
import {isEmptyPartialShell} from './index.mjs';

const MAX_SEGMENT_LENGTH = 120;
const MAX_FOLDER_DEPTH = 6;
const MAX_LISTED_FOLDERS = 500;
const IGNORED_ENTRIES = new Set(['.DS_Store', '.localized']);
const MIGRATION_JOURNAL_NAME = 'migration-journal.json';

function isIgnoredEntryName(name) {
	return (
		!name ||
		IGNORED_ENTRIES.has(name) ||
		name.startsWith('.') ||
		name.startsWith('.fetchy-write-check-')
	);
}

/**
 * Validates a single existing filesystem folder segment without altering whitespace.
 * Preserving exact Finder names prevents accidentally targeting a sibling folder
 * when names differ only by leading or trailing spaces.
 */
function validateSegmentExact(segment) {
	if (typeof segment !== 'string') {
		throw problem('invalid_folder', '文件夹名称无效。');
	}
	if (
		!segment ||
		!segment.trim() ||
		segment === '.' ||
		segment === '..' ||
		segment.startsWith('.') ||
		segment.length > MAX_SEGMENT_LENGTH ||
		/[/\\:\0]/.test(segment) ||
		/\p{Cc}/u.test(segment)
	) {
		throw problem('invalid_folder', '文件夹名称不能包含斜杠、冒号、控制字符或以点开头。');
	}
	return segment;
}

/**
 * Validates a user-entered folder name for creation or renaming (trims outer spaces).
 */
export function validateFolderName(name) {
	if (typeof name !== 'string') {
		throw problem('invalid_folder', '文件夹名称无效。');
	}
	return validateSegmentExact(name.trim());
}

/**
 * Normalizes a relative subfolder path while preserving exact segment names on disk.
 */
export function normalizeRelativeFolder(raw) {
	if (raw === undefined || raw === null || raw === '') return '';
	if (typeof raw !== 'string' || raw.includes('\0') || path.isAbsolute(raw)) {
		throw problem('invalid_folder', '子文件夹路径无效。');
	}
	// Strip only leading/trailing slashes if someone passes "a/b/" while rejecting "//" or traversal.
	const trimmedSlashes = raw.replace(/^\/+|\/+$/g, '');
	if (!trimmedSlashes) return '';
	const parts = trimmedSlashes.split('/');
	if (parts.some((p) => !p)) {
		throw problem('invalid_folder', '子文件夹路径包含无效空段。');
	}
	if (parts.length > MAX_FOLDER_DEPTH) {
		throw problem('invalid_folder', `子文件夹层级不能超过 ${MAX_FOLDER_DEPTH} 层。`);
	}
	const clean = parts.map((part) => validateSegmentExact(part));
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
	const rel = path.relative(path.resolve(parent), path.resolve(child));
	return Boolean(rel) && rel !== '..' && !rel.startsWith('..' + path.sep) && !path.isAbsolute(rel);
}

function isSameOrInside(parent, child) {
	const p = path.resolve(parent);
	const c = path.resolve(child);
	return p === c || isStrictlyInside(p, c);
}

export function arePathsNested(a, b) {
	const resolvedA = path.resolve(a);
	const resolvedB = path.resolve(b);
	if (resolvedA === resolvedB) return false;
	return isStrictlyInside(resolvedA, resolvedB) || isStrictlyInside(resolvedB, resolvedA);
}

/**
 * Verifies every path segment from `baseReal` down to `targetAbs` has no symlinks.
 */
async function assertNoSymlinkSegmentsInside(baseReal, targetAbs, {allowMissingLeaf = false} = {}) {
	if (!isStrictlyInside(baseReal, targetAbs)) {
		throw problem('invalid_folder', '目标路径超出下载目录范围。');
	}
	const rel = path.relative(baseReal, targetAbs);
	const segments = rel.split(path.sep).filter(Boolean);
	let cursor = baseReal;
	for (let i = 0; i < segments.length; i++) {
		cursor = path.join(cursor, segments[i]);
		const isLeaf = i === segments.length - 1;
		try {
			const info = await lstat(cursor);
			if (info.isSymbolicLink()) {
				throw problem('invalid_folder', '不允许操作符号链接路径。');
			}
			if (!isLeaf && !info.isDirectory()) {
				throw problem('invalid_folder', '父级路径不是有效文件夹。');
			}
		} catch (error) {
			if (error?.code === 'ENOENT' && isLeaf && allowMissingLeaf) {
				return;
			}
			if (error?.code === 'ENOENT') {
				throw problem('not_found', isLeaf ? '找不到目标子文件夹。' : '找不到父级子文件夹。');
			}
			throw error;
		}
	}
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
		await assertNoSymlinkSegmentsInside(baseReal, joined, {allowMissingLeaf: false});
		const info = await lstat(joined);
		if (!info.isDirectory()) {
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

export async function resolveDownloadTargetDir(outputDir, subfolder, options = {}) {
	const rel = normalizeRelativeFolder(subfolder);
	if (!rel) return outputDir;
	await mkdir(outputDir, {recursive: true});
	const {baseReal, absPath} = await resolveSafeSubfolder(outputDir, rel, {mustExist: false});
	// Reject targeting an indexed work bundle directory or any descendant beneath it.
	if (options.checkProtectedWorks !== false) {
		const rows = await readAllWorks(options);
		const workSavedDirs = collectWorkSavedDirs(rows.map((r) => r.work));
		if (isProtectedWorkDir(workSavedDirs, absPath)) {
			throw problem('invalid_folder', '不能将下载目标设为已有作品目录或其子目录。');
		}
	}
	try {
		const existing = await lstat(absPath);
		if (existing.isSymbolicLink() || !existing.isDirectory()) {
			throw problem('invalid_folder', '目标子文件夹不是有效的本地目录。');
		}
	} catch (error) {
		if (error?.code !== 'ENOENT') throw error;
		await mkdir(absPath, {recursive: true});
	}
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
	if (Array.isArray(work?.attachments)) {
		const ext = work.attachments.find((a) => typeof a?.savedPath === 'string' && a.savedPath);
		if (ext) return path.dirname(path.resolve(ext.savedPath));
	}
	return null;
}

function collectExternalFiles(work) {
	const files = [];
	const seen = new Set();
	if (Array.isArray(work?.savedFiles)) {
		for (const f of work.savedFiles) {
			if (typeof f === 'string' && f) {
				const resolved = path.resolve(f);
				if (!seen.has(resolved)) {
					seen.add(resolved);
					files.push(resolved);
				}
			}
		}
	}
	if (Array.isArray(work?.attachments)) {
		for (const a of work.attachments) {
			if (typeof a?.savedPath === 'string' && a.savedPath) {
				const resolved = path.resolve(a.savedPath);
				if (!seen.has(resolved)) {
					seen.add(resolved);
					files.push(resolved);
				}
			}
		}
	}
	return files;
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

export function matchesLocalFolderFilter(
	work,
	localFolderFilter,
	baseOutputReal,
	{scope = null} = {},
) {
	if (scope === 'all') return true;
	if (scope === 'root') return workLocalFolder(work, baseOutputReal) === '';
	if (scope === 'folder') {
		const rel = workLocalFolder(work, baseOutputReal);
		if (rel === null) return false;
		const target = normalizeRelativeFolder(localFolderFilter);
		return rel === target || rel.startsWith(target + '/');
	}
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

function isProtectedWorkDir(workSavedDirs, candidateAbs) {
	const resolved = path.resolve(candidateAbs);
	for (const savedDir of workSavedDirs) {
		if (isSameOrInside(savedDir, resolved)) return true;
	}
	return false;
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
	const indexedPaths = new Set();
	for (const work of works) {
		if (typeof work?.savedDir === 'string' && work.savedDir) {
			indexedPaths.add(path.resolve(work.savedDir));
		}
		for (const f of collectExternalFiles(work)) {
			indexedPaths.add(f);
		}
	}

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

	const maxFolders =
		typeof options.maxFolders === 'number' && options.maxFolders > 0
			? Math.min(options.maxFolders, MAX_LISTED_FOLDERS)
			: MAX_LISTED_FOLDERS;
	const folders = [];
	let truncated = false;

	const walk = async (dirAbs, parentRel, depth) => {
		if (depth >= MAX_FOLDER_DEPTH || truncated) return;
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
			if (truncated) break;
			if (isIgnoredEntryName(entry.name)) continue;
			if (entry.isSymbolicLink() || !entry.isDirectory()) continue;
			const childAbs = path.join(dirAbs, entry.name);
			if (isProtectedWorkDir(workSavedDirs, childAbs)) continue;
			if (folders.length >= maxFolders) {
				truncated = true;
				break;
			}
			const rel = parentRel ? `${parentRel}/${entry.name}` : entry.name;
			// Inspect immediate children to detect unindexed Finder files for honest delete dialogs.
			let unindexedFileCount = 0;
			try {
				const subEntries = await readdir(childAbs, {withFileTypes: true});
				for (const sub of subEntries) {
					if (isIgnoredEntryName(sub.name)) continue;
					if (sub.isDirectory() && !sub.isSymbolicLink()) continue;
					const subAbs = path.resolve(path.join(childAbs, sub.name));
					if (!indexedPaths.has(subAbs)) unindexedFileCount++;
				}
			} catch {}
			folders.push({
				path: rel,
				name: entry.name,
				parent: parentRel,
				depth,
				itemCount: directCounts.get(rel) ?? 0,
				totalItemCount: subtreeCounts.get(rel) ?? 0,
				unindexedFileCount,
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
		truncated,
	};
}

async function safeListFolders(outputDir, options) {
	try {
		return await listDownloadFolders(outputDir, options);
	} catch {
		return {
			outputDir: await canonicalPath(outputDir),
			allCount: 0,
			rootCount: 0,
			folders: [],
			truncated: false,
			refreshFailed: true,
		};
	}
}

export async function createDownloadFolder(outputDir, {parent = '', name}, options = {}) {
	const cleanName = validateFolderName(name);
	const cleanParent = normalizeRelativeFolder(parent);
	const targetRel = cleanParent ? `${cleanParent}/${cleanName}` : cleanName;
	await mkdir(outputDir, {recursive: true});
	const {absPath} = await resolveSafeSubfolder(outputDir, targetRel, {mustExist: false});

	const rows = await readAllWorks(options);
	const workSavedDirs = collectWorkSavedDirs(rows.map((r) => r.work));
	if (isProtectedWorkDir(workSavedDirs, absPath)) {
		throw problem('already_exists', '该名称与已有图文作品目录冲突，请换一个名称。');
	}
	try {
		await lstat(absPath);
		throw problem('already_exists', `子文件夹「${cleanName}」已存在。`);
	} catch (error) {
		if (error?.code !== 'ENOENT') throw error;
	}
	await mkdir(absPath);
	const tree = await safeListFolders(outputDir, options);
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
		const tree = await safeListFolders(outputDir, options);
		return {from: rel, to: newRel, updatedWorks: 0, ...tree};
	}

	const oldStat = await lstat(oldAbs);
	let isCaseOnlySameInode = false;
	try {
		const existingStat = await lstat(newAbs);
		if (existingStat.dev === oldStat.dev && existingStat.ino === oldStat.ino) {
			isCaseOnlySameInode = true;
		} else {
			throw problem('already_exists', `子文件夹「${cleanNewName}」已存在。`);
		}
	} catch (error) {
		if (error?.code !== 'ENOENT') throw error;
	}

	const ctx = await openLibrary(options);
	const rollbackOps = [];
	const rollbackAll = async () => {
		for (const undo of rollbackOps.splice(0).reverse()) {
			await undo();
		}
	};
	let committed = false;
	let updatedWorks = 0;

	try {
		const allRows = ctx.db.prepare('SELECT key, record FROM works').all();
		const workSavedDirs = collectWorkSavedDirs(allRows.map((r) => JSON.parse(r.record)));
		if (isProtectedWorkDir(workSavedDirs, oldAbs) || isProtectedWorkDir(workSavedDirs, newAbs)) {
			throw problem('invalid_folder', '不能将作品目录当作子文件夹重命名。');
		}

		if (isCaseOnlySameInode) {
			const tmpAbs = path.join(path.dirname(oldAbs), `.fetchy-rename-${randomUUID().slice(0, 8)}`);
			await rename(oldAbs, tmpAbs);
			rollbackOps.push(async () => {
				await rename(tmpAbs, oldAbs).catch(() => {});
			});
			await rename(tmpAbs, newAbs);
			rollbackOps.length = 0;
			rollbackOps.push(async () => {
				const revTmp = path.join(
					path.dirname(oldAbs),
					`.fetchy-rename-${randomUUID().slice(0, 8)}`,
				);
				await rename(newAbs, revTmp).catch(() => {});
				await rename(revTmp, oldAbs).catch(() => {});
			});
		} else {
			await rename(oldAbs, newAbs);
			rollbackOps.push(async () => {
				try {
					await lstat(oldAbs);
				} catch (err) {
					if (err?.code === 'ENOENT') {
						await rename(newAbs, oldAbs).catch(() => {});
					}
				}
			});
		}

		const realNewAbs = await canonicalPath(newAbs);
		const replacements = [[path.resolve(oldAbs), path.resolve(realNewAbs)]];

		// Re-read fresh records inside the transaction so concurrent metadata edits are never clobbered.
		transaction(ctx.db, () => {
			const freshRows = ctx.db.prepare('SELECT key, record FROM works').all();
			const update = ctx.db.prepare('UPDATE works SET record=? WHERE key=?');
			for (const row of freshRows) {
				const work = JSON.parse(row.record);
				if (rewriteWorkByPathMap(work, replacements)) {
					update.run(JSON.stringify(work), row.key);
					updatedWorks++;
				}
			}
		});
		committed = true;
		rollbackOps.length = 0;
	} catch (error) {
		if (!committed) {
			await rollbackAll();
		}
		throw error;
	} finally {
		ctx.db.close();
	}

	const tree = await safeListFolders(outputDir, options);
	return {from: rel, to: newRel, updatedWorks, ...tree};
}

function splitBaseName(baseName, isDirectory) {
	if (isDirectory) return {stem: baseName, ext: ''};
	const ext = path.extname(baseName);
	const stem = ext ? baseName.slice(0, -ext.length) : baseName;
	return {stem, ext};
}

async function assertTreeContainsNoSymlinks(rootPath) {
	const info = await lstat(rootPath);
	if (info.isSymbolicLink()) {
		throw problem('invalid_folder', '不允许移动包含符号链接的文件或目录。');
	}
	if (!info.isDirectory()) return;
	const entries = await readdir(rootPath, {withFileTypes: true});
	for (const entry of entries) {
		await assertTreeContainsNoSymlinks(path.join(rootPath, entry.name));
	}
}

async function verifyTreeSizesMatch(srcPath, dstPath) {
	const srcInfo = await lstat(srcPath);
	const dstInfo = await lstat(dstPath);
	if (srcInfo.isSymbolicLink() || dstInfo.isSymbolicLink()) {
		throw problem('migration_verify_failed', '跨卷迁移校验失败：检测到不支持的符号链接。');
	}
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
			await verifyTreeSizesMatch(path.join(srcPath, entry.name), path.join(dstPath, entry.name));
		}
	}
}

async function safeRollbackMove(dst, src) {
	try {
		await lstat(src);
		// Something already appeared at src; do not overwrite it during rollback.
		return;
	} catch (error) {
		if (error?.code !== 'ENOENT') return;
	}
	await rename(dst, src).catch(() => {});
}

/**
 * Moves a regular file or directory from `src` to `dst` without overwriting an existing destination.
 * - Rejects symlinks explicitly.
 * - Uses atomic no-clobber `link + unlink` for regular files on the same volume.
 * - Falls back to copy+verify on `EXDEV`, registering cleanup BEFORE copying and deferring
 *   source deletion until after SQLite commits.
 */
async function moveEntryNoClobber(src, dst, {deferredCleanup, rollbackOps}) {
	const info = await lstat(src);
	if (info.isSymbolicLink()) {
		throw problem('invalid_folder', '不支持移动符号链接。');
	}
	if (info.isDirectory()) {
		await assertTreeContainsNoSymlinks(src);
	}

	const tryCrossVolumeCopy = async () => {
		if (info.isDirectory()) {
			// Copy into an exclusively-owned staging directory on the destination volume,
			// verify completely, then atomically rename into `dst` (never merging into an existing dir).
			const stagingDir = path.join(path.dirname(dst), `.fetchy-stage-${randomUUID().slice(0, 12)}`);
			await mkdir(stagingDir);
			let renamedToDst = false;
			const undo = async () => {
				if (renamedToDst) {
					await rm(dst, {recursive: true, force: true}).catch(() => {});
				} else {
					await rm(stagingDir, {recursive: true, force: true}).catch(() => {});
				}
			};
			rollbackOps.push(undo);
			try {
				const subEntries = await readdir(src, {withFileTypes: true});
				for (const sub of subEntries) {
					await cp(path.join(src, sub.name), path.join(stagingDir, sub.name), {
						recursive: true,
						errorOnExist: true,
						force: false,
					});
				}
				await verifyTreeSizesMatch(src, stagingDir);
				try {
					await lstat(dst);
					const existsErr = new Error('Destination already exists');
					existsErr.code = 'EEXIST';
					throw existsErr;
				} catch (statErr) {
					if (statErr?.code !== 'ENOENT') throw statErr;
				}
				await rename(stagingDir, dst);
				renamedToDst = true;
			} catch (copyErr) {
				if (copyErr?.code === 'EEXIST') {
					rollbackOps.pop();
					await rm(stagingDir, {recursive: true, force: true}).catch(() => {});
				}
				throw copyErr;
			}
			deferredCleanup.push(async () => {
				await rm(src, {recursive: true, force: true});
			});
			return {crossVolume: true};
		}

		// Regular file cross-volume copy: copyFile(COPYFILE_EXCL) atomically fails with EEXIST
		// without touching any pre-existing destination.
		let dstOwned = false;
		rollbackOps.push(async () => {
			if (dstOwned) {
				await rm(dst, {recursive: true, force: true}).catch(() => {});
			}
		});
		try {
			await copyFile(src, dst, constants.COPYFILE_EXCL);
			dstOwned = true;
		} catch (copyErr) {
			if (copyErr?.code === 'EEXIST') {
				rollbackOps.pop();
				throw copyErr;
			}
			throw copyErr;
		}
		await verifyTreeSizesMatch(src, dst);
		deferredCleanup.push(async () => {
			await rm(src, {recursive: true, force: true});
		});
		return {crossVolume: true};
	};

	if (info.isFile()) {
		try {
			await link(src, dst);
		} catch (error) {
			if (error?.code === 'EXDEV') {
				return tryCrossVolumeCopy();
			}
			if (error?.code === 'EEXIST') {
				throw error;
			}
			if (error?.code === 'EPERM' || error?.code === 'ENOTSUP') {
				// Filesystem without hardlink support: check ENOENT then rename.
				try {
					await lstat(dst);
					const existsErr = new Error('Destination already exists');
					existsErr.code = 'EEXIST';
					throw existsErr;
				} catch (statErr) {
					if (statErr?.code !== 'ENOENT') throw statErr;
				}
				try {
					await rename(src, dst);
				} catch (renameErr) {
					if (renameErr?.code === 'EXDEV') return tryCrossVolumeCopy();
					throw renameErr;
				}
				rollbackOps.push(() => safeRollbackMove(dst, src));
				return {crossVolume: false};
			}
			throw error;
		}
		rollbackOps.push(async () => {
			try {
				await lstat(src);
				// src still exists, just remove the new link at dst
				await unlink(dst).catch(() => {});
			} catch (err) {
				if (err?.code === 'ENOENT') {
					await safeRollbackMove(dst, src);
				}
			}
		});
		await unlink(src);
		return {crossVolume: false};
	}

	// Directory move: ensure dst does not exist before rename.
	try {
		await lstat(dst);
		const existsErr = new Error('Destination already exists');
		existsErr.code = 'EEXIST';
		throw existsErr;
	} catch (error) {
		if (error?.code !== 'ENOENT') throw error;
	}
	try {
		await rename(src, dst);
		rollbackOps.push(() => safeRollbackMove(dst, src));
		return {crossVolume: false};
	} catch (error) {
		if (error?.code === 'EXDEV') {
			return tryCrossVolumeCopy();
		}
		throw error;
	}
}

async function moveIntoDirUnique(src, targetDir, baseName, isDirectory, state) {
	const {stem, ext} = splitBaseName(baseName, isDirectory);
	for (let attempt = 1; attempt <= 1000; attempt++) {
		const candidateName = attempt === 1 ? baseName : `${stem} (${attempt})${ext}`;
		const dst = path.join(targetDir, candidateName);
		try {
			await moveEntryNoClobber(src, dst, state);
			return dst;
		} catch (error) {
			if (error?.code === 'EEXIST' || error?.code === 'ENOTEMPTY') continue;
			throw error;
		}
	}
	const fallbackDst = path.join(targetDir, `${stem}-${randomUUID().slice(0, 8)}${ext}`);
	await moveEntryNoClobber(src, fallbackDst, state);
	return fallbackDst;
}

/**
 * Validates that a source file/dir is not a symlink and has no symlink ancestors inside `baseReal`.
 */
async function validateSourcePath(srcAbs, baseReal) {
	const info = await lstat(srcAbs);
	if (info.isSymbolicLink()) {
		throw problem('invalid_folder', '不允许移动符号链接文件。');
	}
	if (isStrictlyInside(baseReal, srcAbs)) {
		await assertNoSymlinkSegmentsInside(baseReal, srcAbs, {allowMissingLeaf: false});
	} else {
		// External legacy file outside current outputDir: verify no symlink along the user path
		// (ignoring macOS canonical top-level aliases like /var -> /private/var, /tmp -> /private/tmp).
		const resolvedSrc = path.resolve(srcAbs);
		const realSrc = await realpath(resolvedSrc);
		const stripPrivatePrefix = (p) =>
			p.startsWith('/private/var/') || p.startsWith('/private/tmp/')
				? p.slice('/private'.length)
				: p;
		if (stripPrivatePrefix(realSrc) !== stripPrivatePrefix(resolvedSrc)) {
			throw problem('invalid_folder', '源文件路径包含符号链接，已拒绝移动。');
		}
	}
	return info;
}

/**
 * Allocates a shared collision suffix index for a group of companion files (e.g., video.mp4 + video.en.vtt)
 * so subtitle sidecars remain paired with their video when moved into a folder with an existing file.
 */
async function planCompanionDestinations(files, targetDir) {
	const basenames = files.map((f) => path.basename(f));
	// Check if all base names are free as-is first.
	let collision = false;
	for (const name of basenames) {
		try {
			await lstat(path.join(targetDir, name));
			collision = true;
			break;
		} catch (err) {
			if (err?.code !== 'ENOENT') throw err;
		}
	}
	if (!collision) {
		return files.map((f, i) => ({src: f, preferredName: basenames[i]}));
	}
	// Find a single numeric suffix free for all files in the group.
	for (let index = 2; index <= 1000; index++) {
		let allFree = true;
		const candidates = [];
		for (const name of basenames) {
			const {stem, ext} = splitBaseName(name, false);
			const nextName = `${stem} (${index})${ext}`;
			candidates.push(nextName);
			try {
				await lstat(path.join(targetDir, nextName));
				allFree = false;
				break;
			} catch (err) {
				if (err?.code !== 'ENOENT') throw err;
			}
		}
		if (allFree) {
			return files.map((f, i) => ({src: f, preferredName: candidates[i]}));
		}
	}
	return files.map((f, i) => ({src: f, preferredName: basenames[i]}));
}

export async function moveLibraryWorksToFolder(outputDir, keys, targetFolder, options = {}) {
	if (!Array.isArray(keys) || keys.length === 0 || !keys.every((k) => typeof k === 'string' && k)) {
		throw problem('invalid_options', '请提供要移动的作品列表。');
	}
	await mkdir(outputDir, {recursive: true});
	const targetRel = normalizeRelativeFolder(targetFolder);
	const {baseReal, absPath: targetAbs} = await resolveSafeSubfolder(outputDir, targetRel, {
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
	let committed = false;

	const moved = [];
	const alreadyInTarget = [];
	const missing = [];
	const unavailable = [];
	const keyReplacements = new Map();

	try {
		const allRows = ctx.db.prepare('SELECT key, record FROM works').all();
		const workSavedDirs = collectWorkSavedDirs(allRows.map((r) => JSON.parse(r.record)));
		if (targetRel && isProtectedWorkDir(workSavedDirs, targetAbs)) {
			throw problem('invalid_folder', '不能将作品移动到另一个作品目录或其子目录内。');
		}

		const byKey = new Map(allRows.map((r) => [r.key, JSON.parse(r.record)]));

		for (const key of new Set(keys)) {
			const work = byKey.get(key);
			if (!work) {
				missing.push(key);
				continue;
			}

			if (typeof work.savedDir === 'string' && work.savedDir) {
				const oldDir = path.resolve(work.savedDir);
				let info;
				try {
					info = await validateSourcePath(oldDir, baseReal);
				} catch (err) {
					if (err?.code === 'ENOENT') {
						missing.push(key);
						continue;
					}
					throw err;
				}
				if (!info.isDirectory()) {
					missing.push(key);
					continue;
				}
				if (path.dirname(oldDir) === path.resolve(targetAbs)) {
					alreadyInTarget.push(key);
					continue;
				}
				const dstDir = await moveIntoDirUnique(oldDir, targetAbs, path.basename(oldDir), true, {
					deferredCleanup,
					rollbackOps,
				});
				keyReplacements.set(key, [[oldDir, dstDir]]);
				moved.push(key);
				continue;
			}

			const extFiles = collectExternalFiles(work);
			if (extFiles.length === 0) {
				unavailable.push(key);
				continue;
			}

			// Preflight all files belonging to this work before moving any of them.
			const existingToMove = [];
			let allAlreadyInTarget = true;
			let missingCount = 0;

			for (const oldFile of extFiles) {
				let info;
				try {
					info = await validateSourcePath(oldFile, baseReal);
				} catch (err) {
					if (err?.code === 'ENOENT') {
						missingCount++;
						allAlreadyInTarget = false;
						continue;
					}
					throw err;
				}
				if (!info.isFile()) {
					missingCount++;
					allAlreadyInTarget = false;
					continue;
				}
				if (path.dirname(oldFile) === path.resolve(targetAbs)) {
					continue;
				}
				allAlreadyInTarget = false;
				existingToMove.push(oldFile);
			}

			if (allAlreadyInTarget) {
				alreadyInTarget.push(key);
				continue;
			}
			if (existingToMove.length === 0 || missingCount > 0) {
				// Avoid splitting a partially missing multi-file work across directories.
				missing.push(key);
				continue;
			}

			const planned = await planCompanionDestinations(existingToMove, targetAbs);
			const replacements = [];
			for (const {src, preferredName} of planned) {
				const dstFile = await moveIntoDirUnique(src, targetAbs, preferredName, false, {
					deferredCleanup,
					rollbackOps,
				});
				replacements.push([src, dstFile]);
			}
			keyReplacements.set(key, replacements);
			moved.push(key);
		}

		if (keyReplacements.size > 0) {
			// Re-read fresh records inside BEGIN IMMEDIATE transaction to avoid overwriting concurrent updates.
			transaction(ctx.db, () => {
				const select = ctx.db.prepare('SELECT record FROM works WHERE key=?');
				const update = ctx.db.prepare('UPDATE works SET record=? WHERE key=?');
				for (const [key, replacements] of keyReplacements) {
					const row = select.get(key);
					if (!row) continue;
					const freshWork = JSON.parse(row.record);
					if (rewriteWorkByPathMap(freshWork, replacements)) {
						update.run(JSON.stringify(freshWork), key);
					}
				}
			});
		}
		committed = true;
		rollbackOps.length = 0;
	} catch (error) {
		if (!committed) {
			await rollbackAll();
		}
		throw error;
	} finally {
		ctx.db.close();
	}

	// Post-commit phase: cleanup and folder refresh NEVER trigger rollback of committed moves.
	const cleanupWarnings = [];
	for (const cleanup of deferredCleanup) {
		try {
			await cleanup();
		} catch (err) {
			cleanupWarnings.push(err?.message || String(err));
		}
	}

	const tree = await safeListFolders(outputDir, options);
	const skipped = [...alreadyInTarget, ...missing, ...unavailable];
	return {
		moved,
		skipped,
		alreadyInTarget,
		missing,
		unavailable,
		targetFolder: targetRel,
		...(cleanupWarnings.length ? {cleanupWarnings} : {}),
		...tree,
	};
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
	const remaining = await readdir(dirAbs).catch(() => null);
	if (
		Array.isArray(remaining) &&
		remaining.length === 0 &&
		path.resolve(dirAbs) !== path.resolve(stopAtAbs)
	) {
		try {
			await rmdir(dirAbs);
			return true;
		} catch {
			return false;
		}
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
	if (isProtectedWorkDir(workSavedDirs, folderAbs)) {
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
		const tree = await safeListFolders(outputDir, options);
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
	const removed = [];
	let trashFiles = [];
	try {
		const wanted = new Set(affectedKeys);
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
		const fileSet = new Set([folderAbs]);
		for (const work of removed) {
			fileSet.add(path.dirname(workFile(ctx.root, work)));
			for (const a of work.attachments ?? []) {
				const file = a.path && ownMedia(ctx.root, a.path);
				if (file && !keptMedia.has(file)) fileSet.add(file);
			}
		}
		trashFiles = [...fileSet];
	} finally {
		ctx.db.close();
	}

	const tree = await safeListFolders(outputDir, options);
	return {
		deleted: rel,
		mode,
		removedWorks: removed.map((w) => w.key),
		trashFiles,
		...tree,
	};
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

async function writeMigrationJournal(root, data) {
	const journalPath = path.join(root, MIGRATION_JOURNAL_NAME);
	const tmpPath = `${journalPath}.${randomUUID().slice(0, 8)}.tmp`;
	await writeFile(tmpPath, JSON.stringify(data, null, 2) + '\n', 'utf8');
	await rename(tmpPath, journalPath);
	return journalPath;
}

export async function recoverPendingMigration(options = {}) {
	const ctx = await openLibrary(options);
	const journalPath = path.join(ctx.root, MIGRATION_JOURNAL_NAME);
	let raw;
	try {
		raw = await readFile(journalPath, 'utf8');
	} catch (err) {
		ctx.db.close();
		if (err?.code === 'ENOENT') return null;
		throw err;
	}
	let journal;
	try {
		journal = JSON.parse(raw);
	} catch {
		ctx.db.close();
		await unlink(journalPath).catch(() => {});
		return null;
	}
	// Check SQLite's authoritative atomic commit marker first so recovery NEVER rolls back committed moves.
	let sqliteCommitted = false;
	try {
		ctx.db.exec(
			'CREATE TABLE IF NOT EXISTS migration_commits (id TEXT PRIMARY KEY, new_dir TEXT NOT NULL, committed_at TEXT NOT NULL)',
		);
		if (typeof journal?.migrationId === 'string' && journal.migrationId) {
			const hit = ctx.db
				.prepare('SELECT id FROM migration_commits WHERE id = ?')
				.get(journal.migrationId);
			sqliteCommitted = Boolean(hit?.id);
		}
	} finally {
		ctx.db.close();
	}

	if (journal?.phase === 'settings_persisted' && Array.isArray(journal.deferredSourceRemovals)) {
		const remaining = [];
		for (const src of journal.deferredSourceRemovals) {
			try {
				await rm(src, {recursive: true, force: true});
			} catch {
				remaining.push(src);
			}
		}
		if (remaining.length === 0) {
			await unlink(journalPath).catch(() => {});
			return {recovered: true, phase: 'settings_persisted', newDir: journal.newDir};
		}
		await writeMigrationJournal(path.dirname(journalPath), {
			...journal,
			deferredSourceRemovals: remaining,
		});
		return {
			recovered: false,
			phase: 'settings_persisted',
			newDir: journal.newDir,
			remainingCleanup: remaining,
		};
	}

	if (journal?.phase === 'moving' && !sqliteCommitted) {
		const pairs = Array.isArray(journal.movedPairs) ? [...journal.movedPairs] : [];
		if (Array.isArray(journal.pendingPair)) pairs.push(journal.pendingPair);
		for (const [src, dst, crossVolume] of pairs.reverse()) {
			if (!src || !dst) continue;
			if (crossVolume) {
				await rm(dst, {recursive: true, force: true}).catch(() => {});
			} else {
				await safeRollbackMove(dst, src);
			}
		}
		await unlink(journalPath).catch(() => {});
		return {recovered: true, phase: 'rolled_back', oldDir: journal.oldDir};
	}

	return {
		recovered: false,
		phase: 'committed',
		newDir: journal?.newDir,
		deferredSourceRemovals: journal?.deferredSourceRemovals ?? [],
		journalPath,
	};
}

export async function migrateOutputDirectory(
	currentOutputDir,
	targetOutputDir,
	{activeTasksCount = 0, onBeforeCleanup = null, ...options} = {},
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
	const deferredSourceRemovals = [];
	const rollbackAll = async () => {
		for (const undo of rollbackOps.splice(0).reverse()) {
			await undo();
		}
	};
	const replacements = [];
	let movedEntries = 0;
	let updatedWorks = 0;
	let committed = false;

	const ctx = await openLibrary(options);
	const journalPath = path.join(ctx.root, MIGRATION_JOURNAL_NAME);
	const migrationId = randomUUID();
	const movedPairs = [];
	try {
		ctx.db.exec(
			'CREATE TABLE IF NOT EXISTS migration_commits (id TEXT PRIMARY KEY, new_dir TEXT NOT NULL, committed_at TEXT NOT NULL)',
		);
		await writeMigrationJournal(ctx.root, {
			migrationId,
			phase: 'moving',
			oldDir: oldReal,
			newDir: newReal,
			movedPairs,
			startedAt: new Date().toISOString(),
		});

		for (const entry of entries) {
			if (isIgnoredEntryName(entry.name)) continue;
			if (entry.isSymbolicLink()) continue;
			const src = path.join(oldReal, entry.name);
			const isDir = entry.isDirectory();
			const preLen = deferredCleanup.length;
			const expectedDst = path.join(newReal, entry.name);
			await writeMigrationJournal(ctx.root, {
				migrationId,
				phase: 'moving',
				oldDir: oldReal,
				newDir: newReal,
				movedPairs,
				pendingPair: [path.resolve(src), path.resolve(expectedDst), false],
				startedAt: new Date().toISOString(),
			});
			const dst = await moveIntoDirUnique(src, newReal, entry.name, isDir, {
				deferredCleanup,
				rollbackOps,
			});
			const isCrossVol = deferredCleanup.length > preLen;
			if (isCrossVol) {
				deferredSourceRemovals.push(src);
			}
			movedPairs.push([path.resolve(src), path.resolve(dst), isCrossVol]);
			replacements.push([path.resolve(src), path.resolve(dst)]);
			movedEntries++;
			await writeMigrationJournal(ctx.root, {
				migrationId,
				phase: 'moving',
				oldDir: oldReal,
				newDir: newReal,
				movedPairs,
				deferredSourceRemovals,
				startedAt: new Date().toISOString(),
			});
		}

		// Re-read fresh rows AND record the migration commit marker in the SAME atomic SQLite transaction.
		transaction(ctx.db, () => {
			const freshRows = ctx.db.prepare('SELECT key, record FROM works').all();
			const update = ctx.db.prepare('UPDATE works SET record=? WHERE key=?');
			for (const row of freshRows) {
				const work = JSON.parse(row.record);
				if (rewriteWorkByPathMap(work, replacements)) {
					update.run(JSON.stringify(work), row.key);
					updatedWorks++;
				}
			}
			ctx.db
				.prepare('INSERT INTO migration_commits (id, new_dir, committed_at) VALUES (?, ?, ?)')
				.run(migrationId, newReal, new Date().toISOString());
		});
		committed = true;
		rollbackOps.length = 0;

		await writeMigrationJournal(ctx.root, {
			migrationId,
			phase: 'committed',
			oldDir: oldReal,
			newDir: newReal,
			deferredSourceRemovals,
			committedAt: new Date().toISOString(),
		});
	} catch (error) {
		if (!committed) {
			await rollbackAll();
			await unlink(journalPath).catch(() => {});
		}
		throw error;
	} finally {
		ctx.db.close();
	}

	// Persist settings (state.json) BEFORE marking settings_persisted or deleting cross-volume source copies.
	if (typeof onBeforeCleanup === 'function') {
		await onBeforeCleanup({oldDir: oldReal, newDir: newReal});
	}
	await writeMigrationJournal(path.dirname(journalPath), {
		migrationId,
		phase: 'settings_persisted',
		oldDir: oldReal,
		newDir: newReal,
		deferredSourceRemovals,
		persistedAt: new Date().toISOString(),
	});

	const remainingSources = [];
	for (let i = 0; i < deferredCleanup.length; i++) {
		try {
			await deferredCleanup[i]();
		} catch {
			if (deferredSourceRemovals[i]) remainingSources.push(deferredSourceRemovals[i]);
		}
	}
	if (remainingSources.length === 0) {
		await unlink(journalPath).catch(() => {});
	} else {
		await writeMigrationJournal(path.dirname(journalPath), {
			migrationId,
			phase: 'settings_persisted',
			oldDir: oldReal,
			newDir: newReal,
			deferredSourceRemovals: remainingSources,
			persistedAt: new Date().toISOString(),
		});
	}

	return {
		oldDir: oldReal,
		newDir: newReal,
		movedEntries,
		updatedWorks,
		...(remainingSources.length ? {pendingCleanup: remainingSources} : {}),
	};
}
