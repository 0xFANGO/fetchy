import http from 'node:http';
import https from 'node:https';
import {lookup} from 'node:dns/promises';
import {BlockList, connect as netConnect, isIP} from 'node:net';
import {connect as tlsConnect} from 'node:tls';
import {open, rm} from 'node:fs/promises';
import {pipeline} from 'node:stream/promises';
import {Transform} from 'node:stream';
import {setTimeout as delay} from 'node:timers/promises';
import {EngineError, runProcess} from './process.mjs';
import {siteForHost, sites} from './sites/index.mjs';

export const DEFAULT_WEB_UA =
	'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/135.0.0.0 Safari/537.36';

const RETRYABLE_HTTP_STATUS = new Set([408, 429, 502, 503, 504]);
const RETRYABLE_NET_CODES = new Set(['ECONNRESET', 'ETIMEDOUT', 'EPIPE']);

const excluded = new BlockList();
for (const [network, prefix] of [
	['0.0.0.0', 8],
	['10.0.0.0', 8],
	['100.64.0.0', 10],
	['127.0.0.0', 8],
	['169.254.0.0', 16],
	['172.16.0.0', 12],
	['192.0.0.0', 24],
	['192.0.2.0', 24],
	['192.88.99.0', 24],
	['192.168.0.0', 16],
	['198.18.0.0', 15],
	['198.51.100.0', 24],
	['203.0.113.0', 24],
	['224.0.0.0', 3],
])
	excluded.addSubnet(network, prefix, 'ipv4');
for (const [network, prefix] of [
	['2001::', 23],
	['2001:db8::', 32],
	['2002::', 16],
])
	excluded.addSubnet(network, prefix, 'ipv6');

// Fake-IP proxies (Clash, Surge and similar) answer every name from 198.18.0.0/15
// and forward the connection by name. A name that resolves there could still be a
// private host, so the range is accepted only for supported sites and their media
// hosts, and never for an address literal in the URL.
const fakeIp = new BlockList();
fakeIp.addSubnet('198.18.0.0', 15, 'ipv4');
const knownDomains = [
	...new Set([
		...sites.flatMap((s) => [...s.hosts, ...(s.shortHosts ?? []), ...(s.thumbnailHosts ?? [])]),
		'xhscdn.com',
		'xhsimg.com',
		'rednotecdn.com',
		'zhimg.com',
		'zhihu.com',
		'twimg.com',
		'douyinvod.com',
		'zjcdn.com',
		'bilivideo.com',
		'bilivideo.cn',
		'hdslb.com',
		'biliimg.com',
		'akamaized.net',
		'googlevideo.com',
		'cdninstagram.com',
		'fbcdn.net',
		'threads.com',
		'threads.net',
		'kuaishou.com',
		'kwai.net',
		'kwaicdn.com',
		'yximgs.com',
		'kwimgs.com',
		'gifshow.com',
	]),
];
export function knownHost(host) {
	if (host === 'rednote.com' || host.endsWith('.rednote.com')) return Boolean(siteForHost(host));
	return knownDomains.some((d) => host === d || host.endsWith('.' + d));
}
export function publicAddress({address, family}, resolvedName = false) {
	if (family === 4)
		return !excluded.check(address, 'ipv4') || (resolvedName && fakeIp.check(address, 'ipv4'));
	return /^[23][a-f\d]{3}:/i.test(address) && !excluded.check(address, 'ipv6');
}
export function webUrl(value) {
	let url;
	try {
		url = new URL(value);
	} catch {}
	if (!url || !['http:', 'https:'].includes(url.protocol) || url.username || url.password)
		throw new EngineError('invalid_url', '请输入 HTTP 或 HTTPS 网页或媒体链接。');
	return url;
}
export function explicitLocalOrigin(input, allowLocal) {
	const url = webUrl(input);
	return allowLocal && ['127.0.0.1', '[::1]', 'localhost'].includes(url.hostname)
		? url.origin
		: undefined;
}

// Cookies and Authorization are dropped whenever a redirect leaves the origin.
export const withoutCredentials = (headers) =>
	Object.fromEntries(
		Object.entries(headers).filter(
			([name]) => !['cookie', 'authorization'].includes(name.toLowerCase()),
		),
	);

