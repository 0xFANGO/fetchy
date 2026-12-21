import {resolveTarget} from './urls.mjs';
import {downloadWithYtDlp, resolveWithYtDlp} from './yt-dlp.mjs';
import {downloadWithBilibiliNative, resolveWithBilibiliNative} from './bilibili-native.mjs';
import {ytDlpCommand} from './dependencies.mjs';
import {EngineError} from './process.mjs';

const BILIBILI_NATIVE_FALLBACK_CODES = new Set([
	'unavailable',
	'no_formats',
	'network_error',
	'engine_error',
]);

async function audio(input, options, action, nativeAction, defaultTimeout) {
	const timeoutMs = options.timeoutMs ?? defaultTimeout;
	if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 2147483647)
		throw new EngineError('invalid_options', 'timeoutMs 必须是有效正整数。');
	if (options.engine && !['auto', 'yt-dlp', 'bilibili-native'].includes(options.engine))
		throw new EngineError('invalid_options', '音频下载使用 yt-dlp 或 bilibili-native。');
	const started = Date.now();
	const deadline = AbortSignal.timeout(timeoutMs);
	const signal = options.signal ? AbortSignal.any([deadline, options.signal]) : deadline;
	try {
		if (signal.aborted) throw new EngineError('cancelled', '任务已取消。');
		const target = await resolveTarget(input, {...options, signal});
		const requestedEngine = options.engine ?? 'auto';
		const runOpts = {
			...options,
			timeoutMs: Math.max(1, timeoutMs - (Date.now() - started)),
			signal,
			ytDlpPath: ytDlpCommand(options),
		};
		if (
			requestedEngine === 'bilibili-native' ||
			(requestedEngine === 'auto' &&
				target.platform === 'bilibili' &&
				!(action === downloadWithYtDlp && options.subtitles === true))
		) {
			try {
				const nativeResult = await nativeAction(target, runOpts, 'audio');
				return {...nativeResult, kind: 'audio'};
			} catch (nativeError) {
				if (options.signal?.aborted) throw new EngineError('cancelled', '任务已取消。');
				if (deadline.aborted) throw new EngineError('timeout', '任务超过时间限制。');
				if (requestedEngine !== 'auto' || !BILIBILI_NATIVE_FALLBACK_CODES.has(nativeError?.code)) {
					throw nativeError;
				}
			}
		}
		const result = await action(
			target,
			{...runOpts, timeoutMs: Math.max(1, timeoutMs - (Date.now() - started))},
			'audio',
		);
		return {...result, kind: 'audio'};
	} catch (error) {
		if (options.signal?.aborted) throw new EngineError('cancelled', '任务已取消。');
		if (deadline.aborted) throw new EngineError('timeout', '任务超过时间限制。');
		throw error;
	}
}
export const resolveAudio = (input, options = {}) =>
	audio(input, options, resolveWithYtDlp, resolveWithBilibiliNative, 60_000);
export const downloadAudio = (input, options = {}) =>
	audio(input, options, downloadWithYtDlp, downloadWithBilibiliNative, 30 * 60_000);
