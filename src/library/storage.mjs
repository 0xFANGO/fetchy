import {createRequire} from 'node:module';
import {mkdir, chmod, stat} from 'node:fs/promises';
import {homedir} from 'node:os';
import path from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';

export const libraryRoot = (options = {}) =>
	path.resolve(
		options.root ||
			process.env.FETCHY_LIBRARY_DIR ||
			path.join(
				process.env.FETCHY_DATA_DIR ||
					path.join(homedir(), 'Library', 'Application Support', 'Fetchy'),
				'library',
			),
	);

export function problem(code, message) {
	return Object.assign(new Error(message), {code});
}

function connect(filename, sqliteOptions) {
	let DatabaseSync;
	try {
		({DatabaseSync} = createRequire(import.meta.url)('node:sqlite'));
	} catch {
		throw problem(
			'dependency_missing',
			'The library requires Node 22.13 or later with node:sqlite.',
		);
	}
	return sqliteOptions ? new DatabaseSync(filename, sqliteOptions) : new DatabaseSync(filename);
}

export function hasTable(db, name) {
	if (!db || typeof name !== 'string' || !name) return false;
	const row = db
		.prepare("SELECT 1 AS ok FROM sqlite_master WHERE type = 'table' AND name = ?")
		.get(name);
	return Boolean(row?.ok);
}

export async function openLibraryReadOnly(options) {
	const root = libraryRoot(options);
	const filename = path.join(root, 'library.sqlite');
	let info;
	try {
		info = await stat(filename);
	} catch (err) {
		if (err?.code === 'ENOENT' || err?.code === 'ENOTDIR') return null;
		throw err;
	}
	if (!info.isFile()) return null;
	const db = connect(filename, {readOnly: true});
	try {
		db.exec('PRAGMA busy_timeout=5000;');
		return {root, db};
	} catch (err) {
		db.close();
		throw err;
	}
}

export async function openLibrary(options) {
	const root = libraryRoot(options);
	await mkdir(root, {recursive: true, mode: 0o700});
	const filename = path.join(root, 'library.sqlite');
	const db = connect(filename);
	try {
		await chmod(filename, 0o600);
		db.exec(`PRAGMA busy_timeout=5000;
			CREATE TABLE IF NOT EXISTS works (key TEXT PRIMARY KEY, record TEXT NOT NULL);
			CREATE TABLE IF NOT EXISTS tasks (id TEXT PRIMARY KEY, created TEXT, status TEXT, config TEXT);
			CREATE TABLE IF NOT EXISTS items (task TEXT, key TEXT, input TEXT, status TEXT DEFAULT 'pending',
				reason TEXT, PRIMARY KEY(task,key));
			CREATE TABLE IF NOT EXISTS folder_members (task TEXT, folder TEXT, key TEXT, PRIMARY KEY(task,folder,key));
			CREATE INDEX IF NOT EXISTS items_progress ON items(task,status);
			CREATE TABLE IF NOT EXISTS collection_folders (
				key TEXT PRIMARY KEY,
				platform TEXT NOT NULL,
				folder_id TEXT NOT NULL,
				name TEXT NOT NULL,
				url TEXT,
				total INTEGER,
				item_count INTEGER DEFAULT 0,
				anchor_id TEXT,
				backfill_cursor TEXT,
				backfill_complete INTEGER DEFAULT 0,
				last_synced_at TEXT,
				updated_at TEXT NOT NULL
			);
			CREATE TABLE IF NOT EXISTS collection_items (
				key TEXT PRIMARY KEY,
				platform TEXT NOT NULL,
				item_id TEXT NOT NULL,
				kind TEXT NOT NULL,
				title TEXT DEFAULT '',
				author TEXT DEFAULT '',
				summary TEXT DEFAULT '',
				cover_url TEXT,
				cover_path TEXT,
				source_url TEXT NOT NULL,
				collected_at TEXT,
				first_seen_at TEXT NOT NULL,
				updated_at TEXT NOT NULL,
				user_notes TEXT DEFAULT '',
				user_tags TEXT DEFAULT '[]',
				raw_meta TEXT DEFAULT '{}'
			);
			CREATE TABLE IF NOT EXISTS collection_folder_items (
				folder_key TEXT NOT NULL,
				item_key TEXT NOT NULL,
				position INTEGER DEFAULT 0,
				collected_at TEXT,
				PRIMARY KEY(folder_key, item_key)
			);
			CREATE TABLE IF NOT EXISTS collection_sync_state (
				platform TEXT PRIMARY KEY,
				status TEXT NOT NULL DEFAULT 'idle',
				reason TEXT,
				message TEXT DEFAULT '',
				last_sync_at TEXT,
				last_success_at TEXT,
				cooldown_until TEXT,
				last_added INTEGER DEFAULT 0,
				last_pages INTEGER DEFAULT 0,
				circuit_broken INTEGER DEFAULT 0,
				updated_at TEXT NOT NULL
			);
			CREATE TABLE IF NOT EXISTS item_transcripts (
				item_key TEXT PRIMARY KEY,
				text TEXT NOT NULL DEFAULT '',
				segments_json TEXT NOT NULL DEFAULT '[]',
				language TEXT DEFAULT '',
				method TEXT DEFAULT '',
				model_id TEXT DEFAULT '',
				duration_sec REAL,
				updated_at TEXT NOT NULL
			);
			CREATE INDEX IF NOT EXISTS collection_items_platform_updated ON collection_items(platform, updated_at);
			CREATE INDEX IF NOT EXISTS collection_folder_items_item ON collection_folder_items(item_key);
			CREATE INDEX IF NOT EXISTS collection_folders_platform ON collection_folders(platform, updated_at);`);
		return {root, db};
	} catch (err) {
		db.close();
		throw err;
	}
}

export function transaction(db, fn) {
	db.exec('BEGIN IMMEDIATE');
	try {
		const result = fn();
		db.exec('COMMIT');
		return result;
	} catch (err) {
		db.exec('ROLLBACK');
		throw err;
	}
}

// Holding a SQLite write transaction on a separate file leaves status queries readable.
// SQLite releases the lock even if the worker is killed between the download and its receipt.
export async function withWorker(root, signal, action) {
	const lock = connect(path.join(root, 'worker.sqlite'));
	try {
		for (;;) {
			signal?.throwIfAborted();
			try {
				lock.exec('BEGIN IMMEDIATE');
				break;
			} catch (err) {
				if (err.errcode !== 5 && err.errcode !== 6) throw err;
				await delay(150, undefined, {signal});
			}
		}
		return await action();
	} finally {
		lock.close();
	}
}