export function parseScutilProxy(stdout = '') {
	const field = (name) => {
		const m = new RegExp(`^\\s*${name}\\s*:\\s*(.+?)\\s*$`, 'm').exec(stdout);
		return m ? m[1].trim() : '';
	};
	const httpEnabled = field('HTTPEnable') === '1';
	const httpHost = field('HTTPProxy');
	const httpPort = Number(field('HTTPPort'));
	const httpsEnabled = field('HTTPSEnable') === '1';
	const httpsHost = field('HTTPSProxy');
	const httpsPort = Number(field('HTTPSPort'));
	const httpProxy =
		httpEnabled && httpHost && Number.isInteger(httpPort) && httpPort > 0 && httpPort <= 65535
			? `http://${httpHost.includes(':') && !httpHost.startsWith('[') ? `[${httpHost}]` : httpHost}:${httpPort}`
			: null;
	const httpsProxy =
		httpsEnabled && httpsHost && Number.isInteger(httpsPort) && httpsPort > 0 && httpsPort <= 65535
			? `http://${httpsHost.includes(':') && !httpsHost.startsWith('[') ? `[${httpsHost}]` : httpsHost}:${httpsPort}`
			: null;
	const exceptions = [];
	const listBlock = /ExceptionsList\s*:\s*<array>\s*\{([\s\S]*?)\}/m.exec(stdout)?.[1] ?? '';
	for (const match of listBlock.matchAll(/^\s*\d+\s*:\s*(\S+)\s*$/gm)) {
		exceptions.push(match[1]);
	}
	return {httpProxy, httpsProxy, exceptions};
}

function parseProxyEndpoint(raw) {
	if (typeof raw !== 'string' || !raw.trim()) return null;
	let parsed;
	try {
		parsed = new URL(/^https?:\/\//i.test(raw.trim()) ? raw.trim() : `http://${raw.trim()}`);
	} catch {
		return null;
	}
	if (!['http:', 'https:'].includes(parsed.protocol)) return null;
	const port = Number(parsed.port) || (parsed.protocol === 'https:' ? 443 : 80);
	const host = parsed.hostname.replace(/^\[|\]$/g, '');
	if (!host || !Number.isInteger(port) || port < 1 || port > 65535) return null;
	const auth =
		parsed.username || parsed.password
			? 'Basic ' +
				Buffer.from(
					`${decodeURIComponent(parsed.username)}:${decodeURIComponent(parsed.password)}`,
				).toString('base64')
			: null;
	return {protocol: parsed.protocol, host, port, auth};
}

export function shouldBypassProxy(url, exceptions = [], noProxyEnv = '') {
	const host = url.hostname.replace(/^\[|\]$/g, '').toLowerCase();
	if (
		['localhost', '127.0.0.1', '::1'].includes(host) ||
		host.endsWith('.localhost') ||
		host.endsWith('.local')
	)
		return true;
	const port = url.port || (url.protocol === 'https:' ? '443' : '80');
	const patterns = [
		...exceptions,
		...String(noProxyEnv)
			.split(',')
			.map((item) => item.trim())
			.filter(Boolean),
	];
	const ipFamily = isIP(host);
	for (const raw of patterns) {
		const pat = raw.trim().toLowerCase();
		if (!pat) continue;
		if (pat === '*') return true;
		if (pat === '<local>') {
			if (!ipFamily && !host.includes('.')) return true;
			continue;
		}
		const cidr = /^(\d{1,3}(?:\.\d{1,3}){3})\/(\d{1,2})$/.exec(pat);
		if (cidr) {
			const prefix = Number(cidr[2]);
			if (ipFamily === 4 && isIP(cidr[1]) === 4 && prefix >= 0 && prefix <= 32) {
				const list = new BlockList();
				list.addSubnet(cidr[1], prefix, 'ipv4');
				if (list.check(host, 'ipv4')) return true;
			}
			continue;
		}
		let hostPat = pat;
		let portPat = null;
		const portMatch = /^([^:]+):(\d+)$/.exec(pat);
		if (portMatch) {
			hostPat = portMatch[1];
			portPat = portMatch[2];
		} else if (pat.startsWith('[')) {
			const v6Match = /^\[([^\]]+)\](?::(\d+))?$/.exec(pat);
			if (v6Match) {
				hostPat = v6Match[1];
				portPat = v6Match[2] ?? null;
			}
		}
		if (portPat && portPat !== port) continue;
		if (hostPat.startsWith('*.')) {
			const suffix = hostPat.slice(2);
			if (suffix && (host === suffix || host.endsWith('.' + suffix))) return true;
		} else if (hostPat.startsWith('.')) {
			const suffix = hostPat.slice(1);
			if (suffix && (host === suffix || host.endsWith('.' + suffix))) return true;
		} else if (ipFamily) {
			if (host === hostPat) return true;
		} else if (host === hostPat || host.endsWith('.' + hostPat)) {
			return true;
		}
	}
	return false;
}

