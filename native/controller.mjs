import {usesPageMedia} from '../src/sites/index.mjs';
import {EventEmitter} from 'node:events';
import {realpath, stat} from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {downloadVideo, resolveVideo} from '../src/index.mjs';
import {EngineError, runProcess} from '../src/process.mjs';
import {createRequire} from 'node:module';
import {bundledBinary, findExecutable, managedBinary, ytDlpCommand} from '../src/dependencies.mjs';

let packageVersion = '0.4.0';
try {
	const pkg = createRequire(import.meta.url)('../package.json');
	if (typeof pkg?.version === 'string' && pkg.version) packageVersion = pkg.version;
} catch {}
import {inspectOutputDirectoryChange, migrateOutputDirectory} from '../src/library/folders.mjs';
import {bridgeError, publicError} from './errors.mjs';
import {
	dataDirectory,
	defaultOutputDirectory,
	privateDirectory,
	readJson,
	validateDirectory,
	writeJson,
} from './settings.mjs';

const active = (task) => ['running', 'cancelling'].includes(task?.status);
const boundedString = (value, max = 4096) => (typeof value === 'string' ? value.slice(0, max) : '');
const finite = (value) =>
	typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null;
const clone = (value) => structuredClone(value);
export function publicMetadata(media) {
	let thumbnailUrl = null;
	try {
		const url = new URL(media?.thumbnailUrl);
		if (url.protocol === 'https:' && !url.username && !url.password && url.href.length <= 8192)
			thumbnailUrl = url.href;
	} catch {}
	return {
		platform: boundedString(media?.platform, 32),
		id: boundedString(media?.id, 128),
		title: boundedString(media?.title, 1000) || '未命名视频',
		durationSeconds: finite(media?.durationSeconds),
		thumbnailUrl,
		engine: ['browser', 'yt-dlp', 'bilibili-native'].includes(media?.engine) ? media.engine : null,
		availability: media?.availability === 'ready' ? 'ready' : undefined,
		formats: Array.isArray(media?.formats)
			? media.formats.slice(0, 128).map((format) => ({
					width: finite(format.width),
					height: finite(format.height),
					fps: finite(format.fps),
					hasVideo: format.hasVideo === true,
					hasAudio: format.hasAudio === true,
				}))
			: [],
	};
}
function persistedTask(task) {
	if (!task) return null;
	// Input and image URLs may carry access credentials. Only identity/numeric
	// display metadata survives restart; the successful filepath necessarily
	// includes the cleaned video title used by the core's filename publisher.
	const {input, metadata, ...safe} = task;
	return {
		...safe,
		metadata: metadata
			? {
					platform: metadata.platform,
					id: metadata.id,
					durationSeconds: metadata.durationSeconds,
					engine: metadata.engine,
					title: '未命名视频',
					thumbnailUrl: null,
				}
			: null,
	};
}
function checkedInput(input) {
	if (typeof input !== 'string' || !input.trim() || input.length > 16384 || input.includes('\0'))
		throw bridgeError('invalid_url');
	return input.trim();
}
function checkedPageMedia(value) {
	if (value === undefined || value === null) return undefined;
	if (!value || typeof value !== 'object' || Array.isArray(value))
		throw bridgeError('invalid_request');
	if (!value.media || typeof value.media !== 'object' || Array.isArray(value.media))
		throw bridgeError('invalid_request');
	if (JSON.stringify(value).length > 256 * 1024) throw bridgeError('invalid_request');
	return value;
}
function checkedId(id) {
	if (typeof id !== 'string' || !/^[\w-]{1,128}$/.test(id)) throw bridgeError('invalid_request');
	return id;
}
export class NativeController extends EventEmitter {
	constructor(options = {}) {
		super();
		this.directory = options.directory ?? dataDirectory();
		this.defaultDirectory = options.defaultDirectory ?? defaultOutputDirectory();
		this.core = options.core ?? {resolveVideo, downloadVideo};
		this.execute = options.runProcess ?? runProcess;
		this.version =
			typeof options.version === 'string' && options.version ? options.version : packageVersion;
		this.scriptPath =
			typeof options.scriptPath === 'string' && options.scriptPath
				? options.scriptPath
				: fileURLToPath(new URL('./daemon.mjs', import.meta.url));
		this.onShutdown = typeof options.onShutdown === 'function' ? options.onShutdown : null;
		this.engineOptions = options.engineOptions ?? {};
		// The desktop sign-in for a site, lent to yt-dlp for that site's download only.
		this.withSiteCookies =
			options.withSiteCookies ??
			(async (input, action) =>
				(await import('../bin/accounts.mjs')).withSiteCookies(input, action));
		this.settings = {outputDir: this.defaultDirectory};
		this.task = null;
		// Signed media URLs extracted by the extension live here only; they are
		// never part of a snapshot or the persisted state file.
		this.taskPageMedia = null;
		this.mediaRefresh = null;
		this.dependencyProbeCache = new Map();
		this.pendingDirectory = null;
		this.choosingDirectory = false;
		this.resolvers = new Map();
		this.library = null;
		this.webSaves = 0;
		this.resolved = new Map();
		this.recentTaskIds = [];
		this.persistence = Promise.resolve();
		this.downloadPromise = null;
		this.controller = null;
		this.pickerController = null;
		this.pickerPromise = null;
	}
	async initialize() {
		await privateDirectory(this.directory);
		const saved = await readJson(path.join(this.directory, 'state.json'), {});
		if (typeof saved.settings?.outputDir === 'string' && path.isAbsolute(saved.settings.outputDir))
			this.settings.outputDir = saved.settings.outputDir;
		if (typeof saved.pendingDirectory === 'string' && path.isAbsolute(saved.pendingDirectory))
			this.pendingDirectory = saved.pendingDirectory;
		this.recentTaskIds = Array.isArray(saved.recentTaskIds)
			? saved.recentTaskIds.filter((id) => typeof id === 'string').slice(-64)
			: [];
		if (
			saved.task?.id &&
			['running', 'cancelling', 'completed', 'failed', 'cancelled', 'interrupted'].includes(
				saved.task.status,
			)
		) {
			this.task = saved.task;
			if (active(this.task)) {
				this.task.status = 'interrupted';
				this.task.error = publicError(bridgeError('interrupted'));
				this.task.unread = true;
				this.task.updatedAt = Date.now();
			}
		}
		await this.persist();
		return this;
	}
	activeTasksCount() {
		return (
			(active(this.task) ? 1 : 0) +
			this.webSaves +
			(this.library?.active?.size ?? 0) +
			(this.library?.preparing ?? 0) +
			(this.library?.urlDownloads?.size ?? 0)
		);
	}
	snapshot() {
		return clone({
			task: this.task,
			settings: this.settings,
			pendingDirectory: this.pendingDirectory,
			choosingDirectory: this.choosingDirectory,
		});
	}
	persist() {
		const value = clone({
			settings: this.settings,
			pendingDirectory: this.pendingDirectory,
			task: persistedTask(this.task),
			recentTaskIds: this.recentTaskIds,
		});
		this.persistence = this.persistence
			.catch(() => {})
			.then(() => writeJson(path.join(this.directory, 'state.json'), value));
		return this.persistence;
	}
	broadcast() {
		this.emit('state', this.snapshot());
	}
	broadcastLibrary(libraryState) {
		this.emit('libraryState', libraryState);
		this.emit('state', {...this.snapshot(), libraryState});
	}
	broadcastCollections(collectionsState) {
		this.emit('collectionsState', collectionsState);
		this.emit('state', {...this.snapshot(), collectionsState});
	}
	async changed() {
		await this.persist();
		this.broadcast();
	}
	async dependencies() {
		const commands = {
			ytDlp: [ytDlpCommand({ytDlpPath: this.engineOptions.ytDlpPath}), ['--version']],
			ffmpeg: [
				this.engineOptions.ffmpegLocation ??
					bundledBinary('ffmpeg') ??
					findExecutable('ffmpeg') ??
					managedBinary('ffmpeg') ??
					'ffmpeg',
				['-version'],
			],
			ffprobe: [
				this.engineOptions.ffprobePath ??
					bundledBinary('ffprobe') ??
					findExecutable('ffprobe') ??
					managedBinary('ffprobe') ??
					'ffprobe',
				['-version'],
			],
		};
		const checks = await Promise.all(
			Object.entries(commands).map(async ([name, [command, args]]) => {
				const resolvedPath = findExecutable(command);
				let fileMeta = null;
				if (resolvedPath) {
					try {
						const info = await stat(resolvedPath);
						fileMeta = {mtimeMs: info.mtimeMs, size: info.size};
						const cached = this.dependencyProbeCache.get(resolvedPath);
						if (cached && cached.mtimeMs === info.mtimeMs && cached.size === info.size) {
							return [name, cached.result];
						}
					} catch {}
				}
				try {
					const result = await this.execute(command, args, {
						timeoutMs: 30_000,
						maxOutputBytes: 65536,
					});
					const ok = result.code === 0;
					const version = ok
						? (result.stdout ?? '').split('\n')[0].trim().split(/\s+/).slice(0, 3).join(' ') || null
						: null;
					const entry = {
						available: ok,
						ok,
						path: resolvedPath ?? (ok ? command : null),
						version,
					};
					if (ok && resolvedPath && fileMeta) {
						this.dependencyProbeCache.set(resolvedPath, {...fileMeta, result: entry});
					}
					return [name, entry];
				} catch {
					return [name, {available: false, ok: false, path: resolvedPath, version: null}];
				}
			}),
		);
		const tools = Object.fromEntries(checks);
		const [major, minor] = process.versions.node.split('.').map(Number);
		const nodeOk = major > 22 || (major === 22 && minor >= 13);
		return {
			node: {
				available: nodeOk,
				ok: nodeOk,
				path: process.execPath,
				version: process.version,
				required: '>=22.13.0',
			},
			ytdlp: tools.ytDlp,
			...tools,
		};
	}
	async ensureLibrary() {
		if (!this.library) {
			const {LibraryBridge} = await import('./library-bridge.mjs');
			this.library ??= new LibraryBridge(this.directory, {
				engineOptions: this.engineOptions,
				readOutputDir: () => this.settings.outputDir || this.defaultDirectory,
				hasActiveDownloads: () => this.activeTasksCount() > 0,
				getOutputDir: () =>
					validateDirectory(this.settings.outputDir, {
						createDefault: true,
						defaultDirectory: this.defaultDirectory,
					}),
				onState: (libraryState) => this.broadcastLibrary(libraryState),
				onCollectionsState: (collectionsState) => this.broadcastCollections(collectionsState),
			});
		}
		return this.library;
	}
	async request(method, params = {}) {
		if (!params || typeof params !== 'object' || Array.isArray(params))
			throw bridgeError('invalid_request');
		if (
			typeof method === 'string' &&
			(method.startsWith('library') || method.startsWith('collections'))
		) {
			const lib = await this.ensureLibrary();
			return lib.request(method, params);
		}
		switch (method) {
			case 'hello':
			case 'status':
				return {
					version: this.version,
					protocolVersion: 1,
					pid: process.pid,
					scriptPath: this.scriptPath,
					activeTasks: this.activeTasksCount(),
					// Probing yt-dlp and FFmpeg takes seconds; clients ask separately.
					capabilities: {archive: true, collections: true, dependencies: true, libraryState: true},
					state: this.snapshot(),
				};
			case 'shutdown': {
				if (!params?.force && this.activeTasksCount() > 0) {
					throw new EngineError('busy', '当前有进行中的下载任务，请稍后再重启后台服务。');
				}
				const force = Boolean(params?.force);
				if (this.onShutdown) {
					setTimeout(() => {
						void this.onShutdown({force});
					}, 25).unref();
				}
				this.emit('shutdown', {force});
				return {ok: true};
			}
			case 'dependencies':
				return this.dependencies();
			case 'webSave': {
				this.library?.assertNotMutating?.();
				this.webSaves++;
				try {
					const {getOne} = await import('../bin/get.mjs');
					const url = checkedInput(params.url);
					const outputDir = await validateDirectory(this.settings.outputDir, {
						createDefault: true,
						defaultDirectory: this.defaultDirectory,
					});
					const result = await getOne('get', url, {
						...this.engineOptions,
						outputDir,
						root: process.env.FETCHY_LIBRARY_DIR || path.join(this.directory, 'library'),
						publicOnly: true,
					});
					return {filepath: result.filepath, id: result.id, taskId: result.taskId};
				} finally {
					this.webSaves--;
				}
			}
			case 'getState':
				return this.snapshot();
			case 'getSettings':
				return clone(this.settings);
			case 'resolve':
				return this.resolve(params);
			case 'cancelResolve': {
				const id = checkedId(params.requestId);
				this.resolvers.get(id)?.abort();
				return {cancelled: true};
			}
			case 'start':
				return this.start(params);
			case 'refreshMedia':
				return this.refreshMedia(params);
			case 'cancel':
				return this.cancel(params);
			case 'chooseDirectory':
				return this.chooseDirectory();
			case 'saveSettings':
				return this.saveSettings(params);
			case 'inspectOutputDir':
				return this.inspectOutputDir(params);
			case 'changeOutputDir':
				return this.changeOutputDir(params);
			case 'reveal':
				return this.reveal(params);
			case 'acknowledge': {
				if (this.task?.id !== params.taskId) throw bridgeError('task_not_found');
				this.task.unread = false;
				await this.changed();
				return this.snapshot();
			}
			default:
				throw bridgeError('invalid_request');
		}
	}
	async resolve({input, requestId, pageMedia}) {
		input = checkedInput(input);
		requestId = checkedId(requestId);
		pageMedia = checkedPageMedia(pageMedia);
		this.resolvers.get(requestId)?.abort();
		const controller = new AbortController();
		this.resolvers.set(requestId, controller);
		try {
			// Identifying a video may need the sign-in too; page media brings the browser's own.
			const run = (cookiesFile) =>
				this.core.resolveVideo(input, {
					...this.engineOptions,
					...(cookiesFile ? {cookiesFile} : {}),
					pageMedia,
					signal: controller.signal,
				});
			const metadata = publicMetadata(
				await (pageMedia || this.engineOptions.cookiesFile
					? run()
					: this.withSiteCookies(input, run)),
			);
			if (controller.signal.aborted) throw bridgeError('cancelled');
			this.resolved.set(input, metadata);
			while (this.resolved.size > 1) this.resolved.delete(this.resolved.keys().next().value);
			return metadata;
		} finally {
			if (this.resolvers.get(requestId) === controller) this.resolvers.delete(requestId);
		}
	}
	async start({input, taskId, metadata, pageMedia, refreshOnValidationFailure}) {
		this.library?.assertNotMutating?.();
		taskId = checkedId(taskId);
		input = checkedInput(input);
		pageMedia = checkedPageMedia(pageMedia);
		if (this.task?.id === taskId) return this.snapshot();
		if (this.recentTaskIds.includes(taskId)) throw bridgeError('task_already_finished');
		if (active(this.task)) throw bridgeError('task_busy');
		this.controller = new AbortController();
		const controller = this.controller;
		const task = (this.task = {
			id: taskId,
			input,
			metadata: this.resolved.get(input) ?? publicMetadata(metadata),
			status: 'running',
			stage: 'resolving',
			result: null,
			error: null,
			outputDir: this.settings.outputDir,
			unread: true,
			createdAt: Date.now(),
			updatedAt: Date.now(),
		});
		this.taskPageMedia = pageMedia ?? null;
		this.recentTaskIds = [...this.recentTaskIds, taskId].slice(-64);
		// Reserve before any await: concurrent start requests cannot launch two jobs.
		try {
			await this.changed();
			task.outputDir = await validateDirectory(task.outputDir, {
				createDefault: true,
				defaultDirectory: this.defaultDirectory,
			});
			if (controller.signal.aborted) throw bridgeError('cancelled');
		} catch (error) {
			task.status = controller.signal.aborted ? 'cancelled' : 'failed';
			task.error = publicError(error);
			task.updatedAt = Date.now();
			await this.changed();
			return this.snapshot();
		}
		this.downloadPromise = this.download(
			task,
			controller,
			refreshOnValidationFailure === true && usesPageMedia(pageMedia?.media?.platform),
		);
		return this.snapshot();
	}
	requestMediaRefresh(task, signal) {
		return new Promise((resolve, reject) => {
			const finish = (media, error) => {
				clearTimeout(timer);
				signal.removeEventListener('abort', cancel);
				this.mediaRefresh = null;
				if (error) reject(error);
				else resolve(media);
			};
			const cancel = () => finish(null, bridgeError('cancelled'));
			const timer = setTimeout(() => finish(null, bridgeError('timeout')), 60_000);
			this.mediaRefresh = {taskId: task.id, finish};
			signal.addEventListener('abort', cancel, {once: true});
			if (signal.aborted) return cancel();
			task.stage = 'refreshing';
			task.progress = null;
			task.updatedAt = Date.now();
			this.broadcast();
		});
	}
	refreshMedia({taskId, pageMedia, errorCode}) {
		if (this.task?.id !== checkedId(taskId)) throw bridgeError('task_not_found');
		// Replayed replies after reconnect cannot start another download.
		if (this.task.status !== 'running' || this.mediaRefresh?.taskId !== taskId)
			return {accepted: false};
		if (errorCode) this.mediaRefresh.finish(null, bridgeError(errorCode));
		else {
			const media = checkedPageMedia(pageMedia);
			if (!media) throw bridgeError('invalid_request');
			if (
				media.media.platform !== this.taskPageMedia?.media?.platform ||
				media.media.id !== this.taskPageMedia?.media?.id
			)
				throw bridgeError('identity_mismatch');
			this.mediaRefresh.finish(media);
		}
		return {accepted: true};
	}
	async download(task, controller, refreshOnValidationFailure = false) {
		try {
			const run = (cookiesFile) =>
				this.core.downloadVideo(task.input, {
					...this.engineOptions,
					...(cookiesFile ? {cookiesFile} : {}),
					pageMedia: this.taskPageMedia ?? undefined,
					outputDir: task.outputDir,
					signal: controller.signal,
					onProgress: ({stage, bytes, totalBytes}) => {
						if (
							!active(task) ||
							!['resolving', 'downloading', 'postprocessing', 'validating', 'retrying'].includes(
								stage,
							)
						)
							return;
						task.stage = stage;
						task.updatedAt = Date.now();
						task.progress =
							Number.isFinite(bytes) &&
							bytes >= 0 &&
							Number.isFinite(totalBytes) &&
							totalBytes > 0 &&
							bytes <= totalBytes
								? {downloadedBytes: bytes, totalBytes}
								: null;
						this.broadcast();
					},
				});
			// Page media is read in the browser's own session; only yt-dlp downloads take cookies.
			const attempt = () =>
				this.taskPageMedia || this.engineOptions.cookiesFile
					? run()
					: this.withSiteCookies(task.input, run);
			let result;
			try {
				result = await attempt();
			} catch (error) {
				if (
					!refreshOnValidationFailure ||
					!['output_invalid', 'missing_audio'].includes(error.code) ||
					controller.signal.aborted
				)
					throw error;
				// Only retry a core failure, after its temporary-file cleanup. A returned
				// result may already be published and must never cause a second save.
				this.taskPageMedia = await this.requestMediaRefresh(task, controller.signal);
				if (controller.signal.aborted) throw bridgeError('cancelled');
				task.stage = 'retrying';
				this.broadcast();
				result = await attempt();
			}
			if (
				!result?.filepath ||
				!path.isAbsolute(result.filepath) ||
				!Number.isFinite(result.bytes) ||
				result.bytes <= 0 ||
				result.validation?.video !== true ||
				!(result.validation.durationSeconds > 0)
			)
				throw bridgeError('output_invalid');
			let root, filepath, info;
			try {
				root = await realpath(task.outputDir);
				filepath = await realpath(result.filepath);
				info = await stat(filepath);
			} catch {
				throw bridgeError('output_invalid');
			}
			const relative = path.relative(root, filepath);
			if (
				!relative ||
				relative.startsWith('..' + path.sep) ||
				relative === '..' ||
				path.isAbsolute(relative) ||
				!info.isFile() ||
				info.size !== result.bytes
			)
				throw bridgeError('output_invalid');
			task.result = {
				filepath,
				bytes: info.size,
				platform: boundedString(result.platform, 32),
				id: boundedString(result.id, 128),
				validation: {
					video: true,
					audio: result.validation.audio === true,
					durationSeconds: finite(result.validation.durationSeconds),
					width: finite(result.validation.width),
					height: finite(result.validation.height),
					method: result.validation.method === 'ffprobe' ? 'ffprobe' : 'core',
					fullDecode: result.validation.fullDecode === true,
				},
			};
			// A fully validated file returned by the core wins a late cancel request.
			// Never delete an already successful output merely because cancellation
			// arrived while the bridge was checking stat/realpath after core completion.
			task.status = 'completed';
			task.stage = 'complete';
			task.error = null;
		} catch (error) {
			task.status =
				controller.signal.aborted || error.code === 'cancelled' ? 'cancelled' : 'failed';
			task.error = publicError(task.status === 'cancelled' ? bridgeError('cancelled') : error);
		} finally {
			this.taskPageMedia = null;
			task.updatedAt = Date.now();
			task.unread = true;
			task.progress = null;
			await this.changed().catch(() => {
				this.broadcast();
			});
		}
	}
	async cancel({taskId}) {
		if (this.task?.id !== taskId) throw bridgeError('task_not_found');
		if (active(this.task)) {
			this.task.status = 'cancelling';
			this.task.updatedAt = Date.now();
			this.controller?.abort();
			await this.changed();
		}
		return this.snapshot();
	}
	chooseDirectory() {
		if (this.choosingDirectory)
			return Promise.resolve({...this.snapshot(), selectionConfirmed: false});
		const controller = (this.pickerController = new AbortController());
		this.choosingDirectory = true;
		this.broadcast();
		this.pickerPromise = this.pickDirectory(controller);
		return this.pickerPromise;
	}
	async pickDirectory(controller) {
		let selectionConfirmed = false;
		try {
			// Script text is constant; no filename or page text becomes AppleScript.
			// A detached native daemon has no foreground app. Standard Additions'
			// activation makes its chooser visible without System Events automation.
			const result = await this.execute(
				'/usr/bin/osascript',
				[
					'-e',
					'activate\ntry\nset selectedFolder to choose folder with prompt "选择 Fetchy 视频保存文件夹"\nreturn POSIX path of selectedFolder\non error number -128\nreturn ""\nend try',
				],
				{signal: controller.signal, timeoutMs: 300000, maxOutputBytes: 16384},
			);
			if (controller.signal.aborted) throw bridgeError('cancelled');
			if (result.code !== 0) throw bridgeError('picker_failed');
			const selected = result.stdout.trim();
			if (selected) {
				this.pendingDirectory = await validateDirectory(selected);
				await this.persist();
				selectionConfirmed = true;
			}
		} finally {
			this.choosingDirectory = false;
			if (this.pickerController === controller) this.pickerController = null;
			this.broadcast();
		}
		return {...this.snapshot(), selectionConfirmed};
	}
	async saveSettings({outputDir, source}) {
		this.library?.assertNotMutating?.();
		// Extension callers may only save a picker-selected, existing, or default directory.
		// Trusted local desktop callers (NSOpenPanel via bridge/socket) pass source: 'desktop'.
		if (
			source !== 'desktop' &&
			![this.pendingDirectory, this.settings.outputDir, this.defaultDirectory].includes(outputDir)
		)
			throw bridgeError('directory_invalid');
		const directory = await validateDirectory(outputDir, {
			createDefault: true,
			defaultDirectory: this.defaultDirectory,
		});
		this.settings.outputDir = directory;
		this.pendingDirectory = null;
		this.library?.markDirty();
		await this.changed();
		this.library?.scheduleStatePush({immediate: true});
		return this.snapshot();
	}
	async inspectOutputDir({outputDir}) {
		const target = await validateDirectory(outputDir, {
			createDefault: true,
			defaultDirectory: this.defaultDirectory,
		});
		const current = this.settings.outputDir || this.defaultDirectory;
		return inspectOutputDirectoryChange(current, target, {
			activeTasksCount: this.activeTasksCount(),
			root: process.env.FETCHY_LIBRARY_DIR || path.join(this.directory, 'library'),
		});
	}
	async changeOutputDir({outputDir, mode = 'keep', source}) {
		if (source !== 'desktop') throw bridgeError('invalid_request');
		if (!['keep', 'migrate'].includes(mode)) throw bridgeError('invalid_request');
		const target = await validateDirectory(outputDir, {
			createDefault: true,
			defaultDirectory: this.defaultDirectory,
		});
		const runChange = async () => {
			const current = this.settings.outputDir || this.defaultDirectory;
			let migration = {oldDir: current, newDir: target, movedEntries: 0, updatedWorks: 0};
			let saved = false;
			if (mode === 'migrate') {
				migration = await migrateOutputDirectory(current, target, {
					activeTasksCount: this.activeTasksCount(),
					root: process.env.FETCHY_LIBRARY_DIR || path.join(this.directory, 'library'),
					onBeforeCleanup: async () => {
						this.settings.outputDir = target;
						this.pendingDirectory = null;
						this.library?.markDirty();
						await this.changed();
						saved = true;
					},
				});
			}
			if (!saved) {
				this.settings.outputDir = target;
				this.pendingDirectory = null;
				this.library?.markDirty();
				await this.changed();
			}
			this.library?.scheduleStatePush({immediate: true});
			return {
				...this.snapshot(),
				mode,
				migration,
			};
		};
		const lib = await this.ensureLibrary();
		return lib.withMutationLock(runChange);
	}
	async reveal({taskId}) {
		if (this.task?.id !== taskId || this.task.status !== 'completed' || !this.task.result?.filepath)
			throw bridgeError('task_not_found');
		const filepath = this.task.result.filepath;
		try {
			if (!(await stat(filepath)).isFile()) throw new Error();
		} catch {
			throw bridgeError('file_missing');
		}
		const result = await this.execute('/usr/bin/open', ['-R', filepath], {
			timeoutMs: 10000,
			maxOutputBytes: 16384,
		});
		if (result.code !== 0) throw bridgeError('reveal_failed');
		return {revealed: true};
	}
	async close() {
		for (const controller of this.resolvers.values()) controller.abort();
		this.controller?.abort();
		this.pickerController?.abort();
		this.library?.close?.();
		await Promise.allSettled([this.downloadPromise, this.pickerPromise]);
		await this.persistence;
	}
}