const SCUTIL_CACHE_TTL_MS = 30_000;
let scutilCache = {expiresAt: 0, value: null, pending: null};

export function resetSystemProxyCache() {
	scutilCache = {expiresAt: 0, value: null, pending: null};
}

async function readScutilProxy(scutilRunner) {
	if (process.platform !== 'darwin' && !scutilRunner) {
		return {httpProxy: null, httpsProxy: null, exceptions: []};
	}
	const now = Date.now();
	if (!scutilRunner && scutilCache.value && now < scutilCache.expiresAt) return scutilCache.value;
	if (!scutilRunner && scutilCache.pending) return scutilCache.pending;
	const run = async () => {
		try {
			const runner =
				scutilRunner ??
				((args) =>
					runProcess('/usr/sbin/scutil', args, {timeoutMs: 1500, maxOutputBytes: 32 * 1024}));
			const res = await runner(['--proxy']);
			const parsed =
				res?.code === 0
					? parseScutilProxy(res.stdout)
					: {httpProxy: null, httpsProxy: null, exceptions: []};
			if (!scutilRunner) {
				scutilCache = {expiresAt: Date.now() + SCUTIL_CACHE_TTL_MS, value: parsed, pending: null};
			}
			return parsed;
		} catch {
			const empty = {httpProxy: null, httpsProxy: null, exceptions: []};
			if (!scutilRunner) {
				scutilCache = {expiresAt: Date.now() + SCUTIL_CACHE_TTL_MS, value: empty, pending: null};
			}
			return empty;
		}
	};
	if (scutilRunner) return run();
	scutilCache.pending = run();
	return scutilCache.pending;
}

async function resolveProxyForUrl(url, options = {}) {
	if (options.proxy === false) return null;
	const noProxy = process.env.NO_PROXY ?? process.env.no_proxy ?? '';
	if (typeof options.proxy === 'string' && options.proxy.trim()) {
		if (shouldBypassProxy(url, [], noProxy)) return null;
		const endpoint = parseProxyEndpoint(options.proxy);
		return endpoint ? {...endpoint, explicit: true} : null;
	}
	const envHttps =
		process.env.HTTPS_PROXY ||
		process.env.https_proxy ||
		process.env.ALL_PROXY ||
		process.env.all_proxy ||
		'';
	const envHttp =
		process.env.HTTP_PROXY ||
		process.env.http_proxy ||
		process.env.ALL_PROXY ||
		process.env.all_proxy ||
		'';
	if (envHttps || envHttp) {
		if (shouldBypassProxy(url, [], noProxy)) return null;
		const raw = url.protocol === 'https:' ? envHttps || envHttp : envHttp;
		const endpoint = parseProxyEndpoint(raw);
		return endpoint ? {...endpoint, explicit: true} : null;
	}
	const sys = await readScutilProxy(options.scutilRunner);
	const raw = url.protocol === 'https:' ? sys.httpsProxy || sys.httpProxy : sys.httpProxy;
	if (!raw || shouldBypassProxy(url, sys.exceptions, noProxy)) return null;
	const endpoint = parseProxyEndpoint(raw);
	return endpoint ? {...endpoint, explicit: false} : null;
}

class ProxyHttpsAgent extends https.Agent {
	constructor(proxy, signal, pinnedHost = null) {
		super({keepAlive: false});
		this.proxy = proxy;
		this.signal = signal;
		this.pinnedHost = pinnedHost;
	}
	createConnection(opts, callback) {
		const targetHost = String(opts.servername || opts.host || opts.hostname || '').replace(
			/^\[|\]$/g,
			'',
		);
		const connectHost = this.pinnedHost || targetHost;
		const targetPort = Number(opts.port) || 443;
		let settled = false;
		let connectedToProxy = false;
		let socket = null;
		let tlsSocket = null;
		const finish = (err, stream) => {
			if (settled) return;
			settled = true;
			this.signal?.removeEventListener('abort', onAbort);
			callback(err, stream);
		};
		const onAbort = () => {
			tlsSocket?.destroy();
			socket?.destroy();
			finish(Object.assign(new Error('Aborted'), {code: 'ABORT_ERR'}));
		};
		if (this.signal?.aborted) {
			onAbort();
			return;
		}
		this.signal?.addEventListener('abort', onAbort, {once: true});
		try {
			socket =
				this.proxy.protocol === 'https:'
					? tlsConnect({
							host: this.proxy.host,
							port: this.proxy.port,
							servername: isIP(this.proxy.host) ? undefined : this.proxy.host,
						})
					: netConnect({host: this.proxy.host, port: this.proxy.port});
		} catch (error) {
			error.proxyConnectError = true;
			finish(error);
			return;
		}
		let headerBuf = Buffer.alloc(0);
		const onProxyError = (error) => {
			if (!connectedToProxy) error.proxyConnectError = true;
			socket?.destroy();
			finish(error);
		};
		const onProxyClose = () => {
			if (!settled) {
				const err = Object.assign(new Error('Proxy closed before CONNECT completed'), {
					code: 'ECONNRESET',
					proxyConnectError: !connectedToProxy,
				});
				finish(err);
			}
		};
		const onProxyData = (chunk) => {
			headerBuf = Buffer.concat([headerBuf, chunk]);
			const endIdx = headerBuf.indexOf('\r\n\r\n');
			if (endIdx === -1) {
				if (headerBuf.length > 16384) {
					socket.destroy();
					finish(new Error('Proxy CONNECT header too large'));
				}
				return;
			}
			socket.removeListener('data', onProxyData);
			socket.removeListener('error', onProxyError);
			socket.removeListener('close', onProxyClose);
			const headText = headerBuf.subarray(0, endIdx).toString('latin1');
			const statusMatch = /^HTTP\/1\.[01]\s+(\d{3})\b/i.exec(headText);
			const statusCode = statusMatch ? Number(statusMatch[1]) : 0;
			if (statusCode !== 200) {
				socket.destroy();
				finish(
					Object.assign(new Error(`Proxy CONNECT returned ${statusCode}`), {
						code: 'EPROXY',
						httpStatus: statusCode,
					}),
				);
				return;
			}
			const leftover = headerBuf.subarray(endIdx + 4);
			if (leftover.length > 0) socket.unshift(leftover);
			tlsSocket = tlsConnect({
				socket,
				servername: isIP(targetHost) ? undefined : targetHost,
				rejectUnauthorized: opts.rejectUnauthorized !== false,
			});
			const onTlsError = (err) => {
				tlsSocket.destroy();
				finish(err);
			};
			tlsSocket.once('error', onTlsError);
			tlsSocket.once('secureConnect', () => {
				tlsSocket.removeListener('error', onTlsError);
				if (settled) {
					tlsSocket.destroy();
					return;
				}
				finish(null, tlsSocket);
			});
		};
		socket.once('error', onProxyError);
		socket.once('close', onProxyClose);
		socket.on('data', onProxyData);
		const connectEvent = this.proxy.protocol === 'https:' ? 'secureConnect' : 'connect';
		socket.once(connectEvent, () => {
			connectedToProxy = true;
			const authority =
				connectHost.includes(':') && !connectHost.startsWith('[')
					? `[${connectHost}]:${targetPort}`
					: `${connectHost}:${targetPort}`;
			const lines = [
				`CONNECT ${authority} HTTP/1.1`,
				`Host: ${authority}`,
				...(this.proxy.auth ? [`Proxy-Authorization: ${this.proxy.auth}`] : []),
				'Connection: close',
				'',
				'',
			];
			socket.write(lines.join('\r\n'));
		});
	}
}

function isRetryableTransportError(error) {
	if (!error) return false;
	if (RETRYABLE_NET_CODES.has(error.code)) return true;
	return /\b(?:ECONNRESET|ETIMEDOUT|EPIPE)\b|socket hang up/i.test(String(error.message || ''));
}

const DEFAULT_IDLE_TIMEOUT_MS = 30_000;

function pinnedHttpProxyTarget(url, records) {
	const record = records?.[0];
	if (!record?.address) return url.href;
	const clone = new URL(url.href);
	clone.hostname = record.family === 6 ? `[${record.address}]` : record.address;
	return clone.href;
}

function attachStreamIdleTimeout(stream, idleTimeoutMs) {
	if (!stream || !idleTimeoutMs || typeof stream.setTimeout !== 'function') return;
	stream.setTimeout(idleTimeoutMs, () => {
		stream.destroy(Object.assign(new Error('Stream idle timeout'), {code: 'ETIMEDOUT'}));
	});
}

function performGet(
	url,
	requestHeaders,
	records,
	signal,
	proxy,
	{isKnownDomain = false, idleTimeoutMs = DEFAULT_IDLE_TIMEOUT_MS} = {},
) {
	return new Promise((resolve, reject) => {
		const onResponse = (res) => {
			attachStreamIdleTimeout(res, idleTimeoutMs);
			resolve(res);
		};
		if (proxy && url.protocol === 'http:') {
			const targetHref = isKnownDomain ? url.href : pinnedHttpProxyTarget(url, records);
			const req = http.get(
				{
					host: proxy.host,
					port: proxy.port,
					path: targetHref,
					agent: false,
					signal,
					headers: {
						...requestHeaders,
						host: url.host,
						...(proxy.auth ? {'proxy-authorization': proxy.auth} : {}),
					},
				},
				onResponse,
			);
			req.setTimeout(idleTimeoutMs, () => {
				req.destroy(Object.assign(new Error('Request idle timeout'), {code: 'ETIMEDOUT'}));
			});
			req.on('error', (err) => {
				if (['ECONNREFUSED', 'EPERM', 'EACCES', 'ENETUNREACH'].includes(err?.code))
					err.proxyConnectError = true;
				reject(err);
			});
			return;
		}
		const transport = url.protocol === 'https:' ? https : http;
		const pinnedHost = proxy && !isKnownDomain ? (records?.[0]?.address ?? null) : null;
		const req = transport.get(
			url,
			{
				agent: proxy ? new ProxyHttpsAgent(proxy, signal, pinnedHost) : false,
				signal,
				headers: requestHeaders,
				lookup: (_name, options, done) =>
					options.all ? done(null, records) : done(null, records[0].address, records[0].family),
			},
			onResponse,
		);
		req.setTimeout(idleTimeoutMs, () => {
			req.destroy(Object.assign(new Error('Request idle timeout'), {code: 'ETIMEDOUT'}));
		});
		req.on('error', reject);
	});
}

// Resolve once and use the vetted address for the connection, including after a redirect.
export async function openWeb(
	input,
	{
		signal,
		localOrigin,
		headers = {},
		cookieForUrl,
		retries = 2,
		retryDelayMs = 200,
		idleTimeoutMs = DEFAULT_IDLE_TIMEOUT_MS,
		proxy,
		scutilRunner,
		allowKnownPort = false,
	} = {},
) {
	let url = webUrl(input);
	const maxRetries = Number.isInteger(retries) && retries >= 0 ? Math.min(retries, 5) : 2;
	for (let hop = 0; hop < 7; hop++) {
		signal?.throwIfAborted();
		const host = url.hostname.replace(/^\[|\]$/g, '');
		const local = url.origin === localOrigin && ['127.0.0.1', '::1', 'localhost'].includes(host);
		const isKnownDomain = !isIP(host) && knownHost(host);
		const portAllowed = local || (allowKnownPort && isKnownDomain && url.protocol === 'https:');
		if (
			(!portAllowed && url.port) ||
			(!local && (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local')))
		)
			throw new EngineError('invalid_url', '仅可读取公开网站；本机测试需明确指定回环地址。');
		const proxyInfo = local ? null : await resolveProxyForUrl(url, {proxy, scutilRunner});
		let records = null;
		let dnsError = null;
		try {
			records = isIP(host)
				? [{address: host, family: isIP(host)}]
				: await lookup(host, {all: true, verbatim: false});
		} catch (error) {
			dnsError = error;
		}
		const recordsValid =
			Array.isArray(records) &&
			records.length > 0 &&
			records.every((r) =>
				local ? ['127.0.0.1', '::1'].includes(r.address) : publicAddress(r, isKnownDomain),
			);
		// A proxy may resolve known public platforms remotely when local DNS is poisoned,
		// while IP literals and unlisted hosts must always pass local SSRF DNS validation first.
		if (!recordsValid && !(proxyInfo && isKnownDomain)) {
			if (dnsError) throw new EngineError('network_error', '无法解析媒体主机。');
			throw new EngineError('invalid_url', '此地址不属于允许读取的网络范围。');
		}
		// A per-URL lookup applies only to this request. Never reuse its result on a redirect.
		const requestCookie = await cookieForUrl?.(url);
		const requestHeaders = {
			'user-agent': DEFAULT_WEB_UA,
			'accept-encoding': 'identity',
			...headers,
			...(requestCookie ? {cookie: requestCookie} : {}),
		};
		let response;
		for (let attempt = 0; ; attempt++) {
			signal?.throwIfAborted();
			try {
				try {
					response = await performGet(
						url,
						requestHeaders,
						recordsValid ? records : [{address: '198.18.0.1', family: 4}],
						signal,
						proxyInfo,
						{isKnownDomain, idleTimeoutMs},
					);
				} catch (err) {
					if (proxyInfo && !proxyInfo.explicit && err?.proxyConnectError && recordsValid) {
						response = await performGet(url, requestHeaders, records, signal, null, {
							isKnownDomain,
							idleTimeoutMs,
						});
					} else {
						throw err;
					}
				}
			} catch (err) {
				if (signal?.aborted) throw new EngineError('cancelled', '读取网页或媒体失败。');
				if (attempt < maxRetries && isRetryableTransportError(err)) {
					try {
						await delay(retryDelayMs * (attempt + 1), undefined, {signal});
					} catch {
						throw new EngineError('cancelled', '读取网页或媒体失败。');
					}
					continue;
				}
				throw new EngineError(
					signal?.aborted ? 'cancelled' : 'network_error',
					'读取网页或媒体失败。',
				);
			}
			if (RETRYABLE_HTTP_STATUS.has(response.statusCode) && attempt < maxRetries) {
				response.destroy();
				try {
					await delay(retryDelayMs * (attempt + 1), undefined, {signal});
				} catch {
					throw new EngineError('cancelled', '读取网页或媒体失败。');
				}
				continue;
			}
			break;
		}
		if ([301, 302, 303, 307, 308].includes(response.statusCode) && response.headers.location) {
			response.destroy();
			const next = webUrl(new URL(response.headers.location, url));
			// A site's sign-in never follows a redirect to another origin or to plain HTTP.
			if (next.origin !== url.origin) headers = withoutCredentials(headers);
			url = next;
			continue;
		}
		if (response.statusCode < 200 || response.statusCode >= 300) {
			response.destroy();
			throw Object.assign(
				new EngineError(
					[401, 403].includes(response.statusCode) ? 'auth_required' : 'network_error',
					'该资源未允许下载。',
				),
				{httpStatus: response.statusCode},
			);
		}
		return {response, url};
	}
	throw new EngineError('network_error', '网页重定向次数过多。');
}

export async function readBounded(stream, maxBytes) {
	const chunks = [];
	let size = 0;
	for await (const chunk of stream) {
		size += chunk.length;
		if (size > maxBytes) throw new EngineError('size_limit', '资源超过大小上限。');
		chunks.push(chunk);
	}
	return Buffer.concat(chunks);
}
export async function saveWebFile(input, filepath, options) {
	const {response} = await openWeb(input, options);
	let bytes = 0;
	const totalBytes = Number(response.headers['content-length']) || 0;
	let lastReport = 0;
	const report = (force = false) => {
		if (typeof options?.onProgress !== 'function') return;
		const now = Date.now();
		if (!force && now - lastReport < 150) return;
		lastReport = now;
		try {
			options.onProgress({downloadedBytes: bytes, totalBytes});
		} catch {}
	};
	const limit = options.maxBytes ?? 1024 ** 3;
	const bounded = new Transform({
		transform(chunk, _, done) {
			bytes += chunk.length;
			if (bytes > limit) done(new EngineError('size_limit', '媒体超过大小上限。'));
			else {
				report(false);
				done(null, chunk);
			}
		},
		flush(done) {
			report(true);
			done();
		},
	});
	let file;
	try {
		file = await open(filepath, 'wx', 0o600);
		await pipeline(response, bounded, file.createWriteStream(), {signal: options.signal});
		if (!bytes) throw new EngineError('output_invalid', '媒体为空。');
	} catch (error) {
		response.destroy();
		if (file) {
			await file.close().catch(() => {});
			await rm(filepath, {force: true});
		}
		throw error;
	}

	return {bytes, mimeType: (response.headers['content-type'] ?? '').split(';')[0].toLowerCase()};
}
